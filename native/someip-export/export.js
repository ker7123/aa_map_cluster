// ker-someip-export: copies the head unit's SOME/IP catalog to plugged-in USB sticks.
// Runs once per install as the Store's "activate" hook (root, Node 8). Read-only on the car side.
'use strict';
var fs = require('fs'), path = require('path');
var SRC = '/etc/oap/someip/someip-interfaces.json';
var OUT = 'someip-interfaces.json';

function unescapeMount(s) { return s.replace(/\\([0-7]{3})/g, function (m, o) { return String.fromCharCode(parseInt(o, 8)); }); }
function sticks() {
    var list = [];
    try {
        fs.readFileSync('/proc/mounts', 'utf8').split('\n').forEach(function (l) {
            var f = l.split(' ');
            if (f.length < 4) return;
            var mp = unescapeMount(f[1]);
            if (mp.indexOf('/media/') === 0 && list.indexOf(mp) < 0) list.push(mp);
        });
    } catch (e) {}
    return list;
}
function done(status) {
    console.log(JSON.stringify({ status: status }));
    process.exit(0); // never fail the install; the status line says what happened
}

var data;
try { data = fs.readFileSync(SRC); }
catch (e) { done('source missing: ' + SRC + ' (' + e.code + ')'); }
var mounts = sticks();
console.log('catalog ' + SRC + ': ' + data.length + ' bytes; sticks: ' + (mounts.join(', ') || 'none'));
if (!mounts.length) done('no USB stick mounted under /media - plug one in and reinstall');

var ok = [], bad = [];
mounts.forEach(function (mp) {
    var dst = path.join(mp, OUT);
    try {
        var fd = fs.openSync(dst, 'w');
        fs.writeSync(fd, data, 0, data.length, 0);
        fs.fsyncSync(fd);
        fs.closeSync(fd);
        if (fs.statSync(dst).size !== data.length) throw new Error('size mismatch');
        ok.push(dst);
    } catch (e) { bad.push(mp + ' (' + (e.code || e.message) + ')'); }
});
done((ok.length ? 'copied ' + data.length + ' bytes to ' + ok.join(', ') : 'copy failed') +
    (bad.length ? '; failed: ' + bad.join(', ') : ''));
