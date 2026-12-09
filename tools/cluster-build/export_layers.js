// Renders the cluster design (design/cluster) into the pieces the car app draws:
// one static base sheet, a static "patch" (what lies above each moving part), masks for the moving parts,
// needle sprites, text positions and glyph bitmaps. Writes PNGs + layout.json to OUT (default ./out).
// Run from the repo root:  NODE_PATH=$(npm root -g) node tools/cluster-build/export_layers.js
'use strict';
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../..');
const DESIGN = path.join(ROOT, 'design/cluster');
const OUT = path.resolve(process.argv[2] || path.join(__dirname, 'out'));
fs.mkdirSync(OUT, { recursive: true });

// moving parts and things the app draws itself (never in the static sheets)
const DYN = ['plate_fill', 'band_fill', 'needle_plate', 'needle_band', 'speed_value', 'gear', 'mode_name', 'oil_fill', 'fuel_fill',
    'map_window_fill', '80_acc', 'avg_fill', 'avg_ref', 'avg_ref_text', 'avg_value', 'avg_battery_fill'];
const DYN_SEL = ['.lbgP', '.lbgB', '[id^="lbg_"]', 'g[mask="url(#mHatchHi)"]'];

async function page(browser, values) {
    const p = await browser.newPage({ viewport: { width: 1920, height: 720 }, deviceScaleFactor: 1 });
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto('file://' + path.join(DESIGN, 'preview.html'));
    await p.waitForTimeout(800);
    await p.evaluate((v) => {
        const $ = (id) => document.getElementById(id);
        $('i_demo').checked = false;
        Object.keys(v).forEach((k) => { const e = $('i_' + k); e.max = 100000; e.min = -100000; e.value = v[k]; });
        const st = document.createElement('style');
        st.textContent = 'body{margin:0;background:transparent!important}.wrap{padding:0!important;max-width:none!important}' +
            '.stage{position:fixed;left:0;top:0;width:1920px;height:720px;border-radius:0!important;box-shadow:none!important}' +
            'svg#cl{width:1920px!important;height:720px!important}.ctl,.note{display:none!important}';
        document.head.appendChild(st);
    }, values);
    await p.addScriptTag({ path: path.join(DESIGN, 'fx.js') });
    await p.evaluate(() => FX());
    await p.waitForTimeout(1800);
    // label zoom off (scale 1 everywhere), then frozen
    await p.evaluate(() => { if (window.lsAt) { window.lsAt(-99999); window.lsAt = () => {}; } });
    await p.waitForTimeout(200);
    if (errs.length) throw new Error(errs.join('\n'));
    return p;
}

// In the page: turn <use> of drawn elements into copies (so the original can be hidden alone), list the drawn
// leaves in paint order, mark the moving ones.
const PREP = `(${function (DYN, DYN_SEL) {
    const svg = document.getElementById('cl');
    const NOT_DRAWN = 'defs,clipPath,mask,pattern,filter,linearGradient,radialGradient,symbol,marker';
    const inDefs = (e) => !!(e.parentElement && e.parentElement.closest(NOT_DRAWN));
    const dynRoots = DYN.map((id) => document.getElementById(id)).filter(Boolean)
        .concat(...DYN_SEL.map((s) => Array.from(svg.querySelectorAll(s))));
    const isDyn = (e) => dynRoots.some((r) => r === e || r.contains(e)) || !!e.closest('[data-dyn]');
    Array.from(svg.querySelectorAll('use')).forEach((u) => {
        if (inDefs(u)) return;
        const href = u.getAttribute('href') || u.getAttribute('xlink:href');
        const ref = href && document.getElementById(href.slice(1));
        if (!ref) return;
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        Array.from(u.attributes).forEach((a) => { if (!/^(href|xlink:href|x|y|width|height|id)$/.test(a.name)) g.setAttribute(a.name, a.value); });
        const x = +u.getAttribute('x') || 0, y = +u.getAttribute('y') || 0;
        g.setAttribute('transform', ((u.getAttribute('transform') || '') + ' translate(' + x + ' ' + y + ')').trim());
        const c = ref.cloneNode(true);
        c.removeAttribute('id'); c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
        if (isDyn(ref)) g.setAttribute('data-dyn', '1');
        g.appendChild(c);
        u.replaceWith(g);
    });
    const LEAF = /^(path|polygon|polyline|rect|circle|ellipse|line|text|image)$/;
    const all = Array.from(svg.querySelectorAll('*')).filter((e) => !inDefs(e) && !e.closest(NOT_DRAWN.replace(/,/g, ',') ) );
    const leaves = all.filter((e) => LEAF.test(e.tagName) && !(e.parentElement && e.parentElement.closest('text')));
    window.__K = { all: all, leaves: leaves, isDyn: isDyn };
    window.__hide = (e) => { e.style.fillOpacity = '0'; e.style.strokeOpacity = '0'; if (e.tagName === 'image') e.style.opacity = '0'; };
    window.__lastIdx = (id) => { const el = document.getElementById(id); const d = [el].concat(Array.from(el.querySelectorAll('*'))); return Math.max.apply(null, d.map((x) => all.indexOf(x))); };
    // show only leaves passing keep(leaf, index)
    window.__only = (keep) => leaves.forEach((l) => { if (!keep(l, all.indexOf(l))) window.__hide(l); });
}})(${JSON.stringify(DYN)}, ${JSON.stringify(DYN_SEL)})`;

async function shot(p, name, black) {
    await p.evaluate((b) => { document.querySelector('.stage').style.background = b ? '#000' : 'transparent'; }, !!black);
    await p.waitForTimeout(250);
    await p.screenshot({ path: path.join(OUT, name + '.png'), clip: { x: 0, y: 0, width: 1920, height: 720 }, omitBackground: !black });
    process.stdout.write(name + ' ');
}

const ZERO = { spd: 0, rpm: 0, oil: 50, fuel: 0, eco: 0, avg: 3 };
const FULL = { spd: 400, rpm: 9000, oil: 150, fuel: 100, eco: 0, avg: 3 };

async function main() {
    const browser = await chromium.launch();
    const layout = {};
    const job = async (values, name, fn, black) => {
        const p = await page(browser, values);
        await p.evaluate(PREP);
        if (fn) await p.evaluate(fn);
        await shot(p, name, black);
        await p.close();
    };
    // 1. static base: everything but the moving parts, black background
    await job(ZERO, 'base', `__only((l)=>!__K.isDyn(l))`, true);
    // 2. patches: static things painted above each moving part
    for (const [name, id] of [['patch_band', 'band_fill'], ['patch_plate', 'plate_fill'], ['patch_oil', 'oil_fill'], ['patch_fuel', 'fuel_fill']])
        await job(ZERO, name, `(()=>{const i=__lastIdx('${id}'); __only((l,k)=>k>i&&!__K.isDyn(l));})()`);
    // band needle visibility: what is painted above the band needle (the plate)
    await job(ZERO, 'above_needle_band', `(()=>{const i=__lastIdx('needle_band'); __only((l,k)=>k>i&&!__K.isDyn(l));})()`);
    // 3. masks (white, full scale)
    const whiteOnly = (sel) => `(()=>{const r=${sel}; __only((l)=>r.some(x=>x===l||x.contains(l)));
        r.forEach(x=>[x].concat(Array.from(x.querySelectorAll('*'))).forEach(e=>{ if(e.getAttribute('fill')&&e.getAttribute('fill')!=='none'){e.setAttribute('fill','#fff');} e.style.fillOpacity=''; e.setAttribute('fill-opacity','1'); e.removeAttribute('filter'); e.removeAttribute('opacity'); }));})()`;
    await job(FULL, 'm_plate_fill', whiteOnly(`[document.getElementById('plate_fill')]`));
    await job(FULL, 'm_band_fill', whiteOnly(`[document.getElementById('band_fill')]`));
    await job(FULL, 'm_oil_fill', whiteOnly(`[document.getElementById('oil_fill')]`));
    await job(FULL, 'm_fuel_fill', whiteOnly(`[document.getElementById('fuel_fill')]`));
    await job(ZERO, 'm_plate_ticks', whiteOnly(`[document.getElementById('plate_ticks')]`));
    // label glows and the hatch highlight, without their needle window (the shader applies it)
    const unmasked = (sel) => `(()=>{const r=Array.from(document.querySelectorAll('${sel}')).filter(g=>getComputedStyle(g).opacity!=='0');
        r.forEach(g=>{g.removeAttribute('mask'); g.style.mixBlendMode='normal';}); __only((l)=>r.some(x=>x.contains(l)));})()`;
    await job(ZERO, 'm_glow_plate', unmasked('.lbgP'));
    await job(ZERO, 'm_glow_band', unmasked('.lbgB'));
    await job(ZERO, 'm_hatch_hi', unmasked('g[mask="url(#mHatchHi)"]'));
    // 4. needles at rest (value 0), own colours
    const needle = (id) => `(()=>{const r=document.getElementById('${id}'); r.style.mixBlendMode='normal'; __only((l)=>r.contains(l));})()`;
    await job(ZERO, 'needle_plate', needle('needle_plate'));
    await job(ZERO, 'needle_band', needle('needle_band'));
    // 5. text places and the glyphs of the readout fonts
    {
        const p = await page(browser, ZERO);
        Object.assign(layout, await p.evaluate(() => {
            const t = (id) => { const e = document.getElementById(id).querySelector('text'); const m = /translate\(([-\d.]+) ([-\d.]+)\)|matrix\(1 0 0 1 ([-\d.]+) ([-\d.]+)\)/.exec(e.getAttribute('transform'));
                const cs = getComputedStyle(e);
                return { x: +(m[1] || m[3]), baseline: +(m[2] || m[4]), anchor: e.getAttribute('text-anchor') || 'start', size: +e.getAttribute('font-size'),
                    weight: cs.fontWeight, fill: e.getAttribute('fill'), sample: e.textContent }; };
            return { text: { speed: t('speed_value'), gear: t('gear'), mode: t('mode_name') } };
        }));
        const fonts = {};
        for (const [k, chars] of [['speed', '0123456789-'], ['gear', 'PRNDMS0123456789-'], ['mode', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ+ ']]) {
            const tx = layout.text[k];
            fonts[k] = await p.evaluate(({ size, weight, chars }) => {
                const c = document.createElement('canvas'), W = Math.ceil(size * 2), H = Math.ceil(size * 2);
                c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true });
                const font = weight + ' ' + size + 'px SE'; g.font = font;
                const fm = g.measureText('0'); const asc = Math.ceil(fm.fontBoundingBoxAscent), desc = Math.ceil(fm.fontBoundingBoxDescent);
                const glyphs = [];
                for (const ch of chars) {
                    g.clearRect(0, 0, W, H); g.font = font; g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
                    const pen = Math.round(size * 0.4), base = asc + 4; g.fillText(ch, pen, base);
                    const d = g.getImageData(0, 0, W, H).data; let x0 = W, y0 = H, x1 = -1, y1 = -1;
                    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
                    const adv = Math.round(g.measureText(ch).width);
                    if (x1 < 0) { glyphs.push({ code: ch.codePointAt(0), w: 0, h: 0, left: 0, top: 0, advance: adv, px: '' }); continue; }
                    const w = x1 - x0 + 1, h = y1 - y0 + 1, px = [];
                    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) px.push(d[(y * W + x) * 4 + 3]);
                    glyphs.push({ code: ch.codePointAt(0), w, h, left: x0 - pen, top: y0 - (base - asc), advance: adv, px: btoa(String.fromCharCode.apply(null, px)) });
                }
                const kern = [];
                for (const a of chars) for (const b of chars) { const k = Math.round(g.measureText(a + b).width - g.measureText(a).width - g.measureText(b).width); if (k) kern.push([a.codePointAt(0), b.codePointAt(0), k]); }
                return { size, line: asc + desc, ascent: asc, glyphs, kerning: kern };
            }, { size: tx.size, weight: tx.weight, chars });
        }
        layout.fonts = fonts;
        await p.close();
    }
    fs.writeFileSync(path.join(OUT, 'export.json'), JSON.stringify(layout, null, 1));
    console.log('\nwrote', OUT);
    await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
