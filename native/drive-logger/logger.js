// ker-drive-logger: records the car signals we need for the custom cluster and the ambient light app, while driving.
// Read-only: subscribes to notifications the car already broadcasts (no method is called, nothing is set).
// Runs as a service from boot (root, Node 8). Logs only changes, one JSON line each, to /var/opt/ker-drive-logger/logs/.
// ker-someip-export (1.2.0+) copies the logs to the USB stick.
// 0.6.1: screen captures fixed (winston-grabber needs a .rgb file name); gear / drive mode signals added.
// 0.6.0: centre screen captures (Android Auto map / Naver signs) and more high beam name guesses.
// 0.5.0: a control socket (/dev/shm/ker-drive-logger/ctl.sock) for the "Drive log -> USB" app: status and a copy button.
'use strict';
const fs = require('fs');
const path = require('path');

const VERSION = '0.6.2';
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
        StatusFunctionsIndicators: 'all', StatusFunctionsIndicators2: 'all', LowBeam: 'all', statusOperationLightExterior: 'all',
        // 0.6.0: high beam / auto high beam - name guesses (a name the car lacks is skipped and noted)
        HighBeam: 'all', HighBeamAssistant: 'all', StatusHighBeam: 'all', statusHighBeam: 'all', HighBeamAssist: 'all', MainBeam: 'all' } },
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
    // 0.6.2: Auto Hold = StandStillFunction.statusAutoH (and dummy1 = the button LED). RequestStandStillFunction has no notifier and
    // made the whole VSM proxy fail in 0.6.1 and before, so it is gone; also Vehicle2.statusStandstillFunctions (parking brake)
    { id: 'de.bmw.chassis.VehicleStabilizationManagement', tag: 'VSM', names: { displayEPBOperation: 'all', StandStillFunction: 500 } },
    // drive mode (cluster colours, ambient colour per mode)
    { id: 'de.bmw.infotainment.drivingexcitement.FES', tag: 'FES', names: { statusFESVehicleDynamicSwitchHMI: 'all', statusFESDriveDynamics: 'all', statusFESDisplay: 'all',
        statusFESDriveStrategy: 'all', statusSwitchDriveDynamicSport2: 'all', statusSwitchDriveDynamicSport2Event: 'all' } },
    // engine / gear / handbrake (cluster)
    { id: 'de.bmw.infotainment.vehicle.CDS', tag: 'CDS', names: { statusGearIndicator: 'all', statusHandBrake: 'all', statusEngineStatus: 'all',
        statusEngineTemperature: 5000, statusEngineSpeed2: 1000 } },
    { id: 'de.bmw.infotainment.vehicle.CDS2', tag: 'CDS2', names: { statusIndicate: 'all', statusBeltContacts2: 'all' } },
    { id: 'de.bmw.infotainment.vehicle.Vehicle2', tag: 'Veh2', names: { statusStandstillFunctions: 'all', statusExteriorLightDynamic: 'all', statusLightStatus: 'all',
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
    { id: 'de.bmw.body.drivinglight.LightswitchOperation', tag: 'LightSw', names: { foglightFront: 'all', foglightRear: 'all', mainLightswitchState: 'all',
        highBeam: 'all', highBeamAssistant: 'all', headlightFlasher: 'all', statusHighBeamAssistant: 'all' } },
    { id: 'de.bmw.dass.BeltContactSeatOccupancy', tag: 'Belt', names: { StatusBeltContactSeatOccupying: 'all', StatusActivationSeatbeltReminder: 'all' } },
    { id: 'de.bmw.infotainment.vehicle.TPMS', tag: 'TPMS', names: { statusTyresStatus: 'all', statusTyreState: 'all' } },
    // 0.6.1: the gear and programme the cluster shows (P/R/N/D, 1-8, S/M) - CDS.statusGearIndicator is the shift hint only
    { id: 'de.bmw.powertrain.Powertrain', tag: 'PT', names: { dataDisplayGearboxSecure: 300 } },
    { id: 'de.bmw.infotainment.misc.MDrive', tag: 'MDrive', names: { dataDisplayGearbox: 'all' } },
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
    const emit = (val, key) => { st.logged++; st.last = key; line('v', name, val); lastAt = Date.now(); capTrigger(name, val); };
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


/* ------------------------------------------------------------------ 0.3.0: cluster screen captures */
// Tries the head unit's own grabber on the cluster screen (name found by trying a few), so the theme content and
// whatever telltales the head unit draws can be measured in pixels. Raw frames, gzipped (cheap; converted on a PC).
// Taken: 5 / 20 / 45 s after start, 0.8 s after a telltale candidate changes, and when the hazards go on (a manual snap).
const zlib = require('zlib');
const { execFile } = require('child_process');
const CAPS = process.env.DRIVE_LOG_CAPS || path.join(path.dirname(DATA), 'caps');
const CAP_TOOL = process.env.DRIVE_LOG_GRABBER || 'winston-grabber';
const CAP_NAMES = ['cluster', 'kombi', 'ic', 'instrument', 'instrumentcluster', 'KOMBI', 'Cluster', 'IC', 'dashboard', 'hud', 'rear', '1', '2', '3'];
const CAP_MAX = 150, CAP_TOTAL = 60 * 1024 * 1024, CAP_GAP_MS = 3000, FREE_MIN_KB = 300 * 1024;
const CAP_ON = /^(Light\.(LowBeam|StatusFunctionsIndicators2?|statusOperationLightExterior)|LightSw\.|VSM\.(displayEPBOperation|StandStillFunction)|FASuS\.(displayDriverAssistenceSystemLongitudinalGuidance|statusFAS|statusNextSpeedLimitRecognition)|TSD\.displaySpeedLimitAndNoPassingRestriction|Kombi\.newCCMessage|KombiIF\.statusActiveCCMessage|Lane\.|LCA\.|Doors\.|Belt\.|TPMS\.|Veh2\.(statusLightStatus|statusDisplayedCCMessage)|CDS\.statusGearIndicator|FES\.statusFESDriveDynamics)/;
const capEnv = Object.assign({}, process.env, { WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY || 'wayland-0', XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || '/run/wayland' });
let capScreens = null, capCount = 0, capLast = 0, capBusy = false, capTimer = null;
try { mkdirs(CAPS); } catch (e) {}
function run(cmd, args, ms, cb) { execFile(cmd, args, { env: capEnv, timeout: ms, maxBuffer: 1 << 20 }, (err, so, se) => cb(err, String(so || '') + String(se || ''))); }
function freeKB(cb) { run('df', ['-k', path.dirname(DATA)], 5000, (e, out) => { const m = /\n\S+\s+\d+\s+\d+\s+(\d+)/.exec(out); cb(m ? +m[1] : -1); }); }
function capsSize() { let t = 0; try { fs.readdirSync(CAPS).forEach((n) => { t += fs.statSync(path.join(CAPS, n)).size; }); } catch (e) {} return t; }
function grabOne(screen, file, cb) {
    run(CAP_TOOL, ['-s', screen, '-n', '1', file], 8000, (err, out) => {
        let size = -1; try { size = fs.statSync(file).size; } catch (e) {}
        cb(!err && size > 0 ? size : 0, (out || (err && err.message) || '').trim().slice(0, 300));
    });
}
function discover(cb) {
    // what the tools say about themselves (screen names), once
    run(CAP_TOOL, ['-h'], 5000, (e, out) => line('cap', 'help', out.slice(0, 1500)));
    run('ivi-screenshot-control', ['-h'], 5000, (e, out) => line('cap', 'help-ivi', out.slice(0, 1500)));
    const found = []; let i = 0;
    const next = () => {
        if (i >= CAP_NAMES.length) { line('cap', 'screens', found.map((f) => f.name + ':' + f.size)); return cb(found); }
        const name = CAP_NAMES[i++], tmp = path.join(CAPS, '.probe.rgb');
        grabOne(name, tmp, (size, out) => {
            try { fs.unlinkSync(tmp); } catch (e) {}
            if (size) found.push({ name: name, size: size }); else if (i <= 4) line('cap', 'try ' + name, out);
            setTimeout(next, 200);
        });
    };
    grabOne('center', path.join(CAPS, '.probe.rgb'), (size) => { line('cap', 'center', size); try { fs.unlinkSync(path.join(CAPS, '.probe.rgb')); } catch (e) {} next(); });
}
function dims(size) { // RGBA frame -> likely size
    const known = [[1920, 720], [1920, 480], [1280, 480], [1088, 480], [800, 480], [1920, 1080], [1280, 720]];
    const k = known.find((d) => d[0] * d[1] * 4 === size); return k ? k[0] + 'x' + k[1] : '?';
}
function capture(reason) {
    if (!capScreens || !capScreens.length || capBusy || capCount >= CAP_MAX) return;
    if (capsSize() > CAP_TOTAL) { if (capCount < CAP_MAX) { capCount = CAP_MAX; line('cap', 'full', CAP_TOTAL); } return; }
    capBusy = true; capLast = Date.now();
    freeKB((kb) => {
        if (kb >= 0 && kb < FREE_MIN_KB) { capBusy = false; capCount = CAP_MAX; line('cap', 'low space', kb); return; }
        const scr = capScreens[0].name, t = Date.now() - t0;
        const base = 'cap-' + session + '-' + ('000000' + Math.round(t / 1000)).slice(-6) + '-' + reason.replace(/[^\w.]+/g, '_').slice(0, 40) + '.' + scr;
        const tmp = path.join(CAPS, '.cap.rgb');
        grabOne(scr, tmp, (size, out) => {
            if (size) {
                try { fs.writeFileSync(path.join(CAPS, base + '.raw.gz'), zlib.gzipSync(fs.readFileSync(tmp), { level: 3 })); capCount++;
                    line('cap', base, { size: size, dims: dims(size), why: reason, spd: ctx.spd }); } catch (e) { line('cap', 'save failed', e.message); }
            } else line('cap', 'grab failed', out);
            try { fs.unlinkSync(tmp); } catch (e) {}
            capBusy = false;
        });
    });
}
function capTrigger(name, val) {
    if (!capScreens) return;
    // any turn signal / hazard change snaps too (its decoded shape on the car is not known yet; hex 0103.. = hazards)
    const hazard = name === 'Light.Indicators';
    if (!hazard && !CAP_ON.test(name)) return;
    if (capTimer) return;
    const wait = Math.max(800, CAP_GAP_MS - (Date.now() - capLast));
    capTimer = setTimeout(() => { capTimer = null; capture(hazard ? 'indicators' : name); }, wait);
}
setTimeout(() => discover((found) => {
    capScreens = found.filter((f) => f.name !== 'center');
    if (!capScreens.length) { line('cap', 'no cluster screen', 'tried ' + CAP_NAMES.join(',')); return; }
    capture('start5s');
    setTimeout(() => capture('start20s'), 15000);
    setTimeout(() => capture('start45s'), 40000);
}), 3000);

/* ------------------------------------------------------------------ 0.6.0: centre screen captures */
// For the Naver speed limit / camera sign samples (HUD) and the map position: the whole centre screen every 10 s while
// the car moves, kept only when the picture changed. Raw RGBA gzipped (off the event loop) in /var/opt/ker-drive-logger/center,
// 300 MB at most (oldest removed), none below 300 MB free. Copied to <stick>/ker-drive-log/center with the rest.
const CENTER = process.env.DRIVE_LOG_CENTER || path.join(path.dirname(DATA), 'center');
const CENTER_EVERY_MS = 10000, CENTER_TOTAL = 300 * 1024 * 1024;
let centerBusy = false, centerSig = null, centerCount = 0;
try { mkdirs(CENTER); } catch (e) {}
function moving() {
    const v = ctx.spd; let n = typeof v === 'number' ? v : NaN;
    if (v && typeof v === 'object') { const k = Object.keys(v).find((x) => typeof v[x] === 'number'); if (k) n = v[k]; }
    return isNaN(n) ? true : n > 0;   // speed unknown -> capture anyway (the picture check drops repeats)
}
function sigOf(buf) { let h = 0; for (let i = 0; i < buf.length; i += 997) h = (h * 31 + buf[i]) | 0; return h + ':' + buf.length; }
function centerPrune() {
    try {
        const names = fs.readdirSync(CENTER).filter((n) => /^scr-.*\.raw\.gz$/.test(n)).sort();
        let total = 0; const sizes = names.map((n) => { const z = fs.statSync(path.join(CENTER, n)).size; total += z; return z; });
        for (let i = 0; i < names.length && total > CENTER_TOTAL; i++) { fs.unlinkSync(path.join(CENTER, names[i])); total -= sizes[i]; }
    } catch (e) {}
}
function centerShot() {
    if (centerBusy || !moving()) return;
    centerBusy = true;
    freeKB((kb) => {
        if (kb >= 0 && kb < FREE_MIN_KB) { centerBusy = false; return; }
        const tmp = path.join(CENTER, '.scr.rgb');
        grabOne('center', tmp, (size, out) => {
            let buf = null; try { buf = size ? fs.readFileSync(tmp) : null; } catch (e) {}
            try { fs.unlinkSync(tmp); } catch (e) {}
            if (!buf) { if (centerCount === 0) line('scr', 'grab failed', out); centerBusy = false; return; }
            const sig = sigOf(buf);
            if (sig === centerSig) { centerBusy = false; return; }   // same picture: nothing new
            centerSig = sig;
            const t = Date.now() - t0, name = 'scr-' + session + '-' + ('000000' + Math.round(t / 1000)).slice(-6) + '.raw.gz';
            zlib.gzip(buf, { level: 3 }, (err, gz) => {
                if (!err) { try { fs.writeFileSync(path.join(CENTER, name), gz); centerCount++; line('scr', name, { size: size, dims: dims(size), gz: gz.length, spd: ctx.spd }); centerPrune(); } catch (e) { line('scr', 'save failed', e.message); } }
                centerBusy = false;
            });
        });
    });
}
setTimeout(() => { centerShot(); setInterval(centerShot, +process.env.DRIVE_LOG_CENTER_EVERY || CENTER_EVERY_MS); }, +process.env.DRIVE_LOG_CENTER_FIRST || 30000);


/* ------------------------------------------------------------------ 0.4.0: copy to a plugged-in USB stick */
// The originals stay on the head unit. When a USB disk (/dev/sd*) is mounted, the logs and captures are copied to
// <stick>/ker-drive-log/ 60 s after start and every 10 min: the stick is remounted read-write only for the copy, then
// read-only again (as carplay-map's snapshots do). A failed copy is tried again next time.
const cp = require('child_process');
const USB_DIR = 'ker-drive-log', USB_FIRST_MS = 60000, USB_EVERY_MS = 600000;
const MOUNTS = process.env.DRIVE_LOG_MOUNTS || '/proc/mounts';
function usbSticks() {
    const out = [];
    try {
        fs.readFileSync(MOUNTS, 'utf8').split('\n').forEach((l) => {
            const f = l.split(' '); if (f.length < 4 || f[0].indexOf('/dev/sd') !== 0 || f[1] === '/') return;
            const mp = f[1].replace(/\\([0-7]{3})/g, (m, o) => String.fromCharCode(parseInt(o, 8)));
            if (!out.some((x) => x.mp === mp)) out.push({ mp: mp, ro: (',' + f[3] + ',').indexOf(',ro,') >= 0 });
        });
    } catch (e) {}
    return out;
}
// Copies the files whose size differs on the stick, then checks every source file against the stick (size).
// Returns { copied, total, ok } - ok = the stick holds every file at its current size.
function copyNew(srcDir, dstDir, re) {
    let n = 0; let names = [];
    try { names = fs.readdirSync(srcDir).filter((x) => re.test(x)); } catch (e) { return { copied: 0, total: 0, ok: 0 }; }
    mkdirs(dstDir);
    names.forEach((x) => {
        const src = path.join(srcDir, x), dst = path.join(dstDir, x);
        let ss = -1, ds = -2; try { ss = fs.statSync(src).size; } catch (e) { return; } try { ds = fs.statSync(dst).size; } catch (e) {}
        if (ss === ds) return;
        const data = fs.readFileSync(src), fd = fs.openSync(dst, 'w');
        fs.writeSync(fd, data, 0, data.length, 0); fs.fsyncSync(fd); fs.closeSync(fd); n++;
    });
    let ok = 0;
    names.forEach((x) => { try { if (fs.statSync(path.join(srcDir, x)).size === fs.statSync(path.join(dstDir, x)).size) ok++; } catch (e) {} });
    return { copied: n, total: names.length, ok: ok };
}
let usbLast = null;   // { at, why, ok, text } - the last copy, for the app
function usbSync(why) {
    const sticks = usbSticks();
    if (!sticks.length) { if (why === 'button') usbLast = { at: Date.now(), why: why, ok: false, text: 'no USB stick found' }; return; }
    flush();
    sticks.forEach((st) => {
        let remounted = false, msg = '', good = false;
        try {
            if (st.ro) { cp.execFileSync('mount', ['-o', 'remount,rw', st.mp], { stdio: 'pipe', timeout: 15000 }); remounted = true; }
            const base = path.join(st.mp, USB_DIR);
            const a = copyNew(DATA, path.join(base, 'logs'), /^drive-.*\.jsonl$/);
            const b = copyNew(CAPS, path.join(base, 'caps'), /^cap-.*\.raw\.gz$/);
            const c = copyNew(CENTER, path.join(base, 'center'), /^scr-.*\.raw\.gz$/);
            good = a.ok === a.total && b.ok === b.total && c.ok === c.total;
            msg = 'logs ' + a.ok + '/' + a.total + ', caps ' + b.ok + '/' + b.total + ', screens ' + c.ok + '/' + c.total + (good ? ' on USB' : ' - NOT all on USB');
        } catch (e) { msg = 'failed: ' + String(e.stderr || e.message).split('\n')[0]; }
        if (remounted) { try { cp.execFileSync('sync'); } catch (e) {} try { cp.execFileSync('mount', ['-o', 'remount,ro', st.mp], { stdio: 'pipe', timeout: 15000 }); } catch (e) { msg += '; back to ro failed'; } }
        line('usb', st.mp, msg, { why: why });
        usbLast = { at: Date.now(), why: why, ok: good, text: msg };
    });
}
setTimeout(() => { usbSync('start'); setInterval(() => usbSync('every10min'), USB_EVERY_MS); }, USB_FIRST_MS);

/* ------------------------------------------------------------------ 0.5.0: control socket for the app */
// Newline-delimited JSON on a Unix socket, as carplay-map's control socket (group tm_oap_app, 0660):
//   app -> logger  {"cmd":"status"} | {"cmd":"copy"}
//   logger -> app  {"ev":"status", ...} on connect, after each command and every 2 s
const CTL = process.env.DRIVE_LOG_CTL || '/dev/shm/ker-drive-logger/ctl.sock';
let usbBusy = false;
function groupGid(name) {
    try { const l = fs.readFileSync('/etc/group', 'utf8').split('\n').find((x) => x.indexOf(name + ':') === 0); if (l) return parseInt(l.split(':')[2], 10) || -1; } catch (e) {}
    return -1;
}
function dirFiles(dir, re) {
    let n = 0, bytes = 0;
    try { fs.readdirSync(dir).filter((x) => re.test(x)).forEach((x) => { n++; try { bytes += fs.statSync(path.join(dir, x)).size; } catch (e) {} }); } catch (e) {}
    return { n: n, bytes: bytes };
}
function freeMB(mp) {
    try { const out = String(cp.execFileSync('df', ['-k', mp], { stdio: 'pipe', timeout: 3000 })); const m = /\n\S+\s+\d+\s+\d+\s+(\d+)/.exec(out); return m ? Math.round(+m[1] / 1024) : -1; } catch (e) { return -1; }
}
function logged(re) { let n = 0; Object.keys(stats).forEach((k) => { if (re.test(k)) n += stats[k].logged; }); return n; }
function statusObj() {
    return {
        ev: 'status', version: VERSION, upSec: Math.round((Date.now() - t0) / 1000), busy: usbBusy,
        logs: dirFiles(DATA, /^drive-.*\.jsonl$/), caps: dirFiles(CAPS, /^cap-.*\.raw\.gz$/), center: dirFiles(CENTER, /^scr-.*\.raw\.gz$/),
        turn: logged(/^Light\.Indicators$/), lca: logged(/^LCA\./),
        usb: usbSticks().map((st) => ({ mp: st.mp, ro: st.ro, freeMB: freeMB(st.mp) })),
        last: usbLast ? Object.assign({ agoSec: Math.round((Date.now() - usbLast.at) / 1000) }, usbLast) : null
    };
}
(function startControl() {
    const net = require('net');
    const clients = new Set();
    const send = (sock, obj) => { try { sock.write(JSON.stringify(obj) + '\n'); } catch (e) {} };
    const sendAll = () => { if (clients.size) { const s = statusObj(); clients.forEach((c) => send(c, s)); } };
    const copy = () => {
        if (usbBusy) return;
        usbBusy = true; sendAll();
        setTimeout(() => { try { usbSync('button'); } catch (e) { usbLast = { at: Date.now(), why: 'button', ok: false, text: 'failed: ' + e.message }; } usbBusy = false; sendAll(); }, 100);
    };
    mkdirs(path.dirname(CTL));
    try { fs.unlinkSync(CTL); } catch (e) {}
    const srv = net.createServer((sock) => {
        clients.add(sock);
        sock.on('error', () => {}); sock.on('close', () => clients.delete(sock));
        let b = '';
        sock.on('data', (d) => {
            b += d.toString('utf8'); let i;
            while ((i = b.indexOf('\n')) >= 0) {
                const l = b.slice(0, i).trim(); b = b.slice(i + 1);
                if (!l) continue;
                let m; try { m = JSON.parse(l); } catch (e) { continue; }
                if (m.cmd === 'copy') { line('n', 'app', 'copy button'); copy(); } else send(sock, statusObj());
            }
        });
        send(sock, statusObj());
    });
    srv.on('error', (e) => note('control: ' + (e && e.message || e)));
    srv.listen(CTL, () => {
        try { const g = groupGid('tm_oap_app'); if (g >= 0) fs.chownSync(CTL, 0, g); fs.chmodSync(CTL, parseInt('660', 8)); } catch (e) { note('control perm: ' + (e && e.message || e)); }
        note('control socket ' + CTL);
    });
    setInterval(sendAll, 2000);
})();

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
    const has = (n) => (entry.fields && entry.fields[n] && entry.fields[n].notifier) || (entry.events && entry.events[n]);   // 0.6.2: notified names only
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
