// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Offline test of src/control.js against the real ker-drive-logger (0.5.0+), on a POSIX box:
 * a fake log folder, a fake mounts file with one "USB stick" folder, no SOME/IP.
 *
 *   node tools/test_control.js
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { LogUsbControl } = require('../src/control.js');

const LOGGER = path.join(__dirname, '..', '..', '..', 'native', 'drive-logger', 'logger.js');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'kdlu-'));
['logs', 'caps', 'usb'].forEach((d) => fs.mkdirSync(path.join(T, d)));
fs.writeFileSync(path.join(T, 'caps', 'cap-1.raw.gz'), 'x');
const mounts = path.join(T, 'mounts');
fs.writeFileSync(mounts, '');   // no stick at first
const ctlPath = path.join(T, 'ctl', 'ctl.sock');

/* offline: texts before any connection */
(function offline() {
    const c = new LogUsbControl({ ctlPath: path.join(T, 'none.sock') });
    assert.strictEqual(c.loggerText(), 'Connecting to the logger…');
    assert.strictEqual(c.canCopy(), false);
    c.ctl.link = 'absent';
    assert.ok(/Logger not running/.test(c.loggerText()));
})();

const env = Object.assign({}, process.env, { DRIVE_LOG_DIR: path.join(T, 'logs'), DRIVE_LOG_MOUNTS: mounts,
    DRIVE_LOG_CTL: ctlPath, DRIVE_LOG_GRABBER: '/bin/false', DRIVE_LOG_CENTER: path.join(T, 'center'), DRIVE_LOG_SOMEIP: '/nonexistent' });
const child = spawn(process.execPath, [LOGGER], { env: env, stdio: 'ignore' });
const c = new LogUsbControl({ ctlPath: ctlPath, retryMs: 200 });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = (fn, ms, what) => new Promise((res, rej) => {
    const t0 = Date.now();
    const tick = () => { if (fn()) res(); else if (Date.now() - t0 > ms) rej(new Error('timeout: ' + what)); else setTimeout(tick, 50); };
    tick();
});
const show = (tag) => console.log(`[${tag}]\n  ${c.loggerText()}\n  ${c.picsText()}\n  ${c.signalsText()}\n  ${c.usbText()}\n  ${c.lastText()}\n  button: ${c.buttonText()} (${c.canCopy() ? 'enabled' : 'disabled'})`);

(async () => {
    c.open();
    await until(() => c.connected(), 5000, 'connect');
    show('no stick');
    assert.ok(/not found/.test(c.usbText()));
    assert.strictEqual(c.canCopy(), false, 'no stick -> button disabled');

    fs.writeFileSync(mounts, `/dev/sdz1 ${path.join(T, 'usb')} vfat rw,relatime 0 0\n`);
    await until(() => c.hasUsb(), 5000, 'stick seen');
    show('stick plugged in');
    assert.strictEqual(c.canCopy(), true);
    assert.strictEqual(c.lastText(), 'Not copied yet');

    c.copy();
    assert.strictEqual(c.buttonText(), 'Copying…');
    assert.strictEqual(c.canCopy(), false, 'no double press');
    await until(() => !c.busy() && c.status.last, 8000, 'copy done');
    show('after copy');
    assert.ok(/^Copied just now: OK, logs 1\/1, cluster 1\/1, screen \d+\/\d+$/.test(c.lastText()), c.lastText());
    assert.ok(fs.existsSync(path.join(T, 'usb', 'ker-drive-log', 'caps', 'cap-1.raw.gz')));
    assert.strictEqual(fs.readdirSync(path.join(T, 'usb', 'ker-drive-log', 'logs')).length, 1);
    console.log('test_control: all passed');
})().catch((e) => { console.error(e); process.exitCode = 1; }).then(() => { c.close(); child.kill('SIGTERM'); });
