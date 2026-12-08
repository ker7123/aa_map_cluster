'use strict';
// camprobe.js (ker-someip-export): READ-ONLY check of the head unit's camera video services.
// Builds proxies with BMW's own IFConfigGenerator (loaded from the MainApp bundle, the way
// alexp50/bmw-apps remote-telemetry-bridge does it, MIT) and only reads getters. No method is called,
// nothing is subscribed or set. Prints one JSON line and exits (hard stop after 25 s).
const fs = require('fs');
const TARGETS = [{"id": "de.bmw.infotainment.sdi.aap.androidautoprojectedmanager.AndroidAutoProjectedManager", "short": "AndroidAutoProjectedManager", "inst": "AndroidAutoProjectedManagerInst1", "fields": ["entryButtonVisibility", "featureConfiguration", "isVideoStreaming", "projectedGuidanceActive", "projectedGuidanceMetadataAvailable", "projectedSpeechActive", "showAttentionScreen"]}, {"id": "de.bmw.infotainment.video.cameraproxy.ICAM2Proxy", "short": "ICAM2Proxy", "inst": "1", "fields": ["cameraProxyState", "currentState", "streamInfo", "targetBitrate"]}, {"id": "de.bmw.infotainment.video.cameraproxy.CameraProxy", "short": "CameraProxy", "inst": "1", "fields": ["cameraProxyState", "streamInfo", "targetBitrate"]}, {"id": "de.bmw.dass.XView3D", "short": "XView3D", "inst": "1", "fields": ["ActivationMode", "BowlMolding", "Brightness", "Contrast", "CurrentState", "DegradationDriveRecorder", "DegradationSideView", "DegradationTopView", "FeedbackSA2", "Handshake", "LeftPanelBirdsEyeView", "ObstacleIdentification", "PBAactive", "PosAngleFreecamera", "SBAactive", "Trajectories"]}, {"id": "de.bmw.infotainment.intelligence.cameraprovider.CameraProvider", "short": "CameraProvider", "inst": "1", "fields": ["cameraStatus", "currentClient", "framerate", "illuminationMode", "imageQuality", "userClientAttached"]}, {"id": "de.bmw.infotainment.video.dasvideo.DasVideo", "short": "DasVideo", "inst": "1", "fields": ["dasVideoState", "watchdogState"]}, {"id": "de.bmw.infotainment.video.cameraplayer.CameraPlayer", "short": "CameraPlayer#1", "inst": "1", "fields": ["cameraPlayerState"]}, {"id": "de.bmw.infotainment.video.cameraplayer.CameraPlayer", "short": "CameraPlayer#2", "inst": "2", "fields": ["cameraPlayerState"]}, {"id": "de.bmw.infotainment.video.cameraplayer.ParkCameraPlayer", "short": "ParkCameraPlayer", "inst": "1", "fields": ["cameraPlayerState", "watchdogState"]}, {"id": "de.bmw.infotainment.video.videobuffer.VideoBuffer", "short": "VideoBuffer", "inst": "VideoBuffer", "fields": ["currentConfiguration", "currentStatus"]}, {"id": "de.bmw.infotainment.video.videodisplaystatus.VideoDisplayStatus", "short": "VideoDisplayStatus", "inst": "1", "fields": ["videoDisplayStatus"]}, {"id": "de.bmw.infotainment.video.cameraplayer.NiViCameraPlayer", "short": "NiViCameraPlayer", "inst": "1", "fields": ["cameraPlayerState"]}];
const out = { started: new Date().toISOString(), services: {} };
function finish() { try { process.stdout.write(JSON.stringify(out) + '\n'); } catch (e) {} process.exit(0); }
setTimeout(finish, 25000);
function loadGenerator() {
    const APPMGMT = '/usr/lib/oap-mainapp/src/AppManagement/AppManagement.js';
    const text = fs.readFileSync(APPMGMT, 'utf8');
    const m = /"someip-interfaces-generator\/IFConfigGenerator(?:\.js)?":(\d+)/.exec(text);
    if (!m) throw new Error('IFConfigGenerator not found');
    const tail = /,\{\},\[\d+\]\)\s*;?\s*$/;
    if (!tail.test(text)) throw new Error('unexpected AppManagement bundle');
    return new Function('require', 'return ' + text.replace(tail, ',{},[])'))(require)(m[1]);
}
let someip, gen, db;
try { someip = require('/usr/lib/someip.node'); } catch (e) { out.error = 'someip.node: ' + e.message; finish(); }
try { gen = loadGenerator(); } catch (e) { out.error = 'generator: ' + e.message; finish(); }
try { db = JSON.parse(fs.readFileSync('/etc/oap/someip/someip-interfaces.json', 'utf8')); } catch (e) { out.error = 'catalog: ' + e.message; finish(); }
let chain = Promise.resolve();
function tick(fn) { const r = chain.then(() => new Promise((res, rej) => setImmediate(() => { try { Promise.resolve(fn()).then(res, rej); } catch (e) { rej(e); } }))); chain = r.catch(() => {}); return r; }
const short = (v) => { try { const s = typeof v === 'object' ? JSON.stringify(v) : String(v); return s.length > 120 ? s.slice(0, 120) + '...' : s; } catch (e) { return '?'; } };
TARGETS.forEach((t) => {
    const r = out.services[t.short] = { available: null, fields: {} };
    let cfg;
    try {
        const attrs = {}; t.fields.forEach((f) => { attrs[f] = 'r'; });
        const one = { proxies: {}, providers: {} }; one.proxies[t.id] = { attributes: attrs, instances: t.inst };
        const configs = gen.generate(db, one); cfg = configs[t.id] || configs[Object.keys(configs)[0]];
    } catch (e) { r.error = 'config: ' + e.message; return; }
    tick(() => someip.buildProxy(cfg, t.inst).then((p) => p.init().then(() => p))).then((p) => {
        try { p.subscribeToAvailability((a) => { r.available = !!a; }); } catch (e) { r.availErr = e.message; }
        setTimeout(() => {
            t.fields.forEach((f) => {
                tick(() => p.getValue(f, 2500)).then((v) => { r.fields[f] = short(v); }, (e) => { r.fields[f] = 'ERR ' + (e && e.message || e); });
            });
        }, 4000);
    }, (e) => { r.error = 'proxy: ' + (e && e.message || e); });
});
setTimeout(finish, 20000);
