'use strict';
// ker-cluster-preview: show a still design image full screen on the cluster for a short while.
// Reads cluster-preview*.png (1920x720, 8-bit RGB/RGBA) from the USB stick, shows each one for
// SHOW_MS on cluster-render's panel layer (above the gauges, below the stock telltales), then
// hides it and exits. The AA map mirror is paused meanwhile and restarted after.
// Always exits 1 so the Store shows the result in red; nothing stays installed or running.
var fs = require('fs'), path = require('path'), cp = require('child_process');
var SHOW_MS = 30000, MAX_IMAGES = 4;
function done(msg) { process.stdout.write(msg + '\n'); process.stderr.write(msg + '\n'); process.exit(1); }
function run(cmd, args) { try { return String(cp.execFileSync(cmd, args, { stdio: 'pipe', timeout: 15000 })); } catch (e) { return String((e.stdout || '') + (e.stderr || '') || e.message); } }

var MIRROR = '/var/opt/carplay-map/current/carplay-map-cluster.js';
var CLIENT = '/var/opt/cluster-render/current/cluster_render_client.js';
var lib, ClusterRender;
try { lib = require(MIRROR); } catch (e) { done('PREVIEW: needs "CarPlay map -> cluster" installed (' + e.message + ')'); }
try { ClusterRender = require(CLIENT).ClusterRender; } catch (e) { done('PREVIEW: needs cluster-render installed (' + e.message + ')'); }

var mounts = run('cat', ['/proc/mounts']).split('\n').map(function (l) { return l.split(' '); })
    .filter(function (p) { return /^\/dev\/sd/.test(p[0]); }).map(function (p) { return p[1].replace(/\\040/g, ' '); });
var imgs = [];
mounts.forEach(function (mp) {
    try { fs.readdirSync(mp).filter(function (n) { return /^cluster-preview.*\.png$/i.test(n); }).sort().forEach(function (n) { imgs.push(path.join(mp, n)); }); } catch (e) {}
});
if (!mounts.length) done('PREVIEW: NO USB STICK FOUND. Put cluster-preview.png on a USB stick and plug it in.');
if (!imgs.length) done('PREVIEW: no cluster-preview*.png in the USB root (' + mounts.join(', ') + ')');
imgs = imgs.slice(0, MAX_IMAGES);

var frames = [];
for (var i = 0; i < imgs.length; i++) {
    var im;
    try { im = lib.decodePNG(fs.readFileSync(imgs[i])); } catch (e) { done('PREVIEW: ' + path.basename(imgs[i]) + ': ' + e.message); }
    if (im.width !== 1920 || im.height !== 720) done('PREVIEW: ' + path.basename(imgs[i]) + ' is ' + im.width + 'x' + im.height + ', needs 1920x720');
    var rgba = Buffer.alloc(1920 * 720 * 4);
    for (var p = 0, q = 0; p < 1920 * 720; p++) {
        rgba[q++] = im.data[p * im.channels]; rgba[q++] = im.data[p * im.channels + 1]; rgba[q++] = im.data[p * im.channels + 2];
        rgba[q++] = im.channels === 4 ? im.data[p * 4 + 3] : 255;
    }
    frames.push({ name: path.basename(imgs[i]), rgba: rgba });
}

var mirrorWasActive = run('systemctl', ['is-active', 'carplay-map.service']).trim().split('\n')[0] === 'active';
if (mirrorWasActive) run('systemctl', ['stop', 'carplay-map.service']);
var events = [];
var cr = new ClusterRender('ker_cluster_preview', '/dev/shm/cluster-render/render.sock');
cr.on('refused', function (op, ref, why) { events.push('refused ' + op + (why ? ': ' + why : '')); });
cr.on('layer', function (ref, st, why) { events.push('layer ' + st + (why ? ': ' + why : '')); });
var ref = cr.image({ target: 'panel', x: 0, y: 0, w: 1920, h: 720, iw: 1920, ih: 720, contend: true, sampling: 'nearest' });
var finished = false;
function finish(why) {
    if (finished) return; finished = true;
    try { cr.set(ref, { visible: false }); } catch (e) {}
    setTimeout(function () {
        try { cr.close(); } catch (e) {}
        if (mirrorWasActive) run('systemctl', ['start', 'carplay-map.service']);
        done('PREVIEW ' + why + ': showed ' + frames.map(function (f) { return f.name; }).join(', ') + ' for ' + (SHOW_MS / 1000) + ' s each' +
            (events.length ? ' | ' + events.slice(-4).join('; ') : '') + ' | map mirror ' + (mirrorWasActive ? 'restarted' : 'was not running') + ' | OK (not an error)');
    }, 300);
}
if (!ref) finish('layer refused');
var idx = 0;
function show() {
    if (finished) return;
    if (idx >= frames.length) return finish('done');
    cr.pixels(ref, null, frames[idx].rgba);
    cr.set(ref, { visible: true });
    idx++;
    setTimeout(show, SHOW_MS);
}
cr.on('ready', function () { show(); });
cr.connect();
setTimeout(function () { if (!idx) finish('cluster-render did not answer'); }, 15000);
setTimeout(function () { finish('timeout'); }, SHOW_MS * frames.length + 20000);
