// SPDX-License-Identifier: MPL-2.0
// ker-cluster: the cluster's layers on cluster-render's panel target (1920x720), shared by the car service
// (cluster.js, Node 8) and the PC preview (tools/cluster-build, a WebGL stand-in for cluster-render).
//
// Layers, bottom to top (the AA map mirror of carplay-map is a video layer, class content z 0):
//   ambient  window placeholder   the map window's dark glass, seen when no map is drawn
//   content  10 base              the whole static design, one etc2rgba sheet; the map window is a hole
//   content  20 band              RPM fill, label glow, needle, and the static art above them (patch)
//   content  30 plate             speed fill, hatch highlight, ticks turning black, label glow, needle, patch
//   content  40 sub               engine temperature and fuel bars, patch
//   content  50 text              speed, gear, drive mode
// Every moving part is one uniform (the needle's y) the renderer animates: one message per change.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.KerGauges = factory();
}(this, function () {
    'use strict';

    const SPD = [0, 20, 40, 60, 100, 140, 200, 260];   // the plate's speed scale (labels 0..260, 8 steps)
    function spdIdx(v) {
        if (!(v > 0)) return 0;
        if (v >= 260) return Math.min(8, 7 + (v - 260) / 60);
        for (let i = 0; i < 7; i++) if (v <= SPD[i + 1]) return i + (v - SPD[i]) / (SPD[i + 1] - SPD[i]);
        return 0;
    }
    const hex = (h) => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
    const f = (x) => { const s = (+x).toFixed(5); return s.indexOf('.') < 0 ? s + '.0' : s; };
    const v3 = (c) => 'vec3(' + c.map(f).join(',') + ')';

    const HEAD = '#version 100\n#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\nvarying vec2 v_uv;\n';

    // piecewise gradient: stops [[t, '#rrggbb', a], ...] -> vec4 grad(float t)
    function gradFn(stops) {
        const c = stops.map((s) => 'vec4(' + hex(s[1]).concat([s[2]]).map(f).join(',') + ')');
        let body = '';
        for (let i = 1; i < stops.length; i++) {
            const a = stops[i - 1][0], b = stops[i][0];
            body += (i < stops.length - 1 ? 'if (t <= ' + f(b) + ') ' : '') + 'return mix(' + c[i - 1] + ',' + c[i] + ',clamp((t-' + f(a) + ')/' + f(b - a) + ',0.0,1.0));\n';
        }
        return 'vec4 grad(float t){\n' + body + '}\n';
    }

    const FS_SHEET = HEAD + 'uniform sampler2D u_tex;\nvoid main(){ gl_FragColor = texture2D(u_tex, v_uv); }\n';

    // the map window seen with no map: dark glass inside the window's cut-corner shape
    function fsWindow(W, K) {
        return HEAD + 'uniform vec2 u_size;\nvoid main(){\n vec2 p = v_uv*u_size;\n' +
            ' float c = ' + f(W.c) + ', k = ' + f(K) + ';\n' +
            ' float a = clamp(p.x + k*p.y - c + 0.5, 0.0, 1.0) * clamp((u_size.x-p.x) + k*(u_size.y-p.y) - c + 0.5, 0.0, 1.0);\n' +
            ' gl_FragColor = vec4(0.027, 0.039, 0.071, a);\n}\n';
    }

    // fill under the needle, patch over it; glow near the needle; needle. Premultiplied output.
    function fsGauge(g, kind) {
        let s = HEAD + 'uniform sampler2D u_patch;\nuniform sampler2D u_mask;\nuniform sampler2D u_needle;\n' +
            'uniform vec2 u_size;\nuniform vec4 u_cell;\nuniform vec4 u_nrest;\nuniform float u_ny;\n' + gradFn(g.grad) +
            'void main(){\n vec2 p = v_uv*u_size;\n vec4 m = texture2D(u_mask, v_uv);\n' +
            ' float y0 = ' + f(g.y0 - g.rect[1]) + ', cap = ' + f(g.cap - g.rect[1]) + ', k = ' + f(g.K) + ';\n' +
            ' float below = clamp(p.y - u_ny + 0.5, 0.0, 1.0);\n float d = abs(p.y - u_ny);\n' +
            ' vec4 gc = grad(clamp((y0 - p.y) / max(y0 - min(u_ny, cap), 1.0), 0.0, 1.0));\n' +
            ' vec3 col = vec3(0.0); float a = 0.0;\n';
        if (kind === 'plate') s += ' float ah = m.b * clamp(1.0 - d/' + f(g.hatchR) + ', 0.0, 1.0);\n col = ' + v3(g.hatch) + '*ah; a = ah;\n';
        s += ' float af = gc.a * m.r * below;\n col = gc.rgb*af + col*(1.0-af); a = af + a*(1.0-af);\n' +
            ' vec4 pc = texture2D(u_patch, v_uv);\n col = pc.rgb*pc.a + col*(1.0-pc.a); a = pc.a + a*(1.0-pc.a);\n';
        if (kind === 'plate') s += ' float tb = m.a * below;\n col *= 1.0-tb; a = tb + a*(1.0-tb);\n';
        const vis = kind === 'band' ? 'm.b' : '1.0';
        s += ' col += ' + v3(hex(g.glow)) + ' * m.g * clamp(1.0 - d/' + f(g.glowR) + ', 0.0, 1.0) * ' + vis + ';\n' +
            ' float dy = u_ny - y0;\n vec2 q = (p - vec2(-k*dy, dy) - u_nrest.xy) / u_nrest.zw;\n' +
            ' if (q.x > 0.0 && q.y > 0.0 && q.x < 1.0 && q.y < 1.0) {\n' +
            '  vec4 n = texture2D(u_needle, u_cell.xy + q*u_cell.zw); n.a *= ' + vis + ';\n' +
            '  col = n.rgb*n.a + col*(1.0-n.a); a = n.a + a*(1.0-n.a);\n }\n' +
            ' gl_FragColor = vec4(col, a);\n}\n';
        return s;
    }

    // temperature (left bar) and fuel (right bar, m.g = 1): light grey -> white up to the fill's end; patch over
    function fsSub(g) {
        return HEAD + 'uniform sampler2D u_patch;\nuniform sampler2D u_mask;\nuniform vec2 u_size;\nuniform float u_ty;\nuniform float u_fy;\n' + gradFn(g.grad) +
            'void main(){\n vec2 p = v_uv*u_size;\n vec4 m = texture2D(u_mask, v_uv);\n' +
            ' float y0 = ' + f(g.y0 - g.rect[1]) + ', y1 = ' + f(g.y1 - g.rect[1]) + ';\n' +
            ' float ny = mix(u_ty, u_fy, step(0.5, m.g));\n float below = clamp(p.y - ny + 0.5, 0.0, 1.0);\n' +
            ' vec4 gc = grad(clamp((y0 - p.y) / max(y0 - max(ny, y1), 1.0), 0.0, 1.0));\n' +
            ' float af = gc.a * m.r * below;\n vec3 col = gc.rgb*af; float a = af;\n' +
            ' vec4 pc = texture2D(u_patch, v_uv);\n col = pc.rgb*pc.a + col*(1.0-pc.a); a = pc.a + a*(1.0-pc.a);\n' +
            ' gl_FragColor = vec4(col, a);\n}\n';
    }

    /* One gauge value -> the uniform the renderer animates. Sends at most every MIN_MS; each send moves from where the
     * needle is now to the new value over about the time since the last one, so the needle is smooth and never lags. */
    const MIN_MS = 66, MAX_MS = 260;
    class Mover {
        constructor(cr, ref, name, start) {
            this.cr = cr; this.ref = ref; this.name = name;
            this.from = start; this.to = start; this.t0 = 0; this.dur = 1; this.anim = 0; this.last = 0; this.timer = null; this.want = start;
            cr.uniform(ref, name, [start]);
        }
        at(now) { const k = Math.min(1, Math.max(0, (now - this.t0) / this.dur)); return this.from + (this.to - this.from) * k; }
        set(v, now) {
            this.want = v;
            if (this.timer) return;
            const wait = this.last + MIN_MS - now;
            if (wait > 0) { this.timer = setTimeout(() => { this.timer = null; this.set(this.want, Date.now()); }, wait); return; }
            if (Math.abs(v - this.to) < 0.05 && now - this.t0 >= this.dur) return;
            const from = this.at(now), dur = Math.max(MIN_MS, Math.min(MAX_MS, now - this.last));
            this.from = from; this.to = v; this.t0 = now; this.dur = dur; this.last = now;
            this.anim = this.cr.animate(this.ref, { property: 'uniform', name: this.name, anim: this.anim,
                keys: '0:' + from.toFixed(2) + ' ' + dur + ':' + v.toFixed(2) });
        }
    }

    /* cr: a ClusterRender (or the preview's stand-in). L: layout.json. load(name) -> { format, w, h, data } for each of
     * L.assets. text: { Font, Text } (cluster_render_text.js). Returns the setters. */
    function build(cr, L, load, text, log) {
        log = log || function () {};
        const T = 'panel', K = L.K;
        const assets = {};
        Object.keys(L.assets).forEach((n) => {
            const a = load(n);
            const ref = cr.asset({ target: T, format: a.format, w: a.w, h: a.h, sampling: 'bilinear' });
            if (!ref) { log('asset refused here: ' + n); return; }
            cr.pixels(ref, null, a.data);
            assets[n] = ref;
        });
        const refs = [];   // every layer, for show()
        let visible = true;
        const effect = (o, binds) => {
            const ref = cr.effect(Object.assign({ target: T, klass: 'content', contend: true, visible: visible }, o));
            if (!ref) { log('layer refused here: ' + JSON.stringify({ x: o.x, y: o.y, z: o.z })); return 0; }
            refs.push(ref);
            Object.keys(binds || {}).forEach((s) => cr.bind(ref, s, assets[binds[s]]));
            return ref;
        };
        const W = L.window;
        const win = effect({ klass: 'ambient', z: 0, x: W.x, y: W.y, w: W.w, h: W.h, fs: fsWindow(W, K) });
        cr.uniform(win, 'u_size', [W.w, W.h]);
        effect({ z: 10, x: 0, y: 0, w: 1920, h: 720, fs: FS_SHEET }, { u_tex: 'base' });

        const gauge = (key, z, binds) => {
            const g = Object.assign({ K: K }, L.layers[key]), r = g.rect;
            const ref = effect({ z: z, x: r[0], y: r[1], w: r[2], h: r[3], fs: fsGauge(g, key), blend: 'premultiplied' }, binds);
            cr.uniform(ref, 'u_size', [r[2], r[3]]);
            cr.uniform(ref, 'u_cell', g.needleCell);
            const n = g.needleRest;
            cr.uniform(ref, 'u_nrest', [n[0] - r[0], n[1] - r[1], n[2], n[3]]);
            const y0 = g.y0 - r[1];
            const mv = new Mover(cr, ref, 'u_ny', y0);
            return { ref: ref, set: (idx, now) => mv.set(y0 - Math.max(0, Math.min(8, idx)) * g.step, now || Date.now()) };
        };
        const band = gauge('band', 20, { u_patch: 'band_patch', u_mask: 'band_mask', u_needle: 'needles' });
        const plate = gauge('plate', 30, { u_patch: 'plate_patch', u_mask: 'plate_mask', u_needle: 'needles' });

        const S = L.layers.sub, sr = S.rect;
        const sub = effect({ z: 40, x: sr[0], y: sr[1], w: sr[2], h: sr[3], fs: fsSub(S), blend: 'premultiplied' }, { u_patch: 'sub_patch', u_mask: 'sub_mask' });
        cr.uniform(sub, 'u_size', [sr[2], sr[3]]);
        const sy0 = S.y0 - sr[1], span = S.y0 - S.y1;
        const temp = new Mover(cr, sub, 'u_ty', sy0), fuel = new Mover(cr, sub, 'u_fy', sy0);

        // readouts
        const texts = {};
        if (text) {
            Object.keys(L.text).forEach((k) => {
                const t = L.text[k], fd = L.fonts[t.font];
                const glyphs = fd.glyphs.map((g) => ({ code: g.code, w: g.w, h: g.h, left: g.left, top: g.top, advance: g.advance, pixels: text.bytes(g.px) }));
                const kern = new Map(); fd.kerning.forEach((p) => kern.set(p[0] + ',' + p[1], p[2]));
                const font = text.Font.fromGlyphs(fd.line, glyphs, kern);
                const fref = font.asset(cr, T);
                const c = hex(t.color);
                texts[k] = new text.Text(cr, font, fref, { target: T, klass: 'content', z: 50, x: t.rect[0], y: t.rect[1], w: t.rect[2], h: t.rect[3],
                    align: t.align, color: [c[0], c[1], c[2], 1], maxGlyphs: 16 });
                if (texts[k].ref) refs.push(texts[k].ref);
            });
        }
        const shown = {};
        const say = (k, s) => { if (texts[k] && shown[k] !== s) { shown[k] = s; texts[k].set(s); } };
        say('speed', '0'); say('gear', ''); say('mode', 'COMFORT');
        let lastSpeedText = 0, speedTimer = null, speedWant = '0';
        const clamp01 = (x) => Math.max(0, Math.min(1, x));
        return {
            speed(kmh) {
                const v = Math.max(0, kmh || 0);
                plate.set(spdIdx(v));
                speedWant = String(Math.round(v));
                // the number changes at most 5 times a second (as the stock cluster)
                const now = Date.now();
                if (now - lastSpeedText >= 200) { lastSpeedText = now; say('speed', speedWant); }
                else if (!speedTimer) speedTimer = setTimeout(() => { speedTimer = null; lastSpeedText = Date.now(); say('speed', speedWant); }, 200 - (now - lastSpeedText));
            },
            rpm(r) { band.set(Math.max(0, r || 0) / 1000); },
            temp(c) { temp.set(sy0 - clamp01((((c === null || c === undefined) ? 50 : c) - 50) / 100) * span, Date.now()); },   // scale 50..150 °C
            fuel(frac) { fuel.set(sy0 - clamp01(frac || 0) * span, Date.now()); },
            gear(s) { say('gear', s || ''); },
            mode(s) { say('mode', s || 'COMFORT'); },
            // all of the cluster on or off; with none of our layers visible, cluster-render gives the panel back to the
            // stock cluster after its linger (3 s)
            show(on) { on = !!on; if (on === visible) return; visible = on; refs.forEach((r) => cr.set(r, { visible: on })); },
            spdIdx: spdIdx
        };
    }

    return { build: build, spdIdx: spdIdx, fsGauge: fsGauge, fsSub: fsSub };
}));
