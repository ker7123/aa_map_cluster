// SPDX-License-Identifier: MPL-2.0
// ker-cluster: ker7123's own instrument cluster design on the whole cluster (cluster-render's panel target, 1920x720).
// A background service from boot (Node 8, root). Draws through cluster-render; the stock warning lights stay on top
// (the cluster draws them itself). The AA map of carplay-map shows through the map window when that tool runs.
// Signals: read only (SOME/IP notifications). Log: /var/opt/ker-cluster/log/cluster.log, what came in: status.txt.
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');

const VERSION = '0.3.1';
const HERE = __dirname;
const STATE = process.env.KER_CLUSTER_STATE || '/var/opt/ker-cluster';
const CR_DIR = process.env.KER_CLUSTER_CR || '/var/opt/cluster-render/current';
const TANK_L = +process.env.KER_CLUSTER_TANK_L || 65;   // G02 X4 M40i fuel tank, litres (the 0..1 bar)

/* ------------------------------------------------------------------ log */
function mkdirs(d) { try { fs.mkdirSync(d); } catch (e) { if (e.code === 'ENOENT') { mkdirs(path.dirname(d)); fs.mkdirSync(d); } else if (e.code !== 'EEXIST') throw e; } }
const LOGDIR = path.join(STATE, 'log'), LOG = path.join(LOGDIR, 'cluster.log');
try { mkdirs(LOGDIR); } catch (e) {}
const t0 = Date.now();
function log(s) {
    const line = new Date().toISOString() + ' ' + s + '\n';
    try {
        let size = 0; try { size = fs.statSync(LOG).size; } catch (e) {}
        if (size > 512 * 1024) { try { fs.renameSync(LOG, LOG + '.1'); } catch (e) {} }
        fs.appendFileSync(LOG, line);
    } catch (e) {}
}
log('start ' + VERSION);
process.on('uncaughtException', (e) => { log('uncaught: ' + (e && e.stack || e)); });

/* ------------------------------------------------------------------ renderer */
let ClusterRender, DEFAULT_PATH, textHelper = null;
try { const m = require(path.join(CR_DIR, 'cluster_render_client.js')); ClusterRender = m.ClusterRender; DEFAULT_PATH = m.DEFAULT_PATH; }
catch (e) { log('needs cluster-render installed: ' + e.message); process.exit(1); }
try { textHelper = require(path.join(CR_DIR, 'cluster_render_text.js')); } catch (e) { log('no text helper (cluster-render too old?): ' + e.message); }
const gauges = require('./gauges.js');
const L = JSON.parse(fs.readFileSync(path.join(HERE, 'layout.json'), 'utf8'));
function load(name) {
    const mm = /^mode\/(\w+)\/(\w+)$/.exec(name);   // a mode's picture: mode/<mode>/<base|plate_patch|band>
    const a = mm ? L.modeAssets[mm[1]][mm[2]] : L.assets[name], file = path.join(HERE, a.file);
    let data = fs.readFileSync(file);
    if (/\.gz$/.test(a.file)) data = zlib.gunzipSync(data);
    return { format: a.format, w: a.w, h: a.h, data: data };
}

const cr = new ClusterRender('ker_cluster', process.env.KER_CLUSTER_SOCKET || DEFAULT_PATH || '/dev/shm/cluster-render/render.sock');
let ctl = null;
const last = { speed: 0, rpm: 0, temp: null, fuel: 0, gear: '', mode: 'comfort' };
const apply = (k) => { if (ctl) ctl[k](last[k]); };
cr.on('ready', () => {
    log('cluster-render ready: backend ' + cr.backend + ', text ' + !!cr.texts + ', render_state ' + !!cr.renderState + ', curves ' + !!cr.curves);
    if (ctl) return;   // a reconnect: the client made everything again by itself
    const text = cr.texts && textHelper ? { Font: textHelper.Font, Text: textHelper.Text, bytes: (b) => Buffer.from(b, 'base64') } : null;
    ctl = gauges.build(cr, L, load, text, log);
    Object.keys(last).forEach(apply);
    ctl.show(enabled);
});
cr.on('refused', (op, ref, why) => log('refused ' + op + ' ' + ref + (why ? ': ' + why : '')));
cr.on('layer', (ref, st, why) => { if (st !== 'shown') log('layer ' + ref + ' ' + st + (why ? ': ' + why : '')); });
cr.on('target', (t, st) => log('target ' + t + ' ' + st));
cr.on('error', (e) => log('error ' + (e && e.message || JSON.stringify(e))));
cr.on('quarantine', (why) => log('quarantine: ' + why));
cr.connect();
const stop = () => { log('stop'); try { cr.close(); } catch (e) {} setTimeout(() => process.exit(0), 200); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);

/* ------------------------------------------------------------------ on / off (0.2.0) */
// Kept in /var/opt/ker-cluster/enabled ("0" = off), so it stays off after a restart. Switched by the centre screen app
// "Custom cluster" over /dev/shm/ker-cluster/ctl.sock (newline JSON, group tm_oap_app 0660):
//   app -> service  {"cmd":"status"} | {"cmd":"on"} | {"cmd":"off"}
//   service -> app  {"ev":"status", version, enabled, renderer: "ready"|"waiting", upSec, speedSource, seen: {signal: count}}
const ENABLED_FILE = path.join(STATE, 'enabled');
let enabled = true;
try { enabled = fs.readFileSync(ENABLED_FILE, 'utf8').trim() !== '0'; } catch (e) {}
log('enabled ' + enabled);
function setEnabled(on) {
    enabled = !!on;
    try { fs.writeFileSync(ENABLED_FILE, enabled ? '1\n' : '0\n'); } catch (e) { log('enabled file: ' + e.message); }
    if (ctl) ctl.show(enabled);
    log('switched ' + (enabled ? 'on' : 'off'));
}
(function control() {
    const net = require('net');
    const CTL = process.env.KER_CLUSTER_CTL || '/dev/shm/ker-cluster/ctl.sock';
    const clients = new Set();
    const status = () => {
        const counts = {}; Object.keys(seen).forEach((k) => { counts[k] = seen[k].n; });
        return { ev: 'status', version: VERSION, enabled: enabled, renderer: ctl ? 'ready' : 'waiting',
            upSec: Math.round((Date.now() - t0) / 1000), speedSource: speedSrc(), seen: counts };
    };
    const send = (c) => { try { c.write(JSON.stringify(status()) + '\n'); } catch (e) {} };
    try { mkdirs(path.dirname(CTL)); } catch (e) {}
    try { fs.unlinkSync(CTL); } catch (e) {}
    const srv = net.createServer((c) => {
        clients.add(c);
        c.on('error', () => {}); c.on('close', () => clients.delete(c));
        let b = '';
        c.on('data', (d) => {
            b += d.toString('utf8'); let i;
            while ((i = b.indexOf('\n')) >= 0) {
                const l = b.slice(0, i).trim(); b = b.slice(i + 1);
                let m = null; try { m = JSON.parse(l); } catch (e) {}
                if (!m) continue;
                if (m.cmd === 'on' || m.cmd === 'off') { setEnabled(m.cmd === 'on'); clients.forEach(send); } else send(c);
            }
        });
        send(c);
    });
    srv.on('error', (e) => log('control: ' + (e && e.message || e)));
    srv.listen(CTL, () => {
        try {
            const g = fs.readFileSync('/etc/group', 'utf8').split('\n').find((x) => x.indexOf('tm_oap_app:') === 0);
            if (g) fs.chownSync(CTL, 0, parseInt(g.split(':')[2], 10));
            fs.chmodSync(CTL, parseInt('660', 8));
        } catch (e) { log('control perm: ' + (e && e.message || e)); }
        log('control socket ' + CTL);
    });
    setInterval(() => clients.forEach(send), 2000);
})();

/* ------------------------------------------------------------------ what came in (for checking the signals) */
const seen = {};   // signal -> { n, samples: [first distinct raw values], last }
function note(name, raw) {
    const s = seen[name] || (seen[name] = { n: 0, samples: [], last: '' });
    s.n++;
    let j; try { j = JSON.stringify(raw, (k, v) => (v && v.type === 'Buffer' && Array.isArray(v.data) ? Buffer.from(v.data).toString('hex') : v)); } catch (e) { j = String(raw); }
    s.last = j;
    if (s.samples.length < 25 && s.samples.indexOf(j) < 0) { s.samples.push(j); log('sample ' + name + ' ' + j); }
}
setInterval(() => {
    const lines = ['ker-cluster ' + VERSION + ', up ' + Math.round((Date.now() - t0) / 1000) + ' s, ' + new Date().toISOString(),
        'shown: ' + JSON.stringify(last), 'speed source: ' + speedSrc(), ''];
    Object.keys(seen).sort().forEach((k) => lines.push(k + ': ' + seen[k].n + ' values, last ' + seen[k].last + '\n  first: ' + seen[k].samples.join(' | ')));
    try { fs.writeFileSync(path.join(STATE, 'status.txt'), lines.join('\n') + '\n'); } catch (e) {}
}, 30000);

/* ------------------------------------------------------------------ decoding (the car's shapes are checked in status.txt) */
const isNum = (x) => typeof x === 'number' && isFinite(x);
function pick(v, re) {   // a number: v itself, a field whose name matches re, else the first number in it
    if (isNum(v)) return v;
    if (!v || typeof v !== 'object') return null;
    const ks = Object.keys(v);
    const k = ks.find((x) => re.test(x) && isNum(v[x])) || ks.find((x) => isNum(v[x]));
    return k === undefined ? null : v[k];
}
function strings(v, out) {   // every string (and enum name) in v
    out = out || [];
    if (typeof v === 'string') out.push(v);
    else if (v && typeof v === 'object' && !Buffer.isBuffer(v)) Object.keys(v).forEach((k) => strings(v[k], out));
    return out;
}

function speedField(v) {   // the number itself, or a field named like a speed; never just the first number (counters, qualifiers)
    if (isNum(v)) return v;
    if (!v || typeof v !== 'object') return null;
    const k = Object.keys(v).find((x) => /speed/i.test(x) && isNum(v[x]));
    return k === undefined ? null : v[k];
}
// speed: SpeedAcceleration.vehicleSpeed (scale not known yet) checked against Vehicle2.statusCarSpeed2 (1/64 km/h, as bimmer-lab reads it)
const sp = { raw: null, rawAt: 0, v2: null, v2At: 0, factor: 0, votes: {} };
const FACTORS = [1, 1 / 64, 0.01, 0.1, 1 / 3.6, 3.6];
function speedSrc() { return sp.factor ? 'vehicleSpeed x ' + sp.factor.toFixed(5) : (Date.now() - sp.v2At < 3000 ? 'statusCarSpeed2 (vehicleSpeed scale not settled)' : 'none (0 shown)'); }
function showSpeed() {
    const now = Date.now();
    let kmh;
    // 0.3.1: vehicleSpeed only once its scale is learnt against statusCarSpeed2 (an unchecked field showed 0/5/10 parked)
    if (sp.factor && now - sp.rawAt < 3000) kmh = sp.raw * sp.factor;
    else if (now - sp.v2At < 3000) kmh = sp.v2;
    else kmh = 0;
    last.speed = Math.max(0, kmh); apply('speed');
}
function learnFactor() {
    if (sp.factor || !(sp.raw > 5 && sp.v2 > 15) || Math.abs(sp.rawAt - sp.v2At) > 300) return;
    const want = sp.v2 / sp.raw;
    const f = FACTORS.reduce((a, b) => (Math.abs(Math.log(b / want)) < Math.abs(Math.log(a / want)) ? b : a));
    if (Math.abs(Math.log(f / want)) > 0.08) return;
    sp.votes[f] = (sp.votes[f] || 0) + 1;
    if (sp.votes[f] >= 20) { sp.factor = f; log('vehicleSpeed scale: x ' + f); }
}

// gear: CDS.statusGearIndicator when it reads as a gear, else VehicleInformation (bimmer-lab's car.js mapping, MIT)
const GEARS = { G1: 1, G2: 2, G3: 3, G4: 4, G5: 5, G6: 6, G7: 7, G8: 8, G9: 9, G10: 10, R: -1, N_OR_P: 0 };
const gearOf = (x) => (typeof x === 'number' ? (x >= 3 && x <= 12 ? x - 2 : x === 1 ? -1 : x === 2 ? 0 : undefined) : GEARS[x]);
const STAGES = { P: 'P', R: 'R', N: 'N', D: 'D', 1: 'P', 2: 'R', 3: 'N', 4: 'D' };
const gb = { stage: undefined, gear: undefined, at: 0 }, gi = { text: '', at: 0 };
function gearNum(v) {   // a gear number only from a field that says so
    if (!v || typeof v !== 'object') return '';
    const k = Object.keys(v).find((x) => /gear/i.test(x) && isNum(v[x]) && v[x] >= 1 && v[x] <= 10);
    return k ? String(v[k]) : '';
}
function gearFromIndicator(v) {
    const ss = strings(v);
    for (let i = 0; i < ss.length; i++) {
        const s = ss[i].toUpperCase().replace(/^(GEAR|DISPLAY|INDICATOR)_?/, '');
        let m = /^([PRNDMS])_?(\d{0,2})$/.exec(s);
        if (m) return m[1] + (m[2] || (m[1] === 'D' || m[1] === 'M' || m[1] === 'S' ? gearNum(v) : ''));
        if (/^PARK/.test(s)) return 'P'; if (/^REVERSE/.test(s)) return 'R'; if (/^NEUTRAL/.test(s)) return 'N';
    }
    return null;
}
function showGear() {
    let s;
    if (gi.text && Date.now() - gi.at < 10000) s = gi.text;
    else if (gb.stage === 'P' || gb.stage === 'R' || gb.stage === 'N') s = gb.stage;
    else if (gb.gear > 0) s = 'D' + gb.gear;
    else if (gb.gear === -1) s = 'R';
    else if (gb.stage === 'D') s = 'D';
    else s = '';
    if (s !== last.gear) { last.gear = s; apply('gear'); }
}

// drive mode -> comfort / eco / sport / sportp. Names as the binding hands enums over; numbers only through MODE_NUM,
// filled in once the drive log shows which number is which (until then a number is logged and the mode stays)
const MODE_NUM = {};
function modeOf(v) {
    const s = strings(v).join(' ').toUpperCase();
    if (/ECO/.test(s)) return 'eco';
    if (/SPORT_?PLUS|SPORTPLUS|SPORT\+|SPORT_2|SPORT2/.test(s)) return 'sportp';
    if (/SPORT/.test(s)) return 'sport';
    if (/COMFORT|NORMAL|TRAFFIC|ADAPT/.test(s)) return 'comfort';
    const n = pick(v, /dynamic|mode|status/i);
    return n !== null && MODE_NUM[n] ? MODE_NUM[n] : null;
}

const signals = require('./signals.js');
const N = (name, fn) => (raw) => { note(name, raw); fn(raw); };
signals.start([
    { id: 'de.bmw.chassis.SpeedAcceleration', tag: 'Speed', names: {
        vehicleSpeed: N('Speed.vehicleSpeed', (v) => { const x = speedField(v); if (x === null) return; sp.raw = x; sp.rawAt = Date.now(); learnFactor(); showSpeed(); }) } },
    { id: 'de.bmw.infotainment.vehicle.Vehicle2', tag: 'Veh2', names: {
        statusCarSpeed2: N('Veh2.statusCarSpeed2', (v) => { const r = v && v.speedVehicleCentreOfGravity; if (!isNum(r) || r === 65535) return; sp.v2 = r / 64; sp.v2At = Date.now(); learnFactor(); if (!sp.factor) showSpeed(); }) } },
    { id: 'de.bmw.infotainment.vehicle.CDS', tag: 'CDS', names: {
        statusEngineSpeed2: N('CDS.statusEngineSpeed2', (v) => {
            const r = v && isNum(v.actualValueRPMEngineCrankshaft) ? v.actualValueRPMEngineCrankshaft : pick(v, /rpm/i);
            if (r === null || r === 65535) return;
            last.rpm = v && isNum(v.actualValueRPMEngineCrankshaft) ? r * 0.25 : (r > 9000 ? r * 0.25 : r); apply('rpm'); }),
        statusEngineTemperature: N('CDS.statusEngineTemperature', (v) => {
            const r = v && isNum(v.temperatureEngineDrive) ? v.temperatureEngineDrive : null;   // coolant; raw - 48 = °C, 255 = none
            if (r === null || r === 255) return;
            last.temp = r - 48; apply('temp'); }),
        statusGearIndicator: N('CDS.statusGearIndicator', (v) => { const g = gearFromIndicator(v); if (g) { gi.text = g; gi.at = Date.now(); } showGear(); }) } },
    { id: 'de.bmw.infrastructure.VehicleInformation', tag: 'VehInfo', names: {
        statusGearboxDrive: N('VehInfo.statusGearboxDrive', (v) => {
            const g = gearOf(v && v.statusActualGearDrive), s = STAGES[v && v.statusActualStageDrive];
            if (g !== undefined) gb.gear = g; if (s !== undefined) gb.stage = s; gb.at = Date.now(); showGear(); }) } },
    { id: 'de.bmw.infotainment.drivingexcitement.FES', tag: 'FES', names: {
        statusFESDriveDynamics: N('FES.statusFESDriveDynamics', (v) => { const m = modeOf(v); if (m && m !== last.mode) { last.mode = m; apply('mode'); } }) } },
    { id: 'de.bmw.infotainment.KombiIF', tag: 'KombiIF', names: {
        statusRangeTankStatus: N('KombiIF.statusRangeTankStatus', (v) => {   // litres (255 = none), range km (4095 = none), as bimmer-lab's hud.js
            const l = v && v.fluidLevelFuelTank;
            if (!isNum(l) || l < 0 || l >= 255) return;
            last.fuel = Math.min(1, l / TANK_L); apply('fuel'); }) } }
], log);
// PC check only (tools/cluster-build/mock_render.js): KER_CLUSTER_FAKE=1 feeds made-up values. Never set on the car.
if (process.env.KER_CLUSTER_FAKE === '1') {
    let t = 0;
    setInterval(() => {
        t += 0.05; const s = Math.max(0, 95 + 70 * Math.sin(t * 0.9));
        sp.raw = s; sp.rawAt = Date.now(); showSpeed();
        last.rpm = 1500 + 3000 * (0.5 + 0.5 * Math.sin(t * 2)); apply('rpm');
        last.temp = 90; apply('temp'); last.fuel = 0.6; apply('fuel');
        gi.text = 'D' + (1 + Math.floor(s / 40)); gi.at = Date.now(); showGear();
        const m = ['comfort', 'sport', 'sportp', 'eco'][Math.floor(t / 0.4) % 4];   // a mode change every 8 s
        if (m !== last.mode) { last.mode = m; apply('mode'); }
    }, 50);
}
// a signal gone quiet (engine off, service away): speed and rpm fall back to 0
setInterval(() => {
    const now = Date.now();
    if (now - Math.max(sp.rawAt, sp.v2At) > 4000 && last.speed) { last.speed = 0; apply('speed'); }
}, 1000);
