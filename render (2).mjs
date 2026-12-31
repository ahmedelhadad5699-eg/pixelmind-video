#!/usr/bin/env node
/**
 * بيكسل مايند — راسم المشهد على شبكة البيكسل
 * بيبني صورة من ألوان مستخرجة من المكتبة (corpus) + تكوين هندسي للشخصية.
 * كل بيكسل ليه لون واحد، والشبكة ثابتة — زي تصميمه.
 *
 *   node render.mjs --scene "hero-forest" --out out/hero.png --w 3840 --h 2160
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const OUT = arg('out', 'out/hero-forest.png');
const W = Number(arg('w', '3840'));
const H = Number(arg('h', '2160'));
const CORPUS = path.resolve(arg('corpus', 'corpus'));
const SEED = Number(arg('seed', '7'));

let seed = SEED;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };

/* ---------- الألوان من المكتبة ---------- */
function loadPalette() {
  let idx = { items: [] };
  try { idx = JSON.parse(fs.readFileSync(path.join(CORPUS, 'index.json'), 'utf8')); } catch (e) {}
  const forest = idx.items.filter((i) => /forest|wood|tree|jungle/i.test(i.topic + ' ' + i.title) && i.analysis && i.analysis.grid);
  const any = idx.items.filter((i) => i.analysis && i.analysis.grid);
  const use = forest.length ? forest : any;
  const rows = Array.from({ length: 8 }, () => [0, 0, 0, 0]);
  use.forEach((it) => {
    const g = it.analysis.grid;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const i = (y * 8 + x) * 3;
        rows[y][0] += g[i]; rows[y][1] += g[i + 1]; rows[y][2] += g[i + 2]; rows[y][3]++;
      }
    }
  });
  const profile = rows.map((r) => [r[0] / (r[3] || 1), r[1] / (r[3] || 1), r[2] / (r[3] || 1)]);
  // أغمق لون في المكتبة = لون الجذوع
  let dark = [40, 30, 22], darkL = 1e9;
  use.forEach((it) => {
    const g = it.analysis.grid;
    for (let i = 0; i < g.length; i += 3) {
      const l = g[i] + g[i + 1] + g[i + 2];
      if (l < darkL) { darkL = l; dark = [g[i], g[i + 1], g[i + 2]]; }
    }
  });
  return { profile, dark, sources: use.length };
}

/* ---------- رسم ---------- */
const buf = new Float32Array(W * H * 3);
const set = (x, y, c, a = 1) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  buf[i] = buf[i] * (1 - a) + c[0] * a;
  buf[i + 1] = buf[i + 1] * (1 - a) + c[1] * a;
  buf[i + 2] = buf[i + 2] * (1 - a) + c[2] * a;
};
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const jitter = (c, n) => [Math.max(0, Math.min(255, c[0] + (rnd() - 0.5) * n)), Math.max(0, Math.min(255, c[1] + (rnd() - 0.5) * n)), Math.max(0, Math.min(255, c[2] + (rnd() - 0.5) * n))];

function background(pal) {
  const { profile, dark } = pal;
  const horizon = Math.round(H * 0.62);
  for (let y = 0; y < H; y++) {
    const t = y / H;
    const band = Math.min(7, Math.floor(t * 8));
    let base = profile[band];
    // نفتح اللون: الصور جاية غامقة، والمشهد محتاج عمق
    base = mix(base, [120, 140, 125], 0.45);
    if (y > horizon) base = mix(profile[7], [86, 74, 52], 0.5);
    const sky = mix([196, 212, 214], base, Math.min(1, t * 1.5));
    for (let x = 0; x < W; x++) {
      const n = (rnd() - 0.5) * 16;
      let c = [sky[0] + n, sky[1] + n, sky[2] + n];
      // أوراق الشجر: بقع ضوء
      const leaf = Math.sin(x * 0.021 + y * 0.013) + Math.sin(x * 0.007 - y * 0.019);
      if (t < horizon / H && leaf > 1.0) c = mix(c, mix(profile[1], [92, 122, 74], 0.6), 0.5);
      if (t < 0.18) c = mix(c, [214, 226, 226], 0.35);
      set(x, y, c);
    }
  }
  // جذوع بعيدة (مهزوزة بلون أفتح)
  for (let k = 0; k < 14; k++) {
    const cx = Math.round(rnd() * W);
    const w = Math.round(W * (0.004 + rnd() * 0.006));
    for (let y = Math.round(H * 0.1); y < horizon + H * 0.08; y++) {
      for (let x = cx - w; x <= cx + w; x++) set(x, y, jitter(mix([120, 126, 118], [70, 78, 72], rnd() * 0.4), 12), 0.55);
    }
  }
  // جذوع
  const trunks = 9;
  for (let k = 0; k < trunks; k++) {
    const cx = Math.round((k + 0.5) * (W / trunks) + (rnd() - 0.5) * W * 0.05);
    const wTop = Math.round(W * (0.012 + rnd() * 0.012));
    const wBot = Math.round(wTop * (1.4 + rnd() * 0.5));
    const top = Math.round(H * (0.02 + rnd() * 0.1));
    for (let y = top; y < H * 0.95; y++) {
      const t = (y - top) / (H - top);
      const w = Math.round(wTop + (wBot - wTop) * t);
      const shade = 0.75 + 0.35 * Math.max(0, Math.cos((t - 0.3) * 3));
      for (let x = cx - w; x <= cx + w; x++) {
        const edge = 1 - Math.abs(x - cx) / Math.max(1, w);
        set(x, y, jitter(mix(dark, [dark[0] * 1.4, dark[1] * 1.3, dark[2] * 1.2], shade), 10), 0.85 * (0.5 + edge * 0.5));
      }
    }
  }
  // أرض
  for (let y = horizon; y < H; y++) {
    const t = (y - horizon) / (H - horizon);
    for (let x = 0; x < W; x++) {
      const c = jitter(mix(profile[7], [70, 62, 48], 0.25 + t * 0.3), 18);
      set(x, y, c, 0.9);
    }
  }
}

function figure() {
  const cx = Math.round(W * 0.5);
  const feet = Math.round(H * 0.9);
  const height = Math.round(H * 0.55);
  const headR = Math.round(height * 0.075);
  const shoulderY = feet - Math.round(height * 0.78);
  const hipY = feet - Math.round(height * 0.45);
  const shoulderW = Math.round(height * 0.16);
  const suit = [28, 62, 150];
  const suitLight = [70, 120, 210];
  const red = [178, 32, 38];
  const skin = [206, 160, 128];

  // عباية (كيب) خلف الجسم
  for (let y = shoulderY - Math.round(height * 0.05); y < feet - Math.round(height * 0.12); y++) {
    const t = (y - shoulderY) / (feet - shoulderY);
    const w = Math.round(shoulderW * (0.9 + t * 1.1));
    for (let x = cx - w; x <= cx + w; x++) {
      const wave = Math.sin((x - cx) * 0.02 + t * 6) * 3;
      set(x, Math.round(y + wave), jitter(mix(red, [110, 18, 24], t * 0.5), 10), 0.95);
    }
  }
  // أرجل
  const legW = Math.round(height * 0.045);
  for (const side of [-1, 1]) {
    const lx = cx + side * Math.round(height * 0.055);
    for (let y = hipY; y < feet; y++) {
      const t = (y - hipY) / (feet - hipY);
      for (let x = lx - legW; x <= lx + legW; x++) set(x, y, jitter(mix(suit, [20, 30, 60], t), 8));
    }
    // بوت
    for (let y = feet - Math.round(height * 0.06); y < feet; y++) {
      for (let x = lx - legW - 2; x <= lx + legW + 2; x++) set(x, y, jitter(red, 8));
    }
  }
  // جسم
  for (let y = shoulderY; y < hipY + Math.round(height * 0.03); y++) {
    const t = (y - shoulderY) / (hipY - shoulderY);
    const w = Math.round(shoulderW * (1 - t * 0.35));
    for (let x = cx - w; x <= cx + w; x++) {
      const lit = 0.5 + 0.5 * Math.max(0, (cx - x) / w);
      set(x, y, jitter(mix(suit, suitLight, lit * 0.6), 8));
    }
  }
  // دراعات
  for (const side of [-1, 1]) {
    const ax = cx + side * Math.round(shoulderW * 1.28);
    for (let y = shoulderY + Math.round(height * 0.02); y < hipY + Math.round(height * 0.02); y++) {
      const t = (y - shoulderY) / (hipY - shoulderY);
      const w = Math.round(height * 0.03 * (1 - t * 0.2));
      for (let x = ax - w; x <= ax + w; x++) set(x, y, jitter(mix(suit, suitLight, 0.35), 8));
    }
  }
  // رقبة + راس
  for (let y = shoulderY - Math.round(headR * 0.9); y < shoulderY + 4; y++) {
    for (let x = cx - Math.round(headR * 0.4); x <= cx + Math.round(headR * 0.4); x++) set(x, y, jitter(skin, 6));
  }
  const headCy = shoulderY - Math.round(headR * 1.7);
  for (let y = headCy - headR; y <= headCy + headR; y++) {
    for (let x = cx - headR; x <= cx + headR; x++) {
      const d = Math.hypot(x - cx, y - headCy);
      if (d <= headR) {
        const lit = 1 - d / headR;
        set(x, y, jitter(mix(skin, [235, 195, 165], lit * 0.5), 6));
      }
    }
  }
  // وش: عينين وخط قناع
  const eyeY = headCy - Math.round(headR * 0.15);
  const eyeDx = Math.round(headR * 0.38);
  const eyeR = Math.max(2, Math.round(headR * 0.13));
  for (const s2 of [-1, 1]) {
    for (let y = eyeY - eyeR; y <= eyeY + eyeR; y++)
      for (let x = cx + s2 * eyeDx - eyeR; x <= cx + s2 * eyeDx + eyeR; x++)
        if (Math.hypot(x - cx - s2 * eyeDx, y - eyeY) <= eyeR) set(x, y, [38, 40, 52]);
  }
  for (let x = cx - headR; x <= cx + headR; x++) {
    const t = Math.abs(x - cx) / headR;
    const y = eyeY - Math.round(headR * 0.42) + Math.round(t * headR * 0.18);
    for (let k = 0; k < Math.max(2, Math.round(headR * 0.12)); k++) set(x, y + k, [176, 34, 40]);
  }
  // ظل تحت الشخصية
  const shY = Math.round(H * 0.9);
  const shW = Math.round(height * 0.3);
  for (let y = shY; y < shY + Math.round(H * 0.03); y++)
    for (let x = cx - shW; x <= cx + shW; x++) {
      const t = 1 - Math.abs(x - cx) / shW;
      set(x, y, [24, 22, 20], 0.35 * t);
    }
  // علامة على الصدر
  const emblemY = shoulderY + Math.round(height * 0.12);
  const emblemR = Math.round(height * 0.045);
  for (let y = emblemY - emblemR; y <= emblemY + emblemR; y++) {
    for (let x = cx - emblemR; x <= cx + emblemR; x++) {
      if (Math.hypot(x - cx, y - emblemY) <= emblemR) set(x, y, jitter(red, 8));
    }
  }
}

function finish() {
  // ضوء جانبي + فينييت + حبيبات
  const cx = W / 2, cy = H / 2;
  const maxD = Math.hypot(cx, cy);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const d = Math.hypot(x - cx, y - cy) / maxD;
      const v = 1 - d * d * 0.45;
      const g = (rnd() - 0.5) * 6;
      buf[i] = Math.max(0, Math.min(255, buf[i] * v + g));
      buf[i + 1] = Math.max(0, Math.min(255, buf[i + 1] * v + g));
      buf[i + 2] = Math.max(0, Math.min(255, buf[i + 2] * v + g));
    }
  }
}

const t0 = Date.now();
const pal = loadPalette();
background(pal);
figure();
finish();
const raw = Buffer.alloc(W * H * 3);
for (let i = 0; i < buf.length; i++) raw[i] = Math.max(0, Math.min(255, Math.round(buf[i])));
fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', W + 'x' + H, '-i', '-', path.resolve(OUT)], { input: raw, maxBuffer: 1024 * 1024 * 64 });
console.log('اتعملت: ' + OUT + ' · ' + W + 'x' + H + ' · ' + Math.round((Date.now() - t0) / 1000) + ' ث · ألوان من ' + pal.sources + ' صورة في المكتبة');
