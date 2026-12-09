// SPDX-License-Identifier: GPL-3.0-or-later
// LineSocket: Copyright (C) 2026 Isaak (from carplay_map_toggle/src/control.js, unchanged)
/**
 * control - the "Drive log -> USB" app's client of ker-drive-logger's control socket (0.6.0+).
 *
 *   app    -> logger  {"cmd":"status"} | {"cmd":"copy"}
 *   logger -> app     {"ev":"status", version, upSec, busy,
 *                      logs:{n,bytes}, caps:{n,bytes}, center:{n,bytes}, turn, lca,
 *                      usb:[{mp, ro, freeMB}], last:{agoSec, why, ok, text}|null}
 *                     (on connect, after each command and every 2 s)
 *
 * LogUsbControl turns the status into the page's five lines and the button state.
 */
'use strict';

const EventEmitter = require('events');
const net = require('net');

const CTL_PATH = '/dev/shm/ker-drive-logger/ctl.sock';
const RETRY_MS = 1000;

/* One newline-delimited-JSON stream socket, reconnecting while open.
 * link: 'down' | 'up' | 'absent' (ENOENT) | 'refused' (ECONNREFUSED) | 'failed'.
 * Emits 'connect' and 'close'; each parsed object goes to onMessage(msg). */
class LineSocket extends EventEmitter {
    constructor(options) {
        super();
        const o = options || {};
        this.path = o.path;
        this.retryMs = o.retryMs || RETRY_MS;
        this._log = o.log || { info() {}, warn() {} };
        this._onMessage = o.onMessage || function () {};
        this.link = 'down';
        this.linkCode = null;
        this._open = false;
        this._socket = null;
        this._buf = '';
        this._retryTimer = null;
    }

    open() {
        if (!this._open) {
            this._open = true;
            this._connect();
        }
    }

    close() {
        this._open = false;
        clearTimeout(this._retryTimer);
        this._retryTimer = null;
        if (this._socket) {
            /* forgotten here, so its late events cannot touch a new connection */
            this._socket.end();
            this._socket = null;
        }
        this.link = 'down';
    }

    connected() {
        return this.link === 'up';
    }

    send(obj) {
        if (this._socket && this.link === 'up') {
            this._socket.write(JSON.stringify(obj) + '\n');
        }
    }

    _connect() {
        if (!this._open || this._socket) {
            return;
        }
        const socket = net.connect(this.path);
        this._socket = socket;
        this._buf = '';
        socket.setEncoding('utf8');
        socket.on('connect', () => {
            if (this._socket === socket) {
                this._log.info(`connected to ${this.path}`);
                this.link = 'up';
                this.linkCode = null;
                this.emit('connect');
            }
        });
        socket.on('data', (chunk) => {
            if (this._socket === socket) {
                this._onData(chunk);
            }
        });
        socket.on('error', (err) => {
            if (this._socket !== socket) {
                return;
            }
            const code = (err && err.code) || 'ERROR';
            this.link = code === 'ENOENT' ? 'absent' : code === 'ECONNREFUSED' ? 'refused' : 'failed';
            this.linkCode = code;
            this._log.warn(`${this.path}: ${code}`);
        });
        socket.on('close', () => {
            if (this._socket !== socket) {
                return;
            }
            this._socket = null;
            if (this.link === 'up') {
                this._log.info(`${this.path}: connection closed`);
                this.link = 'refused';
            }
            this.emit('close');
            this._retryTimer = setTimeout(() => {
                this._retryTimer = null;
                this._connect();
            }, this.retryMs);
        });
    }

    _onData(chunk) {
        this._buf += chunk;
        let nl;
        while ((nl = this._buf.indexOf('\n')) >= 0) {
            const line = this._buf.slice(0, nl).trim();
            this._buf = this._buf.slice(nl + 1);
            if (!line) {
                continue;
            }
            let msg = null;
            try {
                msg = JSON.parse(line);
            } catch (e) {
                this._log.warn(`bad line from ${this.path}: ${line.slice(0, 80)}`);
            }
            if (msg) {
                this._onMessage(msg, line);
            }
        }
    }
}

function mb(bytes) {
    const m = (bytes || 0) / (1024 * 1024);
    return m >= 10 ? `${Math.round(m)} MB` : `${m.toFixed(1)} MB`;
}

function ago(sec) {
    if (sec < 60) {
        return 'just now';
    }
    const min = Math.round(sec / 60);
    return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ${min % 60} min ago`;
}

function plural(n, one) {
    return `${n} ${one}${n === 1 ? '' : 's'}`;
}

class LogUsbControl extends EventEmitter {
    /* options: ctlPath, retryMs, log ({info, warn}). Emits 'change'. */
    constructor(options) {
        super();
        const o = options || {};
        this._log = o.log || { info() {}, warn() {} };
        this.status = null;
        this.pressed = false;   /* copy sent, logger has not said busy yet */
        this.ctl = new LineSocket({
            path: o.ctlPath || CTL_PATH,
            retryMs: o.retryMs,
            log: this._log,
            onMessage: (msg) => this._onMessage(msg)
        });
        this.ctl.on('connect', () => { this.status = null; this.emit('change'); });
        this.ctl.on('close', () => { this.status = null; this.pressed = false; this.emit('change'); });
    }

    open() { this.ctl.open(); }

    close() {
        this.ctl.close();
        this.status = null;
        this.pressed = false;
        this.emit('change');
    }

    connected() { return this.ctl.connected() && !!this.status; }

    hasUsb() { return !!(this.status && this.status.usb && this.status.usb.length); }

    busy() { return this.pressed || !!(this.status && this.status.busy); }

    canCopy() { return this.connected() && this.hasUsb() && !this.busy(); }

    copy() {
        if (!this.canCopy()) {
            return;
        }
        this.pressed = true;
        this.ctl.send({ cmd: 'copy' });
        this.emit('change');
        /* never stays stuck on "Copying…" if the logger does not answer */
        setTimeout(() => {
            if (this.pressed) {
                this.pressed = false;
                this.emit('change');
            }
        }, 10000);
    }

    /* ---- the page's lines ---- */
    loggerText() {
        if (this.ctl.link === 'down' || (this.ctl.connected() && !this.status)) {
            return 'Connecting to the logger…';
        }
        if (!this.ctl.connected()) {
            return 'Logger not running (install Drive signal logger 0.6.0)';
        }
        const s = this.status;
        const min = Math.floor((s.upSec || 0) / 60);
        const logs = s.logs || {};
        return `Recording ${min} min · ${plural(logs.n || 0, 'log')} (${mb(logs.bytes)})`;
    }

    picsText() {
        if (!this.connected()) {
            return ' ';
        }
        const caps = this.status.caps || {};
        const center = this.status.center || {};
        return `Pictures: cluster ${caps.n || 0} · screen ${center.n || 0} (${mb(center.bytes)})`;
    }

    signalsText() {
        if (!this.connected()) {
            return ' ';
        }
        return `Signals: turn ${this.status.turn || 0} · lane change warning ${this.status.lca || 0}`;
    }

    usbText() {
        if (!this.connected()) {
            return ' ';
        }
        if (!this.hasUsb()) {
            return 'USB: not found - plug in a FAT32 stick';
        }
        const u = this.status.usb[0];
        const free = u.freeMB >= 1024 ? `${(u.freeMB / 1024).toFixed(1)} GB` : `${u.freeMB} MB`;
        return u.freeMB >= 0 ? `USB: found · ${free} free` : 'USB: found';
    }

    lastText() {
        if (!this.connected()) {
            return ' ';
        }
        if (this.busy()) {
            return 'Copying… do not unplug the stick';
        }
        const l = this.status.last;
        if (!l) {
            return 'Not copied yet';
        }
        const when = ago(l.agoSec || 0);
        if (l.ok) {
            return `Copied ${when}: OK, ${l.text.replace(' on USB', '').replace('caps', 'cluster').replace('screens', 'screen')}`;
        }
        return `Copy ${when} FAILED: ${l.text}`;
    }

    buttonText() {
        return this.busy() ? 'Copying…' : 'Copy to USB now';
    }

    _onMessage(msg) {
        if (msg && msg.ev === 'status') {
            this.status = msg;
            if (msg.busy) {
                this.pressed = false;   /* the logger has taken over */
            }
            this.emit('change');
        }
    }
}

module.exports = { LogUsbControl, LineSocket, CTL_PATH };
