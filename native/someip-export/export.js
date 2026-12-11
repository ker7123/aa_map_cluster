// ker-someip-export 1.3.1: copies read-only diagnostics from the head unit to plugged-in USB sticks.
// Runs once per install as the Store's "activate" hook (root, Node 8). Reads only; writes only to the stick.
'use strict';
var fs = require('fs'), path = require('path'), cp = require('child_process');
var DIR = 'mgu-export';
var COPY = [
    ['/etc/oap/someip/someip-interfaces.json', 'someip-interfaces.json'],
    ['/var/opt/iteriodev-turnview/turnview.log', 'turnview.log'],
    ['/var/opt/iteriodev-turnview/turnview.log.1', 'turnview.log.1'],
    ['/var/opt/iteriodev-turnview/settings.json', 'turnview-settings.json'],
    ['/etc/os-release', 'os-release.txt'],
    ['/etc/version', 'etc-version.txt'],
    ['/etc/sw_version', 'etc-sw_version.txt'],
    ['/etc/build', 'etc-build.txt'],
    ['/var/opt/ker-ambient/log/ambient.log', 'ambient-app/ambient.log'],
    ['/var/opt/ker-ambient/log/ambient.log.1', 'ambient-app/ambient.log.1'],
    ['/var/opt/ker-ambient/results.txt', 'ambient-app/results.txt'],
    ['/var/opt/ker-ambient/config.json', 'ambient-app/config.json'],
    ['/var/opt/ker-aa-map/mirror.log', 'aa-map-app/mirror.log'],
    ['/var/opt/ker-aa-map/mirror.log.1', 'aa-map-app/mirror.log.1'],
    ['/var/opt/ker-aa-map/user-region.json', 'aa-map-app/user-region.json']
];
var MAX = 20 * 1024 * 1024;

function unescapeMount(s) { return s.replace(/\\([0-7]{3})/g, function (m, o) { return String.fromCharCode(parseInt(o, 8)); }); }
// 0.4.0: a stick is a mount under the usual removable roots, or a FAT/exFAT/NTFS filesystem on a USB disk (/dev/sd*).
// eMMC system partitions (/dev/mmcblk*, dm-*, ubi) are never written to.
var STICK_FS = /^(vfat|msdos|exfat|ntfs|ntfs3|fuseblk|fuse\.exfat|fuse\.ntfs)$/;
var STICK_ROOT = /^\/(media|run\/media|mnt\/usb|mnt\/media|mnt\/umass|fs\/usb|var\/run\/media)/;
var SYS_FS = /^(proc|sysfs|tmpfs|devtmpfs|devpts|cgroup2?|securityfs|debugfs|tracefs|pstore|mqueue|hugetlbfs|configfs|bpf|autofs|overlay|squashfs|rootfs|fusectl|binfmt_misc|ramfs|nsfs)$/;
var allMounts = [], others = [], roSticks = {};
function sticks() {
    var list = [];
    try {
        fs.readFileSync('/proc/mounts', 'utf8').split('\n').forEach(function (l) {
            var f = l.split(' ');
            if (f.length < 4) return;
            var mp = unescapeMount(f[1]), type = f[2], ro = (',' + f[3] + ',').indexOf(',ro,') >= 0;
            if (!SYS_FS.test(type)) allMounts.push(f[0] + ' ' + mp + ' ' + type + (ro ? ' ro' : ''));
            // 0.5.0: only real USB disks (/dev/sd*); other mounts, even under /media, are internal and never written.
            if (f[0].indexOf('/dev/sd') === 0 && mp !== '/' && list.indexOf(mp) < 0) { list.push(mp); if (ro) roSticks[mp] = true; }
            else if (STICK_ROOT.test(mp) && mp !== '/') others.push(mp);
        });
    } catch (e) { allMounts.push('/proc/mounts ' + e.code); }
    return list;
}
function exists(p) { try { fs.statSync(p); return true; } catch (e) { return false; } }
function ls(dir, re) {
    try { return fs.readdirSync(dir).filter(function (n) { return !re || re.test(n); }).sort().join('\n  '); }
    catch (e) { return '(' + e.code + ')'; }
}
function diagnostics() {
    var out = [];
    out.push('ker-someip-export 1.3.1, ' + new Date().toISOString());
    out.push('/usr/lib/oap-mainapp (iDrive 7 MainApp): ' + exists('/usr/lib/oap-mainapp'));
    out.push('/usr/lib/oap-mainapp21 (iDrive 8 MainApp): ' + exists('/usr/lib/oap-mainapp21'));
    out.push('AVB / camera libraries in /usr/lib:\n  ' + ls('/usr/lib', /ias|avb|media_transport|camera|mfx|libva/i));
    out.push('programs in /usr/bin matching camera/avb/video:\n  ' + ls('/usr/bin', /cam|avb|video|winston|grab/i));
    out.push('installed tools in /var/opt:\n  ' + ls('/var/opt'));
    out.push('files in /etc matching version/build/release:\n  ' + ls('/etc', /version|build|release|variant/i));
    return out.join('\n') + '\n';
}
// 0.3.0: names and sizes only (no contents) of the head unit's HMI resource folders, to find stock cluster
// graphics such as the ACC / driving-assistance view. Depth and entry count are capped.
var HMI_ROOTS = ['/mnt/dataro/data/hmi', '/mnt/dataro/data/hmi8', '/opt/hmi', '/usr/share/hmi', '/mnt/dataro/data'];
var LIST_MAX = 60000, LIST_DEPTH = 7;
function hmiListing() {
    var lines = [], hits = [], seen = {};
    var KEY = /acc|cruise|assist|kombi|cluster|driving|dcc|ldm|distance/i;
    function walk(dir, depth) {
        if (lines.length >= LIST_MAX || depth > LIST_DEPTH || seen[dir]) return;
        seen[dir] = true;
        var names;
        try { names = fs.readdirSync(dir).sort(); } catch (e) { lines.push(dir + '/  (' + e.code + ')'); return; }
        names.forEach(function (n) {
            if (lines.length >= LIST_MAX) return;
            var p = path.join(dir, n), st;
            try { st = fs.lstatSync(p); } catch (e) { return; }
            if (st.isSymbolicLink()) { lines.push(p + ' -> link'); return; }
            if (st.isDirectory()) { lines.push(p + '/'); walk(p, depth + 1); }
            else { lines.push(p + '  ' + st.size); if (KEY.test(n)) hits.push(p + '  ' + st.size); }
        });
    }
    HMI_ROOTS.forEach(function (r) { if (exists(r)) walk(r, 0); else lines.push(r + '/  (missing)'); });
    if (lines.length >= LIST_MAX) lines.push('... cut at ' + LIST_MAX + ' entries');
    return { all: lines.join('\n') + '\n', hits: hits.join('\n') + '\n' };
}
// 0.7.0: (a) the Turn View app's own log (camera ask details), found by name under the app data roots;
// (b) a copy of the stock assisted-driving view assets (ACC bars, distance carpet, lead car...) for personal study.
function findFiles(roots, names, maxDepth) {
    var out = [];
    function walk(dir, depth) {
        if (depth > maxDepth || out.length > 20) return;
        var list; try { list = fs.readdirSync(dir); } catch (e) { return; }
        list.forEach(function (n) {
            var p = path.join(dir, n), st; try { st = fs.lstatSync(p); } catch (e) { return; }
            if (st.isDirectory()) walk(p, depth + 1);
            else if (st.isFile() && names.indexOf(n) >= 0 && st.size <= MAX) out.push(p);
        });
    }
    roots.forEach(function (r) { walk(r, 0); });
    return out;
}
function treeFiles(root, prefix) {
    var out = [];
    function walk(dir, rel) {
        var list; try { list = fs.readdirSync(dir).sort(); } catch (e) { return; }
        list.forEach(function (n) {
            var p = path.join(dir, n), st; try { st = fs.lstatSync(p); } catch (e) { return; }
            if (st.isDirectory()) walk(p, rel + n + '/');
            else if (st.isFile() && st.size <= MAX) out.push([prefix + rel + n, fs.readFileSync(p)]);
        });
    }
    walk(root, '');
    return out;
}
function mkdirs(d) { if (exists(d)) return; mkdirs(path.dirname(d)); fs.mkdirSync(d); }
function writeFile(dst, data) {
    var fd = fs.openSync(dst, 'w');
    fs.writeSync(fd, data, 0, data.length, 0);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    if (fs.statSync(dst).size !== data.length) throw new Error('size mismatch');
}
function done(status, failed) {
    console.log(JSON.stringify({ status: status }));
    if (failed) console.log(status);
    process.exit(failed ? 1 : 0); // on failure the Store shows this text in red and installs nothing
}
function mountsSummary() { var t = allMounts.join('; '); return t.length > 700 ? t.slice(0, 700) + ' ...' : t; }

var files = [];
COPY.forEach(function (c) {
    try {
        if (fs.statSync(c[0]).size > MAX) return;
        files.push([c[1], fs.readFileSync(c[0])]);
    } catch (e) {}
});
files.push(['diagnostics.txt', Buffer.from(diagnostics(), 'utf8')]);
var hl = hmiListing();
files.push(['hmi-files.txt', Buffer.from(hl.all, 'utf8')]);
files.push(['hmi-files-acc-cluster.txt', Buffer.from(hl.hits, 'utf8')]);
findFiles(['/var/opt/public', '/var/opt/personal'], ['turnview.log', 'camreq.json'], 7).forEach(function (p, i) {
    try { files.push(['turnview-app-' + i + '-' + path.basename(p), fs.readFileSync(p)]); } catch (e) {}
});
files = files.concat(treeFiles('/mnt/dataro/data/hmi/bmw/id7/widgetasset/sichtabsicht', 'sichtabsicht/'));
// 0.9.0: the AA mirror's own state and log (read-only: systemctl is-active / journalctl)
function run(cmd, args, ms) { try { return String(cp.execFileSync(cmd, args, { stdio: 'pipe', timeout: ms || 15000 })); } catch (e) { return String((e.stdout || '') + (e.stderr || '') || e.message); } }
var mirrorState = run('systemctl', ['is-active', 'carplay-map.service']).trim().split('\n')[0];
var mirrorLog = run('journalctl', ['-u', 'carplay-map.service', '-n', '400', '--no-pager', '-o', 'short-iso']);
var mirrorFile = ''; try { mirrorFile = fs.readFileSync('/var/opt/carplay-map/mirror.log', 'utf8'); } catch (e) {}
if (mirrorFile) { files.push(['carplay-map-mirror.log', Buffer.from(mirrorFile, 'utf8')]); mirrorLog = mirrorFile; }
files.push(['carplay-map-journal.txt', Buffer.from(mirrorLog, 'utf8')]);
files.push(['cluster-render-journal.txt', Buffer.from(run('journalctl', ['-u', 'cluster-render.service', '-n', '200', '--no-pager', '-o', 'short-iso']), 'utf8')]);
// 0.9.2: the Android Auto signal's history since the last start (time HH:MM:SS + value), not the snapshots
var mlines = mirrorLog.trim().split('\n'), start = 0;
mlines.forEach(function (l, i) { if (/a iniciar|starting|cluster-render|gate ON|gate unavailable/i.test(l) && /gate ON|gate unavailable/.test(l)) start = i; });
var mirrorTail = mlines.slice(start).filter(function (l) { return /AA gate: is|AA gate: video|gate ON|gate unavailable|getter failed|erro|fail/i.test(l) && !/snap:/.test(l); })
    .slice(-12).map(function (l) { var t = (l.match(/T(\d\d:\d\d:\d\d)/) || [])[1] || ''; return t + ' ' + l.replace(/^\S+\s+/, '').replace('AA gate: ', '').replace('isVideoStreaming', 'stream').replace('videoFocusRequest', 'focus').slice(0, 70); }).join(' / ');
// 1.0.0: read-only camera service check (camprobe.js, getters only)
var camRaw = run('node', [path.join(__dirname, 'camprobe.js')], 40000).trim().split('\n').pop() || '';
files.push(['camera-probe.json', Buffer.from(camRaw, 'utf8')]);
var camSummary = 'CAMERA+PDC ';
try {
    var cj = JSON.parse(camRaw);
    if (cj.error) camSummary += 'error: ' + cj.error;
    else camSummary += Object.keys(cj.services).map(function (k) {
        var v = cj.services[k], vals = Object.keys(v.fields).filter(function (f) { return !/^ERR/.test(v.fields[f]); }).map(function (f) { return f + '=' + v.fields[f].slice(0, 30); });
        var heard = Object.keys(v.heard || {}).filter(function (f) { return v.heard[f].n; }).map(function (f) { return f.replace(/^(distanceNotification|DistanceNotification)/, '') + ' ' + v.heard[f].n + 'x/' + v.heard[f].changes + 'chg'; });
        return k + ':' + (v.error ? 'x' : (v.available === true ? 'up' : v.available === false ? 'down' : '?')) + (vals.length ? '(' + vals.slice(0, 3).join(',') + ')' : '') + (heard.length ? '[' + heard.slice(0, 3).join(',') + ']' : '');
    }).join(' ');
} catch (e) { camSummary += 'unreadable: ' + camRaw.slice(0, 120); }
// 1.2.0: the drive logger's files (ker-drive-logger), copied to drive-logs/, with a count of the key signals
var DRIVE_DIR = '/var/opt/ker-drive-logger/logs';
var driveSummary = 'DRIVE LOG: ';
(function () {
    var names; try { names = fs.readdirSync(DRIVE_DIR).filter(function (n) { return /^drive-.*\.jsonl$/.test(n); }).sort(); }
    catch (e) { driveSummary += 'none (' + (exists('/var/opt/ker-drive-logger') ? e.code : 'logger not installed') + ')'; return; }
    var KEY = { 'Light.Indicators': 'turn', 'LCA.requestWarningSteeringWheelExteriorMirror': 'LCA', 'LCA.lateralCollisionAvoidanceQualifiers': 'LCAq',
        'FASuS.statusDistanceSideProtectionLeft': 'sideL', 'VSM.displayEPBOperation': 'EPB', 'FES.statusFESDriveDynamics': 'mode', 'CDS.statusGearIndicator': 'gear', 'Kombi.newCCMessage': 'cc', 'TSD.displaySpeedLimitAndNoPassingRestriction': 'sign' };
    var count = {}, ups = {}, bytes = 0, lines = 0;
    names.forEach(function (n) {
        var text; try { text = fs.readFileSync(path.join(DRIVE_DIR, n), 'utf8'); } catch (e) { return; }
        bytes += text.length;
        if (text.length <= MAX) files.push(['drive-logs/' + n, Buffer.from(text, 'utf8')]);
        text.split('\n').forEach(function (l) {
            if (!l) return; lines++;
            var m = /"k":"(\w+)","s":"([^"]+)"/.exec(l); if (!m) return;
            if (m[1] === 'v' && KEY[m[2]]) count[KEY[m[2]]] = (count[KEY[m[2]]] || 0) + 1;
            if (m[1] === 'up') ups[m[2]] = true;
        });
    });
    driveSummary += names.length + ' files, ' + Math.round(bytes / 1024) + ' KB, ' + lines + ' lines; ' +
        Object.keys(KEY).map(function (k) { return KEY[k] + ' ' + (count[KEY[k]] || 0); }).join(', ') +
        '; LCA service ' + (ups.LCA ? 'reached' : 'NOT reached');
})();
// 1.2.0: cluster captures (ker-drive-logger 0.3.0+), copied to drive-caps/
(function () {
    var CD = '/var/opt/ker-drive-logger/caps', names;
    try { names = fs.readdirSync(CD).filter(function (n) { return /^cap-.*\.raw\.gz$/.test(n); }).sort(); } catch (e) { driveSummary += '; caps none'; return; }
    var bytes = 0;
    names.forEach(function (n) { try { var b = fs.readFileSync(path.join(CD, n)); bytes += b.length; files.push(['drive-caps/' + n, b]); } catch (e) {} });
    driveSummary += '; caps ' + names.length + ' (' + Math.round(bytes / 1048576) + ' MB)';
})();
// 1.3.0: the custom cluster's (ker-cluster) signal check and log, copied to cluster-app/
(function () {
    var CD = '/var/opt/ker-cluster', got = [];
    ['status.txt', 'log/cluster.log', 'log/cluster.log.1'].forEach(function (n) {
        try { files.push(['cluster-app/' + n.replace('log/', ''), fs.readFileSync(path.join(CD, n))]); got.push(n); } catch (e) {}
    });
    driveSummary = 'CLUSTER APP: ' + (got.length ? got.length + ' files' : (exists(CD) ? 'no status yet' : 'not installed')) + ' | ' + driveSummary;
})();
var haveCatalog = files.some(function (f) { return f[0] === 'someip-interfaces.json'; });
var mounts = sticks();
console.log('files: ' + files.map(function (f) { return f[0]; }).join(', ') + '; sticks: ' + (mounts.join(', ') || 'none'));
// 0.5.0: remove only what earlier versions of this tool wrote to non-USB mounts under the removable roots.
var OUR_FILES = ['someip-interfaces.json', 'turnview.log', 'turnview.log.1', 'turnview-settings.json', 'os-release.txt',
    'etc-version.txt', 'etc-sw_version.txt', 'etc-build.txt', 'diagnostics.txt', 'hmi-files.txt', 'hmi-files-acc-cluster.txt'];
var cleaned = [];
others.forEach(function (mp) {
    try {
        var d = path.join(mp, DIR);
        if (exists(d) && fs.readFileSync(path.join(d, 'diagnostics.txt'), 'utf8').indexOf('ker-someip-export') === 0) {
            OUR_FILES.forEach(function (n) { try { fs.unlinkSync(path.join(d, n)); } catch (e) {} });
            try { fs.rmdirSync(d); } catch (e) {}
            cleaned.push(d);
        }
        var old = path.join(mp, 'someip-interfaces.json'); // 0.1.0 wrote here; remove only if identical to the catalog
        var cat = files.filter(function (f) { return f[0] === 'someip-interfaces.json'; })[0];
        if (cat && exists(old) && fs.readFileSync(old).equals(cat[1])) { fs.unlinkSync(old); cleaned.push(old); }
    } catch (e) {}
});
if (!mounts.length) done(driveSummary + ' | ' + camSummary + ' | MIRROR ' + mirrorState + ': ' + mirrorTail + ' | NO USB STICK FOUND' + (cleaned.length ? '; cleaned ' + cleaned.join(', ') : '') + '. mounts: ' + mountsSummary(), true);

var ok = [], bad = [];
// 0.6.0: the head unit mounts USB sticks read-only. Remount the stick (only the /dev/sd* one) read-write for the copy,
// then put it back to read-only. Nothing on the head unit's own storage is remounted.
function mount(args) { try { cp.execFileSync('mount', args, { stdio: 'pipe', timeout: 15000 }); } catch (e) { throw new Error('mount ' + args.join(' ') + ': ' + String(e.stderr || e.message).trim().split('\n')[0]); } }
var remounted = [];
mounts.forEach(function (mp) {
    var dir = path.join(mp, DIR);
    var wasRo = !!roSticks[mp];
    try {
        if (wasRo) { mount(['-o', 'remount,rw', mp]); remounted.push(mp); }
        try { fs.mkdirSync(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        files.forEach(function (f) { var dst = path.join(dir, f[0]); mkdirs(path.dirname(dst)); writeFile(dst, f[1]); });
        ok.push(dir);
    } catch (e) { bad.push(mp + ' (' + (e.code || String(e.message).split('\n')[0]) + ')'); }
    if (wasRo) { try { cp.execFileSync('sync'); } catch (e) {} try { mount(['-o', 'remount,ro', mp]); } catch (e) { bad.push(mp + ' back to ro failed'); } }
});
function snapReport() {
    var parts = [];
    mounts.forEach(function (mp) {
        var d = path.join(mp, 'aa-snaps'), names;
        try { names = fs.readdirSync(d).filter(function (n) { return /^snap_.*\.png$/.test(n); }).sort(); }
        catch (e) { parts.push('aa-snaps: none on ' + mp); return; }
        var bytes = 0; names.forEach(function (n) { try { bytes += fs.statSync(path.join(d, n)).size; } catch (e) {} });
        parts.push('AA SNAPS: ' + names.length + ' files, ' + Math.round(bytes / 1048576) + ' MB' +
            (names.length ? ', newest: ' + names.slice(-3).join(', ') : ''));
    });
    return parts.join('; ');
}
var snaps = driveSummary + ' | ' + camSummary + ' | MIRROR ' + mirrorState + ': ' + mirrorTail + ' | ' + snapReport();
if (!ok.length) done('COPY FAILED: ' + bad.join(', ') + '. mounts: ' + mountsSummary(), true);
// 0.5.0: success also ends as a "failed" install on purpose, so the Store shows where the files went.
done(snaps + ' | OK (not an error): copied ' + files.length + ' files to ' + ok.join(', ') +
    (haveCatalog ? '' : '; someip-interfaces.json not found') +
    (bad.length ? '; failed: ' + bad.join(', ') : '') +
    (cleaned.length ? '; cleaned ' + cleaned.join(', ') : '') +
    (remounted.length ? '; stick was read-only, remounted rw for the copy and back to ro' : ''), true);
