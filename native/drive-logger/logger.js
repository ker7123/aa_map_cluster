// ker-drive-logger: records the car signals we need for the custom cluster and the ambient light app, while driving.
// Read-only: subscribes to notifications the car already broadcasts (no method is called, nothing is set).
// Runs as a service from boot (root, Node 8). Logs only changes, one JSON line each, to /var/opt/ker-drive-logger/logs/.
// ker-someip-export (1.2.0+) copies the logs to the USB stick.
'use strict';
const fs = require('fs');
const path = require('path');

const VERSION = '0.2.0';
const DATA = process.env.DRIVE_LOG_DIR || '/var/opt/ker-drive-logger/logs';
const CATALOG = process.env.DRIVE_LOG_CATALOG || '/etc/oap/someip/someip-interfaces.json';
const SOMEIP_NODE = process.env.DRIVE_LOG_SOMEIP || '/usr/lib/someip.node';
const FILE_MAX = 8 * 1024 * 1024;      // one file, then a new one
const TOTAL_MAX = 40 * 1024 * 1024;    // all files; the oldest go first
const RETRY_MS = 60000;                // a service that could not be built is tried again
const SUMMARY_MS = 60000;

// What to record. 'all' = every change; a number = at most one line per that many ms (chatty signals).
// Fields and events are subscribed by name; a name the car's description lacks is skipped (and noted).
const WANT = [
    // turn signals (ambient light app) - verified on this car 2026-12-02 (Cluster Redline probe)
    { id: 'de.bmw.body.Light', tag: 'Light', names: { Indicators: 'all', IndicatorSteeringColumn: 'all', IndicatorSteeringColumnComplete: 'all',
        StatusFunctionsIndicators: 'all', StatusFunctionsIndicators2: 'all', LowBeam: 'all', statusOperationLightExterior: 'all' } },
    // lane change warning (mirror triangle, blind spot): stage 1 car beside, stage 2 with the turn signal on
    { id: 'de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance', tag: 'LCA',
        names: { requestWarningSteeringWheelExteriorMirror: 'all', lateralCollisionAvoidanceQualifiers: 'all' } },
    // driver assistance: side protection, PDC, ACC, cross traffic
    { id: 'de.bmw.infotainment.fasus.FASuS', tag: 'FASuS', names: { statusDistanceSideProtectionLeft: 'all', statusDistanceSideProtectionRight: 'all',
        statusPDCDistanceFront2: 300, statusPDCDistanceRear2: 300, statusPDCStatusFunction: 'all', statusCrossTrafficAlert: 'all',
        displayDriverAssistenceSystemLongitudinalGuidance: 500, statusFAS: 'all', statusNextSpeedLimitRecognition: 'all' } },
    { id: 'de.bmw.dass.ParkDistanceInformation', tag: 'PDC', names: { FrontDistanceNotificationPDC2: 300, RearDistanceNotificationPDC2: 300 } },
    { id: 'de.bmw.dass.parking.PDCFunctions', tag: 'PDCFn', names: { statusFunctionActivePDC: 'all', distanceNotificationFlankProtectionLeft: 300,
        distanceNotificationFlankProtectionRight: 300, audibleMessagePDC: 300 } },
    { id: 'de.bmw.dass.GapVehicleAhead', tag: 'Gap', names: { GapVehicleDrivingAhead: 1000 } },
    // auto hold / parking brake (cluster telltale)
    { id: 'de.bmw.chassis.VehicleStabilizationManagement', tag: 'VSM', names: { displayEPBOperation: 'all', StandStillFunction: 'all',
        RequestStandStillFunction: 'all', StabilizationManagement: 1000 } },
    // drive mode (cluster colours, ambient colour per mode)
    { id: 'de.bmw.infotainment.drivingexcitement.FES', tag: 'FES', names: { statusFESDriveDynamics: 'all', statusFESDisplay: 'all',
        statusFESDriveStrategy: 'all', statusSwitchDriveDynamicSport2: 'all', statusSwitchDriveDynamicSport2Event: 'all' } },
    // engine / gear / handbrake (cluster)
    { id: 'de.bmw.infotainment.vehicle.CDS', tag: 'CDS', names: { statusGearIndicator: 'all', statusHandBrake: 'all', statusEngineStatus: 'all',
        statusEngineTemperature: 5000, statusEngineSpeed2: 1000 } },
    { id: 'de.bmw.infotainment.vehicle.CDS2', tag: 'CDS2', names: { statusIndicate: 'all', statusBeltContacts2: 'all' } },
    { id: 'de.bmw.infotainment.vehicle.Vehicle2', tag: 'Veh2', names: { statusExteriorLightDynamic: 'all', statusLightStatus: 'all',
        statusDisplayedCCMessage: 'all' } },
    { id: 'de.bmw.chassis.SpeedAcceleration', tag: 'Speed', names: { vehicleSpeed: 1000 } },
    // ambient light status (what the car itself does)
    { id: 'de.bmw.infotainment.misc.ComfortFunctionIuK', tag: 'IuK', names: { statusAmbientLightInteriorColour: 'all', statusAmbientLightInteriorUserSetting: 'all' } },
    { id: 'de.bmw.body.interiorillumination.AmbientLight', tag: 'Ambient', names: { ambientLightActive: 'all', brightnessAmbientLight: 'all',
        currentProgram: 'all', currentInteriorLightProfile: 'all', alertsAmbientLightActive: 'all', mModeAmbientLightActive: 'all' } },
    // 0.2.0: cluster telltales and theme content that a custom theme covers (startup photo 2026-12-09)
    { id: 'de.bmw.dass.driverassistanceapplications.TrafficSignDisplayControl', tag: 'TSD', names: { displaySpeedLimitAndNoPassingRestriction: 'all',
        displayForesight: 1000, displayColorLabel: 'all', displayDriverAssistanceLongitudinal: 1000 } },
    { id: 'de.bmw.infotainment.KombiInterface.2', tag: 'Kombi', names: { newCCMessage: 'all', ccList: 'all' } },
    { id: 'de.bmw.infotainment.checkcontrol.CheckControlMaster', tag: 'CC', names: { basicList: 'all' } },
    { id: 'de.bmw.infotainment.KombiIF', tag: 'KombiIF', names: { statusActiveCCMessage: 'all', statusMenuCCMessage: 'all', statusRangeTankStatus: 10000,
        statusDrivingStyleDisplay: 5000, statusECORange: 5000 } },
    { id: 'de.bmw.infrastructure.EnvironmentalInformation', tag: 'Env', names: { ExteriorTemperature: 10000 } },
    { id: 'de.bmw.body.DoorsWindowsRoofMirrors', tag: 'Doors', names: { CentralLockingSystemAndPanelStatus: 'all', CentralLockingSystemAndPanelStatus2: 'all' } },
    { id: 'de.bmw.body.drivinglight.LightswitchOperation', tag: 'LightSw', names: { foglightFront: 'all', foglightRear: 'all', mainLightswitchState: 'all' } },
    { id: 'de.bmw.dass.BeltContactSeatOccupancy', tag: 'Belt', names: { StatusBeltContactSeatOccupying: 'all', StatusActivationSeatbeltReminder: 'all' } },
    { id: 'de.bmw.infotainment.vehicle.TPMS', tag: 'TPMS', names: { statusTyresStatus: 'all', statusTyreState: 'all' } },
    { id: 'de.bmw.infrastructure.VehicleInformation', tag: 'VehInfo', names: { StatusReverseGear: 'all', statusGearboxDrive: 'all' } },
    { id: 'de.bmw.environmentalmodel.SignRecognitionFrontCamera', tag: 'SignCam', names: { TrafficSignRecognitionFrontCamera: 1000 } },
    // lane departure (cluster telltale)
    { id: 'de.bmw.environmentalmodel.LaneBoundaries', tag: 'Lane', names: { LaneChange: 1000 } }
];

/* ------------------------------------------------------------------ log files */
function mkdirs(d) { try { fs.mkdirSync(d); } catch (e) { if (e.code === 'ENOENT') { mkdirs(path.dirname(d)); fs.mkdirSync(d); } else if (e.code !== 'EEXIST') throw e; } }
mkdirs(DATA);
const t0 = Date.now();
const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
let file = null, fileSize = 0, buf = [], part = 0;
const session = stamp(new Date());
function newFile() { part++; file = path.join(DATA, 'drive-' + session + (part > 1 ? '-' + part : '') + '.jsonl'); fileSize = 0; prune(); }
function prune() {
    try {
        const names = fs.readdirSync(DATA).filter((n) => /^drive-.*\.jsonl$/.test(n)).sort();
        let total = 0; const sizes = names.map((n) => { const s = fs.statSync(path.join(DATA, n)).size; total += s; return s; });
        for (let i = 0; i < names.length && total > TOTAL_MAX; i++) { if (path.join(DATA, names[i]) === file) continue; fs.unlinkSync(path.join(DATA, names[i])); total -= sizes[i]; }
    } catch (e) {}
}
function flush() {
    if (!buf.length) return;
    const s = buf.join(''); buf = [];
    try { fs.appendFileSync(file, s); fileSize += Buffer.byteLength(s); } catch (e) {}
    if (fileSize > FILE_MAX) newFile();
}
newFile();
setInterval(flush, 2000);
const ctx = { spd: null, gear: null };
function line(kind, s, v, extra) {
    const o = { t: Date.now() - t0, k: kind, s: s };
    if (v !== undefined) o.v = v;
    if (kind === 'v' && ctx.spd !== null) o.spd = ctx.spd;
    if (extra) Object.keys(extra).forEach((k) => { o[k] = extra[k]; });
    buf.push(JSON.stringify(o) + '\n');
}
function note(msg) { line('n', 'logger', msg); }
line('start', 'logger', VERSION, { wall: new Date().toISOString() });
setInterval(() => line('w', 'clock', new Date().toISOString()), 300000);
const stop = () => { line('stop', 'logger', VERSION, { wall: new Date().toISOString() }); flush(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('uncaughtException', (e) => { note('uncaught: ' + (e && e.stack || e)); flush(); });

/* ------------------------------------------------------------------ values */
function plain(v) {
    if (Buffer.isBuffer(v)) return v.toString('hex');
    if (v && typeof v === 'object') { const o = Array.isArray(v) ? [] : {}; Object.keys(v).forEach((k) => { o[k] = plain(v[k]); }); return o; }
    return v;
}
const stats = {};
function recorder(name, mode) {
    const st = stats[name] = { n: 0, logged: 0, last: null };
    let pending = null, timer = null, lastAt = 0;
    const emit = (val, key) => { st.logged++; st.last = key; line('v', name, val); lastAt = Date.now(); };
    return (raw) => {
        st.n++;
        let val; try { val = plain(raw); } catch (e) { val = String(raw); }
        let key; try { key = JSON.stringify(val); } catch (e) { key = String(val); }
        if (name === 'Speed.vehicleSpeed') ctx.spd = val;
        if (mode === 'all') { if (key !== st.last) emit(val, key); return; }
        if (key === st.last && !pending) return;
        const wait = mode - (Date.now() - lastAt);
        if (wait <= 0 && !timer) { pending = null; if (key !== st.last) emit(val, key); return; }
        pending = { val: val, key: key };
        if (!timer) timer = setTimeout(() => { timer = null; const p = pending; pending = null; if (p && p.key !== st.last) emit(p.val, p.key); }, Math.max(wait, 50));
    };
}
setInterval(() => {
    const s = {}; Object.keys(stats).forEach((k) => { if (stats[k].n) s[k] = stats[k].n + '/' + stats[k].logged; });
    line('sum', 'counts', s);
}, SUMMARY_MS);

/* ------------------------------------------------------------------ SOME/IP */
let someip = null, db = null, gen = null;
try { someip = require(SOMEIP_NODE); } catch (e) { note('no someip.node: ' + e.message); }
try { db = JSON.parse(fs.readFileSync(CATALOG, 'utf8')); } catch (e) { note('no catalog: ' + e.message); }
function loadGenerator() {
    const text = fs.readFileSync('/usr/lib/oap-mainapp/src/AppManagement/AppManagement.js', 'utf8');
    const m = /"someip-interfaces-generator\/IFConfigGenerator(?:\.js)?":(\d+)/.exec(text);
    const tail = /,\{\},\[\d+\]\)\s*;?\s*$/;
    if (!m || !tail.test(text)) throw new Error('generator not found');
    return new Function('require', 'return ' + text.replace(tail, ',{},[])'))(require)(m[1]);
}
function catalogEntry(id) {
    if (!db) return null;
    const I = db.interfaces || db;
    if (I[id]) return I[id];
    const short = id.split('.').pop();
    const k = Object.keys(I).find((x) => x === id || x.split('.').pop() === short && x.indexOf(id.split('.').slice(0, 3).join('.')) === 0);
    return k ? I[k] : null;
}
// way 1: the catalog's own description, as carplay-map does for Android Auto (car-tested)
function configDirect(w, entry) {
    const cfg = JSON.parse(JSON.stringify(entry));
    if (!cfg.methods) cfg.methods = {};
    if (!cfg.fields) cfg.fields = {};
    if (!cfg.events) cfg.events = {};
    return cfg;
}
// way 2: BMW's IFConfigGenerator from the MainApp bundle (camprobe.js)
function configGenerated(w, have) {
    if (!gen) gen = loadGenerator();
    const attrs = {}; have.forEach((n) => { attrs[n] = 's'; });
    const one = { proxies: {}, providers: {} }; one.proxies[w.id] = { attributes: attrs, instances: w.inst };
    const configs = gen.generate(db, one);
    return configs[w.id] || configs[Object.keys(configs)[0]];
}
let chain = Promise.resolve();
function tick(fn) { const r = chain.then(() => new Promise((res, rej) => setImmediate(() => { try { Promise.resolve(fn()).then(res, rej); } catch (e) { rej(e); } }))); chain = r.catch(() => {}); return r; }
function withTimeout(p, ms, what) { return Promise.race([p, new Promise((res, rej) => setTimeout(() => rej(new Error(what + ' timeout')), ms))]); }

function start(w, tries) {
    const entry = catalogEntry(w.id);
    if (!entry) { note(w.tag + ': not in the catalog'); return; }
    const inst = entry.instances ? Object.keys(entry.instances)[0] : '1';
    w.inst = inst;
    const has = (n) => (entry.fields && entry.fields[n]) || (entry.events && entry.events[n]);
    const names = Object.keys(w.names).filter(has);
    const missing = Object.keys(w.names).filter((n) => !has(n));
    if (tries === 0) note(w.tag + ': service ' + entry.serviceId + ' inst ' + inst + ', ' + names.length + ' names' + (missing.length ? ', not in description: ' + missing.join(',') : ''));
    if (!names.length) return;
    const ways = [['direct', () => configDirect(w, entry)], ['generator', () => configGenerated(w, names)]];
    const tryWay = (i) => {
        if (i >= ways.length) { if (tries < 600) setTimeout(() => start(w, tries + 1), RETRY_MS); return; }
        let cfg; try { cfg = ways[i][1](); } catch (e) { if (tries === 0) note(w.tag + ' ' + ways[i][0] + ' config: ' + e.message); tryWay(i + 1); return; }
        tick(() => withTimeout(someip.buildProxy(cfg, inst).then((p) => p.init().then(() => p)), 20000, 'init')).then((p) => {
            line('up', w.tag, ways[i][0]);
            try { p.subscribeToAvailability((a) => line('avail', w.tag, !!a)); } catch (e) {}
            names.forEach((n) => {
                const rec = recorder(w.tag + '.' + n, w.names[n]);
                tick(() => p.subscribe({ name: n, onReceive: rec })).catch((e) => note(w.tag + '.' + n + ' subscribe: ' + (e && e.message || e)));
            });
        }, (e) => { if (tries === 0 || tries % 30 === 0) note(w.tag + ' ' + ways[i][0] + ': ' + (e && e.message || e)); tryWay(i + 1); });
    };
    tryWay(0);
}
if (someip && db) WANT.forEach((w) => start(w, 0));
