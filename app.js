/* ===== PixelMind video studio — core ===== */
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (t) => {
  t = Math.max(0, t || 0);
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return m + ":" + String(s).padStart(2, "0");
};
const fmt1 = (t) => (Math.round((t || 0) * 10) / 10).toFixed(1);

const S = {
  file: null, url: null, video: null,
  duration: 0, width: 0, height: 0,
  frames: [], analysis: null, deep: null,
  plan: null, timeline: [], captions: [], editedDuration: 0,
  pv: { playing: false, seg: 0, t0: 0 },
  outBlob: null, outName: ""
};

/* ---------- file ---------- */
$("#dropZone").addEventListener("click", () => $("#fileInput").click());
$("#dropZone").addEventListener("dragover", (e) => { e.preventDefault(); $("#dropZone").classList.add("over"); });
$("#dropZone").addEventListener("dragleave", () => $("#dropZone").classList.remove("over"));
$("#dropZone").addEventListener("drop", (e) => {
  e.preventDefault(); $("#dropZone").classList.remove("over");
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) loadFile(f);
});
$("#fileInput").addEventListener("click", (e) => e.stopPropagation());
$("#fileInput").addEventListener("change", (e) => {
  const f = e.target.files && e.target.files[0];
  if (f) loadFile(f);
});

async function loadFile(file) {
  if (!file.type.startsWith("video/") && !/\.(mp4|mov|webm|m4v|mkv|avi|3gp)$/i.test(file.name)) {
    alert("اختار ملف فيديو.");
    return;
  }
  S.file = file;
  if (S.url) URL.revokeObjectURL(S.url);
  S.url = URL.createObjectURL(file);

  const v = document.createElement("video");
  v.preload = "auto"; v.muted = false; v.playsInline = true; v.crossOrigin = "anonymous";
  v.src = S.url;
  try {
    await new Promise((res, rej) => {
      v.addEventListener("loadedmetadata", res, { once: true });
      v.addEventListener("error", () => rej(new Error("decode")), { once: true });
      setTimeout(() => rej(new Error("timeout")), 20000);
    });
  } catch (e) {
    alert("المتصفح مش قادر يفتح الفيديو ده. جرّب mp4 أو webm.");
    return;
  }
  S.video = v;
  S.duration = v.duration || 0;
  S.width = v.videoWidth; S.height = v.videoHeight;
  S.frames = []; S.analysis = null; S.deep = null; S.plan = null;
  S.timeline = []; S.captions = []; S.outBlob = null; S.editedDuration = 0;
  S.pv = { playing: false, seg: 0, t0: 0 };
  audioGraph = null;

  const mb = (file.size / 1048576).toFixed(1);
  $("#fileInfo").classList.remove("hidden");
  $("#fileInfo").innerHTML =
    '<div class="row">' +
      '<div class="stat"><b>' + fmt(S.duration) + '</b><span>المدة</span></div>' +
      '<div class="stat"><b>' + S.width + "×" + S.height + '</b><span>الدقة</span></div>' +
      '<div class="stat"><b>' + mb + ' م.ب</b><span>الحجم</span></div>' +
    '</div>' +
    '<p class="tiny" style="margin:8px 0 0">' + escapeHtml(file.name) + "</p>";
  $("#analysisCard").classList.remove("hidden");
  $("#planCard").classList.add("hidden");
  $("#previewCard").classList.add("hidden");
  $("#exportCard").classList.add("hidden");
  $("#analysisOut").classList.add("hidden");
  $("#anPhase").textContent = "";
  $("#anBar").classList.add("hidden");
  const ab = $("#analyzeBtn");
  ab.disabled = false; ab.textContent = "حلّل الفيديو";
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- frame sampling (the pixel grid view) ---------- */
const GRID_W = 32, GRID_H = 18, MID_W = 320, MID_H = 180;

function seekTo(v, t) {
  return new Promise((res) => {
    let done = false;
    const fin = () => { if (done) return; done = true; v.removeEventListener("seeked", fin); res(); };
    v.addEventListener("seeked", fin);
    try { v.currentTime = Math.min(t, Math.max(0, (v.duration || 0) - 0.04)); } catch (e) { fin(); }
    setTimeout(fin, 1200);
  });
}

async function sampleFrames(video, onProgress) {
  const mid = document.createElement("canvas"); mid.width = MID_W; mid.height = MID_H;
  const mctx = mid.getContext("2d", { willReadFrequently: true });
  const sm = document.createElement("canvas"); sm.width = GRID_W; sm.height = GRID_H;
  const sctx = sm.getContext("2d", { willReadFrequently: true });

  const dur = S.duration || 0;
  let fpsSample = 4;
  if (dur > 40) fpsSample = 3;
  if (dur > 90) fpsSample = 2;
  if (dur > 240) fpsSample = 1;
  const step = 1 / fpsSample;
  const times = [];
  for (let t = 0; t < dur; t += step) times.push(t);
  if (times.length > 900) {
    const k = Math.ceil(times.length / 900);
    const th = [];
    for (let i = 0; i < times.length; i += k) th.push(times[i]);
    times.length = 0; times.push(...th);
  }

  const frames = [];
  for (let i = 0; i < times.length; i++) {
    await seekTo(video, times[i]);
    mctx.drawImage(video, 0, 0, MID_W, MID_H);
    const midData = mctx.getImageData(0, 0, MID_W, MID_H).data;
    sctx.drawImage(mid, 0, 0, GRID_W, GRID_H);
    const g = sctx.getImageData(0, 0, GRID_W, GRID_H).data;
    const grid = new Uint8Array(GRID_W * GRID_H * 3);
    let luma = 0, sat = 0;
    for (let p = 0, q = 0; p < g.length; p += 4, q += 3) {
      grid[q] = g[p]; grid[q + 1] = g[p + 1]; grid[q + 2] = g[p + 2];
      const r = g[p], gg = g[p + 1], b = g[p + 2];
      luma += 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      const mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      sat += mx ? (mx - mn) / mx : 0;
    }
    const n = GRID_W * GRID_H;
    luma /= n; sat /= n;

    // sharpness: mean abs 4-neighbour luma gradient on the mid frame
    let grad = 0, cnt = 0, lprev = 0;
    for (let y = 0; y < MID_H; y++) {
      for (let x = 0; x < MID_W; x++) {
        const p = (y * MID_W + x) * 4;
        const l = 0.2126 * midData[p] + 0.7152 * midData[p + 1] + 0.0722 * midData[p + 2];
        if (x > 0) { grad += Math.abs(l - lprev); cnt++; }
        lprev = l;
      }
    }
    frames.push({ t: times[i], grid, luma, sat, sharp: cnt ? grad / cnt : 0 });
    if (onProgress && i % 4 === 0) onProgress(i / times.length);
    if (i % 20 === 0) await new Promise((r) => setTimeout(r, 0));
  }
  return frames;
}

function gridDiff(a, b) {
  let d = 0;
  const A = a.grid, B = b.grid;
  for (let i = 0; i < A.length; i += 3) {
    d += Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]);
  }
  return d / (A.length / 3) / 3;
}

/* global shift estimate between two grids: best translation in cells */
function estimateShift(a, b) {
  let best = { dx: 0, dy: 0, err: Infinity };
  const R = 3;
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      let err = 0, n = 0;
      for (let y = R; y < GRID_H - R; y += 2) {
        for (let x = R; x < GRID_W - R; x += 2) {
          const i = (y * GRID_W + x) * 3, j = ((y + dy) * GRID_W + (x + dx)) * 3;
          err += Math.abs(a.grid[i] - b.grid[j]) + Math.abs(a.grid[i + 1] - b.grid[j + 1]) + Math.abs(a.grid[i + 2] - b.grid[j + 2]);
          n++;
        }
      }
      err /= n || 1;
      if (err < best.err) best = { dx, dy, err };
    }
  }
  return best;
}

/* ---------- scenes ---------- */
function buildScenes(frames, diffs) {
  const d = diffs.filter((x) => isFinite(x));
  const sorted = d.slice().sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length * 0.5)] || 0;
  const mean = d.reduce((s, x) => s + x, 0) / (d.length || 1);
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (d.length || 1));
  const thr = clamp(Math.max(med * 3.2, mean + 2.6 * sd), 9, 70);
  const cuts = [0];
  for (let i = 1; i < diffs.length; i++) {
    if (diffs[i] > thr && diffs[i] >= (diffs[i - 1] || 0) && diffs[i] >= (diffs[i + 1] || 0)) {
      const t = frames[i].t;
      if (t - frames[cuts[cuts.length - 1]].t > 0.45) cuts.push(i);
    }
  }
  const scenes = [];
  for (let k = 0; k < cuts.length; k++) {
    const i0 = cuts[k];
    const i1 = k + 1 < cuts.length ? cuts[k + 1] - 1 : frames.length - 1;
    if (i1 < i0) continue;
    const start = frames[i0].t;
    const end = k + 1 < cuts.length ? frames[i1 + 1].t : S.duration;
    const mid = frames[Math.floor((i0 + i1) / 2)];
    const first = frames[i0], last = frames[i1];
    let mot = 0, cnt = 0, sharp = 0, luma = 0, sat = 0;
    for (let i = i0 + 1; i <= i1; i++) { mot += diffs[i - 1] || 0; cnt++; }
    for (let i = i0; i <= i1; i++) { sharp += frames[i].sharp; luma += frames[i].luma; sat += frames[i].sat; }
    const nn = i1 - i0 + 1;
    const shift = i1 > i0 ? estimateShift(first, last) : { dx: 0, dy: 0, err: 0 };
    scenes.push({
      i0, i1, start, end,
      dur: Math.max(0.04, end - start),
      motion: cnt ? mot / cnt : 0,
      sharp: sharp / nn, luma: luma / nn, sat: sat / nn,
      shift, mid,
      palette: paletteOf(mid)
    });
  }
  return { scenes, thr };
}

function paletteOf(frame) {
  const buckets = new Map();
  const g = frame.grid;
  for (let i = 0; i < g.length; i += 3) {
    const r = g[i] >> 4, gg = g[i + 1] >> 4, b = g[i + 2] >> 4;
    const k = (r << 8) | (gg << 4) | b;
    const e = buckets.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += g[i]; e.g += g[i + 1]; e.b += g[i + 2];
    buckets.set(k, e);
  }
  return Array.from(buckets.values())
    .sort((a, b) => b.n - a.n).slice(0, 4)
    .map((e) => ({ n: e.n, r: Math.round(e.r / e.n), g: Math.round(e.g / e.n), b: Math.round(e.b / e.n) }));
}

function motionLabel(s) {
  const rel = s.motion / Math.max(1, s.sharp * 0.9);
  if (s.motion < 3.2) return "لقطة شبه ثابتة";
  if (s.motion < 9) return "حركة هادية";
  if (s.motion < 20) return "حركة متوسطة";
  return "حركة قوية";
}
function shiftLabel(s) {
  const m = Math.hypot(s.shift.dx, s.shift.dy);
  if (m >= 2.2) return "تحريك كاميرا واضح";
  if (m >= 1.2) return "تحريك كاميرا بسيط";
  return "كاميرا ثابتة";
}

/* ---------- audio ---------- */
function fftMag(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

async function analyseAudio(file, onProgress) {
  const out = { ok: false, frames: [], sr: 16000, hop: 0.02, rms: [], speech: [], silence: [], loud: -60, peak: -60, clipping: 0, speechRatio: 0 };
  let buf;
  try {
    const ab = await file.arrayBuffer();
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = new AC({ sampleRate: 16000 });
    buf = await ac.decodeAudioData(ab.slice(0));
    ac.close && ac.close();
  } catch (e) {
    return out;
  }
  const sr = buf.sampleRate;
  const data = buf.getChannelData(0);
  const N = 512, HOP = 320; // 20 ms
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
  const freqs = [];
  const rms = [], speech = [];
  let peak = 0, clip = 0, sumSq = 0, cnt = 0;
  for (let p = 0; p + N < data.length; p += HOP) {
    let s = 0;
    const re = new Float32Array(N), im = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const x = data[p + i];
      s += x * x;
      re[i] = x * win[i];
    }
    const r = Math.sqrt(s / N);
    rms.push(r);
    sumSq += s; cnt++;
    if (Math.abs(data[p]) > peak) peak = Math.abs(data[p]);
    if (Math.abs(data[p]) > 0.99) clip++;
    fftMag(re, im);
    let band = 0, tot = 0;
    for (let k = 1; k < N / 2; k++) {
      const f = (k * sr) / N;
      const m = re[k] * re[k] + im[k] * im[k];
      tot += m;
      if (f >= 280 && f <= 3400) band += m;
    }
    speech.push(tot > 1e-9 ? band / tot : 0);
    if (p % (HOP * 100) === 0 && onProgress) onProgress(p / data.length);
  }
  out.ok = true;
  out.pcm = data.length > 16000 * 300 ? data.subarray(0, 16000 * 300) : data;
  out.frames = rms.length;
  out.hop = HOP / sr;
  out.rms = rms; out.speech = speech;
  out.loud = 20 * Math.log10(Math.sqrt(sumSq / Math.max(1, cnt * N)) + 1e-9);
  out.peak = 20 * Math.log10(peak + 1e-9);
  out.clipping = clip;
  // silence: below noise floor + margin
  const loudAmp = Math.pow(10, out.loud / 20);
  const thr = Math.max(0.0045, loudAmp * 0.1);
  const sil = [];
  let run = -1;
  for (let i = 0; i < rms.length; i++) {
    const quiet = rms[i] < thr;
    if (quiet && run < 0) run = i;
    if ((!quiet || i === rms.length - 1) && run >= 0) {
      const a = run * out.hop, b = i * out.hop;
      if (b - a >= 0.32) sil.push({ start: a, end: b });
      run = -1;
    }
  }
  out.silence = sil;
  let sp = 0;
  for (let i = 0; i < speech.length; i++) if (rms[i] > thr * 1.6 && speech[i] > 0.22) sp++;
  out.speechRatio = speech.length ? sp / speech.length : 0;
  return out;
}

function speechAt(audio, t) {
  if (!audio || !audio.ok) return 0;
  const i = Math.round(t / audio.hop);
  return audio.rms[i] || 0;
}
function silentAt(audio, t) {
  if (!audio || !audio.ok) return false;
  return audio.silence.some((s) => t >= s.start && t <= s.end);
}

/* ---------- quality estimate ---------- */
function qualityOf(frames, audio) {
  const sharp = frames.reduce((s, f) => s + f.sharp, 0) / (frames.length || 1);
  const px = S.width * S.height;
  let grade = "متوسطة", cls = "warn";
  if (sharp > 12 && px >= 1280 * 720) { grade = "كويسة"; cls = "ok"; }
  else if (sharp > 9) { grade = "متوسطة"; cls = "warn"; }
  else { grade = "ضعيفة"; cls = "bad"; }
  return { sharp, px, grade, cls };
}

/* ---------- analysis run ---------- */
async function runAnalysis() {
  const btn = $("#analyzeBtn");
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span> بيحلّل…';
  $("#anBar").classList.remove("hidden");
  const setP = (p, txt) => {
    $("#anBar").firstElementChild.style.width = Math.round(p * 100) + "%";
    if (txt) $("#anPhase").textContent = txt;
  };
  setP(0.02, "بيفتح الفيديو…");
  try {
    S.frames = await sampleFrames(S.video, (p) => setP(0.02 + p * 0.66, "بيقرأ البيكسلات… " + Math.round(p * 100) + "%"));
    setP(0.7, "بيقرأ الصوت…");
    const audio = await analyseAudio(S.file, (p) => setP(0.7 + p * 0.22));
    setP(0.94, "بيبني المشاهد…");

    const diffs = [];
    for (let i = 1; i < S.frames.length; i++) diffs.push(gridDiff(S.frames[i - 1], S.frames[i]));
    const { scenes, thr } = buildScenes(S.frames, diffs);
    const q = qualityOf(S.frames, audio);

    // per scene audio facts
    scenes.forEach((s) => {
      let sp = 0, n = 0, loud = 0;
      for (let t = s.start; t < s.end; t += 0.1) {
        const r = speechAt(audio, t);
        if (r > 0.01) sp++;
        loud = Math.max(loud, r);
        n++;
      }
      s.speechShare = n ? sp / n : 0;
      s.loud = 20 * Math.log10(loud + 1e-9);
    });

    S.analysis = { scenes, audio, quality: q, diffs, cutThreshold: thr };
    setP(1, "خلص.");
    renderAnalysis();
    $("#planCard").classList.remove("hidden");
    buildPlanToggles();
    $("#planCard").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    console.error(e);
    $("#anPhase").textContent = "حصلت مشكلة في التحليل: " + (e && e.message ? e.message : e);
  } finally {
    btn.disabled = false; btn.textContent = "حلّل تاني";
    setTimeout(() => $("#anBar").classList.add("hidden"), 600);
  }
}

/* ---------- analysis rendering ---------- */
function renderAnalysis() {
  const A = S.analysis;
  const out = $("#analysisOut");
  out.classList.remove("hidden");
  const dur = S.duration;
  const sp = A.audio && A.audio.ok ? Math.round((A.audio.speechRatio || 0) * 100) : 0;

  out.innerHTML =
    '<div class="grid2" style="margin-top:14px">' +
      '<div class="stat"><b>' + A.scenes.length + '</b><span>مشهد متقطع</span></div>' +
      '<div class="stat"><b>' + fmt(dur) + '</b><span>المدة الأصلية</span></div>' +
      '<div class="stat"><b>' + A.quality.grade + '</b><span>تقدير الجودة</span></div>' +
      '<div class="stat"><b>' + (A.audio.ok ? fmt(A.audio.silence.reduce((s, x) => s + (x.end - x.start), 0)) : "—") + '</b><span>وقت ساكت</span></div>' +
    '</div>' +
    '<div style="margin-top:14px"><div class="tiny" style="margin-bottom:6px">شبكة البيكسل — دي طريقة النموذج في الرؤية: بيكسلات ثابتة والألوان بتتغير مع الوقت</div>' +
    '<canvas id="gridCanvas" width="1024" height="300"></canvas></div>' +
    '<div style="margin-top:12px"><div class="tiny" style="margin-bottom:6px">خط الزمن — الألوان، الحركة، الصوت، والمشاهد</div>' +
    '<canvas id="tlCanvas" width="1024" height="190"></canvas></div>' +
    '<div id="sceneList" style="margin-top:12px"></div>' +
    '<div id="audioBox" style="margin-top:10px"></div>' +
    '<div id="recogBox" style="margin-top:12px"></div>';

  drawGridStrip();
  drawTimeline();
  renderScenes();
  renderAudioBox();
  renderRecogBox();
}

function drawGridStrip() {
  const c = $("#gridCanvas"); if (!c) return;
  const cols = Math.min(S.frames.length, 72);
  const rows = GRID_H;
  c.height = rows * 12;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, c.width, c.height);
  const stepF = S.frames.length / cols;
  const cw = c.width / cols, rh = c.height / rows;
  for (let x = 0; x < cols; x++) {
    const f = S.frames[Math.min(S.frames.length - 1, Math.floor(x * stepF))];
    for (let y = 0; y < rows; y++) {
      let r = 0, g = 0, b = 0;
      for (let gx = 0; gx < GRID_W; gx++) {
        const i = (y * GRID_W + gx) * 3;
        r += f.grid[i]; g += f.grid[i + 1]; b += f.grid[i + 2];
      }
      ctx.fillStyle = "rgb(" + Math.round(r / GRID_W) + "," + Math.round(g / GRID_W) + "," + Math.round(b / GRID_W) + ")";
      ctx.fillRect(x * cw, y * rh, cw + 1, rh + 1);
    }
  }
}

function drawTimeline() {
  const c = $("#tlCanvas"); if (!c) return;
  const ctx = c.getContext("2d");
  const A = S.analysis;
  const W = c.width, H = c.height;
  ctx.clearRect(0, 0, W, H);
  const dur = S.duration || 1;
  const pad = 6;
  // row 1: colour strip from frames
  const y1 = pad, h1 = 54;
  for (let x = 0; x < W; x++) {
    const t = (x / W) * dur;
    const f = S.frames[clamp(Math.floor((t / dur) * S.frames.length), 0, S.frames.length - 1)];
    ctx.fillStyle = "rgb(" + f.grid[0] + "," + f.grid[1] + "," + f.grid[2] + ")";
    ctx.fillRect(x, y1, 1, h1);
  }
  // row 2: motion bars
  const y2 = y1 + h1 + 10, h2 = 40;
  const maxD = Math.max(1, ...A.diffs);
  for (let x = 0; x < W; x++) {
    const i = clamp(Math.floor((x / W) * A.diffs.length), 0, A.diffs.length - 1);
    const v = (A.diffs[i] || 0) / maxD;
    ctx.fillStyle = "rgba(129,140,248," + (0.25 + v * 0.75) + ")";
    const hh = Math.max(1, v * h2);
    ctx.fillRect(x, y2 + h2 - hh, 1, hh);
  }
  // row 3: audio
  const y3 = y2 + h2 + 10, h3 = 34;
  if (A.audio && A.audio.ok) {
    const rms = A.audio.rms, mx = Math.max(0.02, ...rms);
    for (let x = 0; x < W; x++) {
      const t = (x / W) * dur;
      const i = clamp(Math.floor(t / A.audio.hop), 0, rms.length - 1);
      const v = Math.min(1, (rms[i] || 0) / mx);
      ctx.fillStyle = "rgba(94,234,212," + (0.2 + v * 0.8) + ")";
      ctx.fillRect(x, y3 + h3 - Math.max(1, v * h3), 1, Math.max(1, v * h3));
    }
    A.audio.silence.forEach((s) => {
      ctx.fillStyle = "rgba(251,113,133,.18)";
      ctx.fillRect((s.start / dur) * W, y3, Math.max(1, ((s.end - s.start) / dur) * W), h3);
    });
  }
  // scene boundaries
  A.scenes.forEach((s, i) => {
    const x = (s.start / dur) * W;
    ctx.fillStyle = "rgba(255,255,255,.55)";
    ctx.fillRect(x, pad, 1, H - pad * 2);
    if (i % 2 === 0) {
      ctx.fillStyle = "rgba(255,255,255,.06)";
      ctx.fillRect(x + 1, pad, ((s.end - s.start) / dur) * W - 1, H - pad * 2);
    }
    ctx.fillStyle = "rgba(233,237,247,.65)";
    ctx.font = "11px system-ui";
    ctx.textAlign = "right";
    ctx.fillText("م" + (i + 1), Math.min(W - 2, x + 16), pad + 11);
  });
}

function renderScenes() {
  const A = S.analysis;
  const list = $("#sceneList");
  list.innerHTML = '<div class="tiny" style="margin-bottom:6px">المشاهد</div>' +
    A.scenes.slice(0, 40).map((s, i) => {
      const sw = s.palette.map((p) => '<span class="sw" style="background:rgb(' + p.r + "," + p.g + "," + p.b + ')"></span>').join("");
      return '<div class="scene"><div class="top"><span class="name">مشهد ' + (i + 1) + ' · ' + fmt(s.start) + '–' + fmt(s.end) + '</span>' +
        '<span class="pill">' + fmt1(s.dur) + ' ث</span></div>' +
        '<div class="meta">' + motionLabel(s) + ' · ' + shiftLabel(s) + ' · ' + (s.speechShare > 0.35 ? "فيه صوت" : "ساكت") +
        ' · إضاءة ' + (s.luma > 150 ? "ساطعة" : s.luma > 70 ? "متوازنة" : "غامقة") + sw + '</div></div>';
    }).join("");
}

function renderAudioBox() {
  const a = S.analysis.audio;
  const box = $("#audioBox");
  if (!a || !a.ok) {
    box.innerHTML = '<div class="pill bad">الصوت مش مقروء في الفيديو ده</div>';
    return;
  }
  const sil = a.silence.reduce((s, x) => s + (x.end - x.start), 0);
  box.innerHTML =
    '<div class="row">' +
      '<div class="stat"><b>' + Math.round(a.loud) + ' dB</b><span>جهارة متوسطة</span></div>' +
      '<div class="stat"><b>' + Math.round(a.peak) + ' dB</b><span>أعلى نقطة</span></div>' +
      '<div class="stat"><b>' + fmt(sil) + '</b><span>سكوت</span></div>' +
    '</div>' +
    (a.clipping > 40 ? '<div class="notice" style="margin-top:8px">الصوت فيه تقطيع (clipping) في ' + a.clipping + ' عيّنة — التصدير هيقلّله شوية.</div>' : "");
}

/* ---------- plan ---------- */
const OPTS = {
  dead: { on: true, label: "قص الوقت الميت", hint: "سكوت + لقطة ثابتة مع بعض" },
  hook: { on: true, label: "ابدأ بأقوى لقطة", hint: "المشهد الأقوى حركة يتقدّم الأول" },
  trim: { on: true, label: "قص الزيادة من الأول والآخر", hint: "بداية ونهاية على الحركة" },
  audio: { on: true, label: "تسوية الصوت", hint: "يرفع الهادي ويقص التقطيع" },
  captions: { on: true, label: "كابشن على الشاشة", hint: "نص المشهد أو الكلام المفرّغ" }
};

function buildPlanToggles() {
  const box = $("#planToggles");
  box.innerHTML = Object.keys(OPTS).map((k) =>
    '<label class="tog"><input type="checkbox" data-k="' + k + '"' + (OPTS[k].on ? " checked" : "") + '>' +
    '<span class="lbl">' + OPTS[k].label + '<span class="hint">' + OPTS[k].hint + "</span></span></label>").join("");
  $$("#planToggles input").forEach((el) => {
    el.addEventListener("change", () => { OPTS[el.dataset.k].on = el.checked; planPreview(); });
  });
  planPreview();
}

function computePlan() {
  const A = S.analysis;
  const dur = S.duration;
  const edits = [];
  // keep-mask at 0.1 s resolution
  const step = 0.1;
  const n = Math.max(1, Math.ceil(dur / step));
  const keep = new Uint8Array(n).fill(1);

  // dead: silent AND static
  if (OPTS.dead.on) {
    let removed = 0;
    for (let i = 0; i < n; i++) {
      const t = i * step;
      const sc = A.scenes.find((s) => t >= s.start && t < s.end);
      if (!sc) continue;
      const quiet = silentAt(A.audio, t);
      const staticish = sc.motion < 4.2;
      if (quiet && staticish && dur > 1.5) { keep[i] = 0; removed += step; }
    }
    if (removed > 0.2) edits.push({ icon: "✂", text: "شيلنا " + fmt1(removed) + " ثانية وقت ميت (سكوت + صورة ثابتة)" });
  }
  // trim start/end: first/last kept block
  if (OPTS.trim.on) {
    let first = 0; while (first < n && !keep[first]) first++;
    let last = n - 1; while (last > 0 && !keep[last]) last--;
    if (first * step > 0.15) edits.push({ icon: "⇤", text: "قصينا " + fmt1(first * step) + " ثانية من الأول" });
    if ((n - 1 - last) * step > 0.15) edits.push({ icon: "⇥", text: "قصينا " + fmt1((n - 1 - last) * step) + " ثانية من الآخر" });
  }

  // blocks of kept time, split at scene boundaries so a single scene can move
  const bounds = new Set([0, n]);
  A.scenes.forEach((sc) => {
    const i = clamp(Math.round(sc.start / step), 0, n);
    if (i > 0 && i < n) bounds.add(i);
  });
  const blocks = [];
  let run = -1;
  for (let i = 0; i <= n; i++) {
    const k = i < n ? keep[i] : 0;
    if (k && run < 0) run = i;
    const cutHere = (i === n) || !k || bounds.has(i);
    if (run >= 0 && cutHere) {
      if (i > run) blocks.push({ start: run * step, end: Math.min(dur, i * step) });
      run = -1;
    }
  }
  // hook: strongest scene goes first
  let order = blocks.slice();
  if (OPTS.hook.on && A.scenes.length > 1 && dur > 5) {
    let best = -1, bestScore = -1;
    A.scenes.forEach((sc, i) => {
      const score = sc.motion * 1.0 + (sc.speechShare > 0.3 ? 5 : 0) + Math.min(5, sc.dur) - (sc.luma < 25 ? 20 : 0);
      if (score > bestScore && sc.dur >= 0.8) { bestScore = score; best = i; }
    });
    const bs = A.scenes[best];
    if (bs && best > 0) {
      const hookBlocks = order.filter((b) => b.start >= bs.start - 0.11 && b.end <= bs.end + 0.11);
      if (hookBlocks.length && hookBlocks.length < order.length) {
        order = hookBlocks.concat(order.filter((b) => !hookBlocks.includes(b)));
        edits.push({ icon: "★", text: "قدّمنا أقوى مشهد للبداية (مشهد " + (best + 1) + ")" });
      }
    }
  }
  let total = order.reduce((s, b) => s + (b.end - b.start), 0);
  return { blocks: order, edits, total, keep };
}

function planPreview() {
  const p = computePlan();
  S.plan = p;
  const saved = Math.max(0, S.duration - p.total);
  $("#planSummary").innerHTML =
    '<div class="row">' +
      '<div class="stat"><b>' + fmt(S.duration) + '</b><span>قبل</span></div>' +
      '<div class="stat"><b>' + fmt(p.total) + '</b><span>بعد</span></div>' +
      '<div class="stat"><b>' + (S.duration ? Math.round((saved / S.duration) * 100) : 0) + '%</b><span>اتشال</span></div>' +
    '</div>';
  $("#editList").innerHTML = p.edits.length
    ? p.edits.map((e) => '<div class="edit"><i>' + e.icon + "</i><span>" + e.text + "</span></div>").join("")
    : '<div class="tiny">مفيش حاجة تتشال — الفيديو مضغوط أصلاً.</div>';
}

/* ---------- captions ---------- */
function buildCaptions() {
  const out = [];
  if (!OPTS.captions.on || !S.deep) return out;
  if ((!S.deep.segments || !S.deep.segments.length) && S.deep.scenes && S.deep.scenes.length) {
    let off = 0;
    S.timeline.forEach((sg) => {
      const row = S.deep.scenes.find((r) => r.text && Math.abs(r.start - sg.start) < 0.6);
      if (row && row.text) out.push({ start: off + 0.1, end: off + Math.min(3, sg.end - sg.start), text: row.text });
      off += sg.end - sg.start;
    });
    return out.sort((a, b) => a.start - b.start);
  }
  if (!S.deep.segments || !S.deep.segments.length) return out;
  const segs = S.timeline;
  let off = 0;
  segs.forEach((sg) => {
    const len = sg.end - sg.start;
    S.deep.segments.forEach((c) => {
      const a = Math.max(c.start, sg.start), b = Math.min(c.end, sg.end);
      if (b - a < 0.25) return;
      out.push({ start: off + (a - sg.start), end: off + (b - sg.start), text: c.text });
    });
    off += len;
  });
  return out.sort((x, y) => x.start - y.start);
}

function captionAt(t) {
  for (let i = 0; i < S.captions.length; i++) {
    if (t >= S.captions[i].start - 0.02 && t <= S.captions[i].end + 0.25) return S.captions[i].text;
  }
  return "";
}

function wrapText(ctx, text, maxW) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = "";
  words.forEach((w) => {
    const test = line ? line + " " + w : w;
    if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = w; }
    else line = test;
  });
  if (line) lines.push(line);
  return lines.slice(-3);
}

function drawFrame(ctx, W, H, video, cap, upscale) {
  ctx.save();
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (upscale && "filter" in ctx) ctx.filter = "contrast(1.04) saturate(1.06)";
  const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
  const scale = Math.min(W / vw, H / vh);
  const dw = vw * scale, dh = vh * scale;
  try { ctx.drawImage(video, (W - dw) / 2, (H - dh) / 2, dw, dh); } catch (e) {}
  ctx.filter = "none";
  if (cap) {
    const fs = Math.max(14, Math.round(H * 0.048));
    ctx.font = "700 " + fs + "px 'Segoe UI',system-ui,Tahoma,sans-serif";
    ctx.textAlign = "center";
    ctx.direction = "rtl";
    const maxW = W * 0.86;
    const lines = wrapText(ctx, cap, maxW);
    const lh = fs * 1.32;
    const boxH = lines.length * lh + fs * 0.5;
    const boxW = Math.min(W * 0.92, Math.max(...lines.map((l) => ctx.measureText(l).width)) + fs * 0.9);
    const bx = (W - boxW) / 2, by = H - boxH - H * 0.055;
    ctx.fillStyle = "rgba(0,0,0,.62)";
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(bx, by, boxW, boxH, fs * 0.28); ctx.fill(); }
    else ctx.fillRect(bx, by, boxW, boxH);
    ctx.fillStyle = "#fff";
    lines.forEach((l, i) => ctx.fillText(l, W / 2, by + fs * 0.95 + i * lh));
  }
  ctx.restore();
}

/* ---------- preview ---------- */
let pvCtx = null;
function setupPreviewCanvas() {
  const c = $("#previewCanvas");
  const ar = S.width / S.height || 16 / 9;
  const W = 720, H = Math.round(W / ar);
  c.width = W; c.height = H;
  pvCtx = c.getContext("2d");
  drawFrame(pvCtx, W, H, S.video, "", false);
}

function drawPreview() {
  if (!pvCtx) return;
  const c = $("#previewCanvas");
  const t = pvElapsed();
  drawFrame(pvCtx, c.width, c.height, S.video, captionAt(t), false);
  $("#pvTime").textContent = fmt(t) + " / " + fmt(S.editedDuration);
  $("#pvBar").firstElementChild.style.width = (S.editedDuration ? (t / S.editedDuration) * 100 : 0) + "%";
}

let pvStart = 0;
function pvElapsed() {
  const segs = S.timeline;
  if (!segs.length) return 0;
  const i = clamp(S.pv.seg, 0, segs.length - 1);
  let acc = 0;
  for (let k = 0; k < i; k++) acc += segs[k].end - segs[k].start;
  const cur = clamp((S.video.currentTime || 0) - segs[i].start, 0, segs[i].end - segs[i].start);
  return acc + cur;
}

async function playTimeline() {
  const segs = S.timeline;
  if (!segs.length) return;
  if (S.pv.playing) { S.pv.playing = false; S.video.pause(); $("#playBtn").textContent = "▶ شغّل"; return; }
  S.pv.playing = true;
  $("#playBtn").textContent = "⏸ وقف";
  const v = S.video;
  v.muted = false; v.volume = 1;
  const startAt = S.pv.seg || 0;
  for (let i = startAt; i < segs.length; i++) {
    if (!S.pv.playing) break;
    S.pv.seg = i;
    await seekTo(v, segs[i].start);
    try { await v.play(); } catch (e) {}
    await new Promise((res) => {
      const tick = () => {
        if (!S.pv.playing) return res();
        drawPreview();
        if (v.currentTime >= segs[i].end - 0.04 || v.ended) return res();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    v.pause();
  }
  if (S.pv.playing) { S.pv.seg = 0; }
  S.pv.playing = false;
  $("#playBtn").textContent = "▶ شغّل";
  drawPreview();
}

/* ---------- export ---------- */
const MIMES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm"
];
function pickMime() {
  for (const m of MIMES) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

function maxCanvasSide() {
  const test = (side) => {
    try {
      const c = document.createElement("canvas");
      c.width = side; c.height = Math.round(side * 0.5625);
      const x = c.getContext("2d");
      x.fillStyle = "#123"; x.fillRect(side - 2, 2, 2, 2);
      const d = x.getImageData(side - 1, 1, 1, 1).data;
      return d[3] === 255;
    } catch (e) { return false; }
  };
  for (const s of [7680, 6144, 5120, 4096, 3840]) if (test(s)) return s;
  return 1920;
}

function buildResOptions() {
  const sel = $("#resSelect");
  const ar = (S.width || 16) / (S.height || 9);
  const cap = maxCanvasSide();
  const items = [];
  const mk = (label, w) => {
    w = Math.min(w, cap);
    w -= w % 2;
    items.push({ label, w, h: Math.round((w / ar) / 2) * 2 });
  };
  mk("نفس دقة الفيديو (" + S.width + "p)", S.width);
  mk("1080p", 1920);
  mk("1440p", 2560);
  mk("2160p · 4K", 3840);
  if (cap >= 7680) items.push({ label: "8K · 7680 (تجريبي، بياخد وقت)", w: 7680, h: Math.round((7680 / ar) / 2) * 2 });
  sel.innerHTML = items.map((it, i) => '<option value="' + i + '"' + (it.w === Math.min(S.width, cap) ? " selected" : "") + ">" + it.label + "</option>").join("");
  sel._items = items;
  sel._items.forEach((it) => { it.bytes = it.w * it.h; });
}

let audioGraph = null;
function getAudioGraph() {
  if (audioGraph) return audioGraph;
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC();
  const src = ac.createMediaElementSource(S.video);
  const gain = ac.createGain();
  const dest = ac.createMediaStreamDestination();
  src.connect(gain);
  gain.connect(dest);
  gain.connect(ac.destination);
  audioGraph = { ac, src, gain, dest };
  return audioGraph;
}

function audioGainValue(audio) {
  if (!OPTS.audio.on || !audio || !audio.ok) return 1;
  const target = -16;
  let g = Math.pow(10, (target - audio.loud) / 20);
  return clamp(g, 0.7, 3.2);
}

async function exportVideoMR() {
  const sel = $("#resSelect");
  const it = sel._items[Number(sel.value)];
  const fps = Number($("#fpsSelect").value);
  const W = it.w, H = it.h;
  const btn = $("#exportBtn");
  btn.disabled = true;
  $("#exBar").classList.remove("hidden");
  $("#exPhase").textContent = "بيجهّز " + W + "×" + H + "…";
  $("#exportOut").innerHTML = "";

  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false });

  const mime = pickMime();
  if (!mime) { $("#exPhase").textContent = "المتصفح مش بيدعم التسجيل."; btn.disabled = false; return; }

  let stream;
  try {
    stream = canvas.captureStream(fps);
  } catch (e) {
    $("#exPhase").textContent = "مش قادر أسجّل من الكانفس على الجهاز ده.";
    btn.disabled = false; return;
  }

  let graph = null;
  if (S.analysis.audio && S.analysis.audio.ok) {
    try {
      graph = getAudioGraph();
      if (graph.ac.state === "suspended") await graph.ac.resume();
      graph.gain.gain.value = audioGainValue(S.analysis.audio);
      graph.dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    } catch (e) { graph = null; }
  }

  const bits = clamp(W * H * fps * 0.075, 1.1e6, 5e7);
  let rec;
  try {
    rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Math.round(bits), audioBitsPerSecond: 128000 });
  } catch (e) {
    try { rec = new MediaRecorder(stream, { mimeType: mime }); } catch (e2) {
      $("#exPhase").textContent = "التسجيل مش مدعوم بالدقة دي. جرّب دقة أقل.";
      btn.disabled = false; return;
    }
  }
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const done = new Promise((res) => { rec.onstop = res; });

  const v = S.video;
  v.pause(); v.muted = false; v.volume = 1;
  const segs = S.timeline;
  const total = S.editedDuration || 1;

  rec.start(500);
  const t0 = performance.now();
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    const sg = segs[i];
    await seekTo(v, sg.start);
    try { await v.play(); } catch (e) {}
    const len = sg.end - sg.start;
    await new Promise((res) => {
      let lastDraw = -1;
      const tick = () => {
        const el = clamp(v.currentTime - sg.start, 0, len);
        const outT = acc + el;
        if (outT - lastDraw >= 1 / fps - 0.004) {
          drawFrame(ctx, W, H, v, captionAt(outT), W > S.width);
          lastDraw = outT;
        }
        $("#exBar").firstElementChild.style.width = Math.round(((outT / total) * 100)) + "%";
        $("#exPhase").textContent = "بيسجّل… " + fmt(outT) + " من " + fmt(total);
        if (v.currentTime >= sg.end - 0.03 || v.ended) return res();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    v.pause();
    acc += len;
  }
  await new Promise((r) => setTimeout(r, 250));
  rec.stop();
  await done;
  v.pause();
  const blob = new Blob(chunks, { type: mime.split(";")[0] });
  const ext = mime.indexOf("mp4") >= 0 ? "mp4" : "webm";
  const name = "pixelmind-" + (S.file ? S.file.name.replace(/\.[^.]+$/, "").slice(0, 24) : "video") + "-" + W + "p." + ext;
  showOutput(blob, name, W + "×" + H + " · " + fmt(acc) + " · " + (blob.size / 1048576).toFixed(1) + " م.ب");
  $("#exBar").firstElementChild.style.width = "100%";
  $("#exPhase").textContent = "خلص في " + Math.round((performance.now() - t0) / 1000) + " ثانية.";
  btn.disabled = false;
}

function showOutput(blob, name, meta) {
  S.outBlob = blob; S.outName = name;
  const url = URL.createObjectURL(blob);
  const box = $("#exportOut");
  const canShare = navigator.canShare && navigator.canShare({ files: [new File([blob], name, { type: blob.type })] });
  box.innerHTML =
    '<video src="' + url + '" controls playsinline style="width:100%;border-radius:12px;margin-top:10px;background:#000"></video>' +
    '<div class="pill ok" style="margin-top:8px">' + meta + "</div>" +
    '<a class="dl" href="' + url + '" download="' + name + '">حمّل الفيديو</a>' +
    (canShare ? '<button class="ghost" id="shareBtn" style="margin-top:8px">شارك</button>' : "");
  if (canShare) {
    $("#shareBtn").addEventListener("click", async () => {
      try { await navigator.share({ files: [new File([blob], name, { type: blob.type })] }); } catch (e) {}
    });
  }
}

/* ---------- 8K still ---------- */
async function exportStill() {
  const btn = $("#stillBtn");
  btn.disabled = true;
  $("#exPhase").textContent = "بيبني فريم 8K…";
  try {
    const W = 7680, H = Math.round((7680 / ((S.width || 16) / (S.height || 9))) / 2) * 2;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d", { alpha: false });
    drawFrame(ctx, W, H, S.video, captionAt(pvElapsed()), true);
    const blob = await new Promise((res) => c.toBlob(res, "image/png"));
    if (!blob) throw new Error("canvas");
    const name = "pixelmind-frame-8k.png";
    const url = URL.createObjectURL(blob);
    $("#exportOut").innerHTML =
      '<a class="dl" href="' + url + '" download="' + name + '">حمّل الصورة ' + W + '×' + H + '</a>' +
      '<div class="tiny" style="margin-top:6px">' + (blob.size / 1048576).toFixed(1) + ' م.ب · PNG</div>';
    $("#exPhase").textContent = "الصورة جاهزة.";
  } catch (e) {
    $("#exPhase").textContent = "الجهاز مش قادر يبني فريم 8K.";
  }
  btn.disabled = false;
}

/* ---------- models (downloaded once, cached in the browser) ---------- */
const TF_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1";
let tfMod = null;
async function loadTF() {
  if (tfMod) return tfMod;
  const m = await import(TF_URL);
  try { m.env.allowLocalModels = false; m.env.useBrowserCache = true; } catch (e) {}
  tfMod = m;
  return m;
}

/* ---------- recognition panel ---------- */
function renderRecogBox() {
  const box = $("#recogBox");
  if (!box) return;
  if (S.deep && S.deep.scenes && S.deep.scenes.length) { renderRecog(); return; }
  box.innerHTML =
    '<div class="ok-note">خطوة زيادة: النموذج يشوف اللي جوّه الفيديو — أشخاص وحاجات، النص اللي على الشاشة، والكلام اللي بيتقال. بينزّل نماذج صغيرة مرة واحدة وبتتحفظ في المتصفح، وبعدها بيشتغل من غير نت.</div>' +
    '<button class="ghost" id="recogBtn" style="margin-top:10px">افهم المشاهد</button>';
  const b = $("#recogBtn");
  if (b) b.addEventListener("click", recognise);
}

/* ---------- wiring ---------- */
function buildTimelineAndShow() {
  S.timeline = S.plan.blocks.map((b) => ({ start: b.start, end: b.end }));
  S.editedDuration = S.timeline.reduce((s, b) => s + (b.end - b.start), 0);
  S.captions = buildCaptions();
  S.pv.seg = 0;
  $("#previewCard").classList.remove("hidden");
  $("#exportCard").classList.remove("hidden");
  setupPreviewCanvas();
  seekTo(S.video, S.timeline[0].start).then(() => { drawPreview(); });
  buildResOptions();
  $("#previewCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("#analyzeBtn").addEventListener("click", runAnalysis);
$("#buildBtn").addEventListener("click", buildTimelineAndShow);
$("#playBtn").addEventListener("click", playTimeline);
$("#restartBtn").addEventListener("click", async () => {
  S.pv.playing = false;
  S.pv.seg = 0;
  if (S.timeline.length) { await seekTo(S.video, S.timeline[0].start); drawPreview(); }
});
$("#exportBtn").addEventListener("click", exportVideo);
$("#stillBtn").addEventListener("click", exportStill);

window.__pm = S;

/* ---------- MP4 export through the device encoder (H.264 + Opus) ---------- */
let muxerPromise = null;
function getMuxer() {
  if (window.__muxer) return Promise.resolve(window.__muxer);
  if (!muxerPromise) {
    muxerPromise = new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("muxer")), 9000);
      window.addEventListener("muxer-ready", () => { clearTimeout(t); res(window.__muxer); }, { once: true });
    });
  }
  return muxerPromise;
}

async function decodeAudio48() {
  const ab = await S.file.arrayBuffer();
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC({ sampleRate: 48000 });
  const buf = await ac.decodeAudioData(ab);
  try { ac.close(); } catch (e) {}
  return buf;
}

function renderAudioTrack(buf, segs, gain) {
  const sr = buf.sampleRate;
  const ch = Math.min(2, buf.numberOfChannels);
  const total = Math.max(1, Math.ceil(segs.reduce((s, g) => s + (g.end - g.start), 0) * sr));
  const L = new Float32Array(total), R = new Float32Array(total);
  const srcL = buf.getChannelData(0);
  const srcR = ch > 1 ? buf.getChannelData(1) : srcL;
  const fade = Math.min(Math.round(sr * 0.015), 720);
  let off = 0;
  segs.forEach((sg) => {
    const a = Math.round(sg.start * sr), b = Math.round(sg.end * sr);
    const n = Math.min(b - a, total - off);
    for (let i = 0; i < n; i++) {
      let g = gain;
      if (i < fade) g *= i / fade;
      if (i > n - fade) g *= (n - i) / fade;
      L[off + i] = srcL[a + i] * g;
      R[off + i] = srcR[a + i] * g;
    }
    off += n;
  });
  return { L, R, sr, total };
}

async function pickAvc(W, H, fps, bitrate) {
  const list = ["avc1.640034", "avc1.640033", "avc1.640028", "avc1.4d0028", "avc1.42E01F"];
  for (const codec of list) {
    try {
      const r = await VideoEncoder.isConfigSupported({ codec, width: W, height: H, bitrate, framerate: fps });
      if (r && r.supported) return codec;
    } catch (e) {}
  }
  return null;
}

async function exportVideoWC(W, H, fps) {
  if (!("VideoEncoder" in window) || !("AudioEncoder" in window)) throw new Error("no-webcodecs");
  const { Muxer, ArrayBufferTarget } = await getMuxer();
  const bitrate = Math.round(clamp(W * H * fps * 0.07, 1.1e6, 4.5e7));
  const codec = await pickAvc(W, H, fps, bitrate);
  if (!codec) throw new Error("no-avc");

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
    video: { codec: "avc", width: W, height: H, frameRate: fps },
    audio: { codec: "opus", sampleRate: 48000, numberOfChannels: 2 }
  });

  let encErr = null;
  const venc = new VideoEncoder({
    output: (chunk, meta) => { try { muxer.addVideoChunk(chunk, meta); } catch (e) { encErr = e; } },
    error: (e) => { encErr = e; }
  });
  venc.configure({ codec, width: W, height: H, bitrate, framerate: fps, avc: { format: "avc" } });

  // ---- audio: rendered offline from the edit plan, encoded in one pass
  $("#exPhase").textContent = "بيجهّز الصوت…";
  let audioOk = false;
  let aenc = null;
  try {
    const src = await decodeAudio48();
    const gain = audioGainValue(S.analysis.audio);
    const tr = renderAudioTrack(src, S.timeline, gain);
    aenc = new AudioEncoder({
      output: (chunk, meta) => { try { muxer.addAudioChunk(chunk, meta); } catch (e) { encErr = e; } },
      error: (e) => { encErr = e; }
    });
    aenc.configure({ codec: "opus", sampleRate: 48000, numberOfChannels: 2, bitrate: 96000 });
    const CH = 960;
    for (let i = 0; i < tr.total; i += CH) {
      const n = Math.min(CH, tr.total - i);
      const data = new Float32Array(n * 2);
      for (let k = 0; k < n; k++) { data[k * 2] = tr.L[i + k]; data[k * 2 + 1] = tr.R[i + k]; }
      const ad = new AudioData({ format: "f32", sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data });
      aenc.encode(ad);
      ad.close();
      if (i % (CH * 250) === 0) await new Promise((r) => setTimeout(r, 0));
    }
    await aenc.flush();
    audioOk = true;
  } catch (e) { console.warn("audio", e); }

  // ---- video: played once, frames encoded as they come
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false });
  const v = S.video;
  v.pause(); v.muted = false; v.volume = 1;
  const segs = S.timeline;
  const total = S.editedDuration || 1;
  const t0 = performance.now();
  let acc = 0, frameIdx = 0, lastT = -1;

  for (let i = 0; i < segs.length; i++) {
    if (encErr) break;
    const sg = segs[i];
    await seekTo(v, sg.start);
    try { await v.play(); } catch (e) {}
    const len = sg.end - sg.start;
    await new Promise((res) => {
      const tick = () => {
        if (encErr) return res();
        const el = clamp(v.currentTime - sg.start, 0, len);
        const outT = acc + el;
        if (outT - lastT >= 1 / fps - 0.005) {
          drawFrame(ctx, W, H, v, captionAt(outT), W > S.width);
          if (venc.encodeQueueSize < 8) {
            const frame = new VideoFrame(canvas, { timestamp: Math.round(outT * 1e6), duration: Math.round(1e6 / fps) });
            try { venc.encode(frame, { keyFrame: frameIdx % (fps * 2) === 0 }); } catch (e) { encErr = e; }
            frame.close();
            frameIdx++;
          }
          lastT = outT;
        }
        $("#exBar").firstElementChild.style.width = Math.round((outT / total) * 100) + "%";
        $("#exPhase").textContent = "بيسجّل… " + fmt(outT) + " من " + fmt(total);
        if (v.currentTime >= sg.end - 0.03 || v.ended) return res();
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    v.pause();
    acc += len;
  }
  if (encErr) throw encErr;
  await venc.flush();
  muxer.finalize();
  const blob = new Blob([muxer.target.buffer], { type: "video/mp4" });
  if (!blob.size || frameIdx < 2) throw new Error("empty");
  const name = "pixelmind-" + (S.file ? S.file.name.replace(/\.[^.]+$/, "").slice(0, 24) : "video") + "-" + W + "p.mp4";
  showOutput(blob, name, W + "×" + H + " · " + fmt(acc) + " · " + (blob.size / 1048576).toFixed(1) + " م.ب" + (audioOk ? "" : " · بدون صوت"));
  $("#exBar").firstElementChild.style.width = "100%";
  $("#exPhase").textContent = "خلص في " + Math.round((performance.now() - t0) / 1000) + " ثانية.";
}

async function exportVideo() {
  const sel = $("#resSelect");
  const it = sel._items[Number(sel.value)];
  const fps = Number($("#fpsSelect").value);
  const btn = $("#exportBtn");
  btn.disabled = true;
  $("#exBar").classList.remove("hidden");
  $("#exportOut").innerHTML = "";
  $("#exPhase").textContent = "بيجهّز " + it.w + "×" + it.h + "…";
  try {
    await exportVideoWC(it.w, it.h, fps);
  } catch (e) {
    console.warn("wc export failed", e);
    $("#exPhase").textContent = "بنصدّر بالطريقة الاحتياطية…";
    await exportVideoMR();
  } finally {
    btn.disabled = false;
  }
}

/* ---------- recognition lane: people, objects, on-screen text, speech ---------- */
const COCO_AR = {
  person: "شخص", bicycle: "عجلة", car: "عربية", motorcycle: "موتوسيكل", airplane: "طيارة", bus: "أتوبيس",
  train: "قطر", truck: "شاحنة", boat: "مركب", "traffic light": "إشارة مرور", "fire hydrant": "حَنَفية حريق",
  "stop sign": "لافتة قف", "parking meter": "عداد انتظار", bench: "دكة", bird: "طير", cat: "قطة", dog: "كلب",
  horse: "حصان", sheep: "خروف", cow: "بقرة", elephant: "فيل", bear: "دب", zebra: "زيبرا", giraffe: "زرافة",
  backpack: "شنطة ضهر", umbrella: "شمسية", handbag: "شنطة", tie: "كرافة", suitcase: "شنطة سفر",
  frisbee: "فريزبي", skis: "سكي", snowboard: "سنوبورد", "sports ball": "كورة", kite: "طيّارة ورق",
  "baseball bat": "مضرب", bottle: "إزازة", "wine glass": "كوباية", cup: "كوباية", fork: "شوكة", knife: "سكينة",
  spoon: "معلقة", bowl: "طبق", banana: "موز", apple: "تفاحة", sandwich: "ساندوتش", orange: "برتقانة",
  broccoli: "بروكلي", carrot: "جزر", "hot dog": "هوت دوج", pizza: "بيتزا", donut: "دونات", cake: "تورتة",
  chair: "كرسي", couch: "كنبة", "potted plant": "زرعة", bed: "سرير", "dining table": "طرابيزة",
  toilet: "تواليت", tv: "تليفزيون", laptop: "لابتوب", mouse: "ماوس", remote: "ريموت", keyboard: "كيبورد",
  "cell phone": "موبايل", microwave: "ميكروويف", oven: "فرن", toaster: "توستر", sink: "حوض",
  refrigerator: "تلاجة", book: "كتاب", clock: "ساعة", vase: "فازة", scissors: "مقص",
  "teddy bear": "دبدوب", "hair drier": "سشوار", toothbrush: "فرشاية سنان"
};
const arObj = (l) => COCO_AR[String(l).toLowerCase()] || String(l);

let recogMod = null;
async function getRecogMod() {
  if (!recogMod) recogMod = await loadTF();
  return recogMod;
}

function frameAt(t, w) {
  const v = S.video;
  return seekTo(v, t).then(() => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = Math.max(2, Math.round((w * (v.videoHeight || 9)) / (v.videoWidth || 16)));
    const x = c.getContext("2d");
    x.drawImage(v, 0, 0, c.width, c.height);
    return c;
  });
}

async function loadOCR() {
  const mod = await import("https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js");
  const createWorker = mod.createWorker || (mod.default && mod.default.createWorker);
  if (!createWorker) throw new Error("ocr-unavailable");
  return createWorker("ara", 1, {
    workerPath: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js",
    corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1",
    langPath: "https://tessdata.projectnaptha.com/4.0.0",
    logger: (m) => { if (m.status && m.progress) setRecogPhase("بيقرا النص اللي على الشاشة… " + Math.round(m.progress * 100) + "%"); }
  });
}

function setRecogPhase(txt, pct) {
  const el = $("#recogPhase");
  if (el) el.innerHTML = '<span class="spin"></span> ' + txt;
  if (typeof pct === "number") {
    const b = $("#recogBar");
    if (b) b.firstElementChild.style.width = Math.round(pct * 100) + "%";
  }
}

async function recognise() {
  if (!S.analysis) return;
  const box = $("#recogBox");
  box.innerHTML = '<div class="bar" id="recogBar"><i></i></div><div class="phase" id="recogPhase"><span class="spin"></span> بيجهّز النماذج…</div>';
  const R = { scenes: [], segments: [], objects: {}, text: [], ms: {} };
  let det = null, ocr = null;
  const t0 = performance.now();

  try {
    const m = await getRecogMod();
    setRecogPhase("بينزّل نموذج التعرف على الحاجات (مرة واحدة)…", 0.05);
    det = await m.pipeline("object-detection", "Xenova/yolos-tiny", {
      dtype: "q8",
      progress_callback: (e) => {
        if (e && e.status === "progress" && e.total) setRecogPhase("بينزّل نموذج الحاجات… " + Math.round((e.loaded / e.total) * 100) + "%", 0.05 + (e.loaded / e.total) * 0.35);
      }
    });
    R.ms.det = Math.round(performance.now() - t0);
  } catch (e) { console.warn("det", e); }

  try {
    setRecogPhase("بيجهّز قارئ النص العربي…", 0.45);
    ocr = await loadOCR();
  } catch (e) { console.warn("ocr", e); window.__ocrErr = String(e && e.message || e); ocr = null; }

  // ---- per scene
  const scenes = S.analysis.scenes.slice(0, 12);
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const mid = (sc.start + sc.end) / 2;
    setRecogPhase("بيتعرّف على مشهد " + (i + 1) + " من " + scenes.length + "…", 0.5 + (i / scenes.length) * 0.3);
    const row = { index: i + 1, start: sc.start, end: sc.end, objects: [], people: 0, text: "", labels: [] };
    try {
      const c = await frameAt(mid, 640);
      if (det) {
        const r = await det(c, { threshold: 0.35, percentage: true });
        const counts = {};
        (r || []).forEach((o) => { const k = arObj(o.label); counts[k] = (counts[k] || 0) + 1; });
        row.objects = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ label: k, n }));
        row.people = counts["شخص"] || 0;
        row.objects.forEach((o) => { R.objects[o.label] = (R.objects[o.label] || 0) + o.n; });
      }
      if (ocr) {
        const big = await frameAt(mid, 1080);
        let best = { conf: 0, text: "" };
        const bands = [[0, 0, big.width, Math.round(big.height * 0.24)], [0, Math.round(big.height * 0.7), big.width, Math.round(big.height * 0.3)]];
        for (const r of bands) {
          const cc = document.createElement("canvas");
          cc.width = Math.min(1600, r[2] * 2); cc.height = Math.round((r[3] * cc.width) / r[2]);
          const cx = cc.getContext("2d");
          cx.imageSmoothingQuality = "high";
          cx.drawImage(big, r[0], r[1], r[2], r[3], 0, 0, cc.width, cc.height);
          // بيكبّر التباين عشان النص الأبيض يبان
          const im = cx.getImageData(0, 0, cc.width, cc.height);
          const d = im.data;
          for (let q = 0; q < d.length; q += 4) {
            const l = 0.299 * d[q] + 0.587 * d[q + 1] + 0.114 * d[q + 2];
            const v = l > 175 ? 0 : 255;
            d[q] = d[q + 1] = d[q + 2] = v;
          }
          cx.putImageData(im, 0, 0);
          const res = await ocr.recognize(cc);
          const txt = (res && res.data && res.data.text ? res.data.text : "").replace(/\s*\n\s*/g, " · ").replace(/\s+/g, " ").trim();
          const conf = res && res.data ? res.data.confidence : 0;
          const letters = txt.replace(/[^\p{L}\p{N}]/gu, "").length;
          if (conf > best.conf && letters >= 4) best = { conf, text: txt };
        }
        if (best.conf > 55 && best.text) row.text = best.text.slice(0, 120);
      }
    } catch (e) { console.warn("scene", i, e); }
    R.scenes.push(row);
  }
  if (ocr) { try { await ocr.terminate(); } catch (e) {} }

  // ---- speech
  try {
    setRecogPhase("بيسمع الكلام ويفرّغه…", 0.82);
    const m = await getRecogMod();
    const asr = await m.pipeline("automatic-speech-recognition", "Xenova/whisper-base", { dtype: "q8" });
    const pcm = S.analysis.audio && S.analysis.audio.pcm;
    if (pcm && pcm.length > 8000) {
      const out = await asr(pcm, { language: "ar", task: "transcribe", chunk_length_s: 30, stride_length_s: 5, return_timestamps: true });
      if (out && out.chunks && out.chunks.length) {
        out.chunks.forEach((c) => {
          const txt = (c.text || "").trim();
          if (txt) R.segments.push({ start: (c.timestamp || [0, 0])[0] || 0, end: (c.timestamp || [0, 0])[1] || 0, text: txt });
        });
      } else if (out && out.text && out.text.trim()) {
        R.segments.push({ start: 0, end: S.duration, text: out.text.trim() });
      }
    }
  } catch (e) { console.warn("asr", e); }

  R.ms.total = Math.round(performance.now() - t0);
  S.deep = R;
  S.captions = buildCaptions();
  setRecogPhase("خلص في " + Math.round(R.ms.total / 1000) + " ثانية.");
  renderRecog();
  if (S.timeline.length) drawPreview();
}

function describeScene(row) {
  const parts = [];
  if (row.people > 0) parts.push(row.people === 1 ? "شخص واحد" : row.people === 2 ? "شخصين" : row.people + " أشخاص");
  row.objects.filter((o) => o.label !== "شخص").forEach((o) => parts.push(o.n > 1 ? o.n + " " + o.label : o.label));
  let s = parts.length ? parts.join("، ") : "مفيش حاجات واضحة اتعرّف عليها";
  if (row.text) s += " · على الشاشة: «" + row.text + "»";
  return s;
}

function renderRecog() {
  const R = S.deep;
  const box = $("#recogBox");
  if (!R) return;
  const objSummary = Object.entries(R.objects).sort((a, b) => b[1] - a[1]).slice(0, 8);
  let html = '<div class="row" style="margin-top:10px">' +
    '<div class="stat"><b>' + R.scenes.length + '</b><span>مشهد اتفحص</span></div>' +
    '<div class="stat"><b>' + Math.round(R.ms.total / 1000) + ' ث</b><span>وقت التحليل</span></div>' +
    '<div class="stat"><b>' + (R.segments.length || 0) + '</b><span>مقطع كلام</span></div>' +
    '</div>';
  if (objSummary.length) {
    html += '<div class="tiny" style="margin:12px 0 6px">اللي ظهر في الفيديو</div><div class="row">' +
      objSummary.map(([k, n]) => '<span class="pill">' + escapeHtml(k) + " · " + n + "</span>").join("") + "</div>";
  }
  html += '<div class="tiny" style="margin:12px 0 6px">وصف المشاهد</div>';
  html += R.scenes.map((r) =>
    '<div class="scene"><div class="top"><span class="name">مشهد ' + r.index + ' · ' + fmt(r.start) + '–' + fmt(r.end) + '</span>' +
    '<span class="pill">' + (r.people > 0 ? r.people + " أشخاص" : "من غير أشخاص") + '</span></div>' +
    '<div class="meta">' + escapeHtml(describeScene(r)) + "</div></div>").join("");
  if (R.segments.length) {
    html += '<div class="tiny" style="margin:12px 0 6px">الكلام اللي اتفرّغ</div><div class="transcript">' +
      R.segments.map((s) => '<p><span class="t">' + fmt(s.start) + "</span>" + escapeHtml(s.text) + "</p>").join("") + "</div>";
  }
  html += '<div class="notice">التعرف على الحاجات والنص شغال على الجهاز. الدقة بتقل في الزحمة والصور المهزوزة والكلام السريع أو اللهجة القوية — راجع النتيجة قبل ما تعتمدها.</div>';
  html += '<button class="ghost" id="reportBtn" style="margin-top:10px">نزّل تقرير المشاهد (ملف نص)</button>';
  box.innerHTML = html;
  const rb = $("#reportBtn");
  if (rb) rb.addEventListener("click", downloadReport);
}

function downloadReport() {
  const R = S.deep;
  if (!R) return;
  const lines = [];
  lines.push("بيكسل مايند — تقرير الفيديو");
  lines.push("الملف: " + (S.file ? S.file.name : ""));
  lines.push("المدة: " + fmt(S.duration) + " · الدقة: " + S.width + "x" + S.height);
  lines.push("تقدير الجودة: " + (S.analysis ? S.analysis.quality.grade : "—"));
  lines.push("");
  lines.push("المشاهد: " + (S.analysis ? S.analysis.scenes.length : 0));
  (S.analysis ? S.analysis.scenes : []).forEach((s, i) => {
    lines.push("  مشهد " + (i + 1) + ": " + fmt(s.start) + "–" + fmt(s.end) + " · " + motionLabel(s) + " · " + shiftLabel(s));
  });
  lines.push("");
  lines.push("اللي في المشاهد:");
  R.scenes.forEach((r) => lines.push("  مشهد " + r.index + ": " + describeScene(r)));
  lines.push("");
  if (R.segments.length) {
    lines.push("الكلام:");
    R.segments.forEach((s) => lines.push("  " + fmt(s.start) + " " + s.text));
  }
  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "pixelmind-report.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/* ===== corpus + first training run (model.json) ===== */
const CP = { index: null, model: null, topic: "all", shown: 24, pick: null };

function cstat(v, l) { return '<div class="stat"><b>' + v + '</b><span>' + l + '</span></div>'; }

async function loadCorpus() {
  const sub = $("#corpusSub");
  try {
    const res = await Promise.all([
      fetch("./corpus/index.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("./model.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    ]);
    CP.index = res[0]; CP.model = res[1];
  } catch (e) { CP.index = null; CP.model = null; }
  if (!CP.index || !CP.index.items || !CP.index.items.length) {
    sub.textContent = "الكوربس مش متاح دلوقتي — بيتجمّع كل يوم على جيت هب.";
    return;
  }
  renderCorpus();
}

function renderCorpus() {
  const items = CP.index.items || [];
  const topics = Array.from(new Set(items.map((i) => i.topic))).sort();
  const lic = {};
  items.forEach((i) => { lic[i.license || "—"] = (lic[i.license || "—"] || 0) + 1; });
  const updated = (CP.index.updatedAt || "").slice(0, 16).replace("T", " ");
  $("#corpusSub").textContent = items.length + " صورة · " + topics.length + " موضوع · اتحدّث " + updated;

  let stats = cstat(items.length, "صورة") + cstat(topics.length, "موضوع");
  if (CP.model && CP.model.accuracy) {
    stats += cstat(Math.round(CP.model.accuracy.cv5_mean * 100) + "%", "دقة الموديل (٥ طيّات)");
    stats += cstat(Math.round(CP.model.accuracy.chance * 100) + "%", "المصادفة");
  }
  $("#corpusStats").innerHTML = stats;

  $("#corpusTopics").innerHTML = ["all"].concat(topics).map((t) =>
    '<button class="chip' + (CP.topic === t ? " on" : "") + '" data-t="' + escapeHtml(t) + '">' +
    (t === "all" ? "الكل" : escapeHtml(t)) + "</button>").join("");
  $$("#corpusTopics .chip").forEach((b) => b.addEventListener("click", () => {
    CP.topic = b.dataset.t; CP.shown = 24; renderCorpus();
  }));

  const list = items.filter((i) => CP.topic === "all" || i.topic === CP.topic).slice(0, CP.shown);
  $("#corpusGrid").innerHTML = list.map((it) =>
    '<button data-id="' + escapeHtml(it.id) + '" title="' + escapeHtml(it.title) + '">' +
    '<img loading="lazy" src="./corpus/' + escapeHtml(it.file || "") + '" alt="' + escapeHtml(it.title) + '"></button>').join("");
  $$("#corpusGrid button").forEach((b) => b.addEventListener("click", () => pickCorpus(b.dataset.id)));
  $("#corpusMore").style.display = (items.filter((i) => CP.topic === "all" || i.topic === CP.topic).length > CP.shown) ? "" : "none";
  $("#corpusMore").onclick = () => { CP.shown += 24; renderCorpus(); };
}

function pickCorpus(id) {
  const it = (CP.index.items || []).find((i) => i.id === id);
  if (!it) return;
  CP.pick = it;
  $$("#corpusGrid button").forEach((b) => b.classList.toggle("on", b.dataset.id === id));
  $("#corpusPick").innerHTML =
    '<div class="scene"><div class="top"><span class="name">' + escapeHtml(it.title) + '</span>' +
    '<span class="pill">' + escapeHtml(it.license || "—") + '</span></div>' +
    '<div class="meta">' + escapeHtml(it.author || "—") + ' · ' + escapeHtml(it.topic) + '</div>' +
    '<div class="row" style="margin-top:8px">' +
    '<a class="small" style="text-decoration:none" href="' + escapeHtml(it.url) + '" target="_blank" rel="noopener">الصورة الأصلية</a>' +
    '<a class="small" style="text-decoration:none" href="' + escapeHtml(it.page) + '" target="_blank" rel="noopener">صفحة الترخيص</a>' +
    "</div></div>";
}

/* feature extractor — must match train.py exactly (65 numbers) */
const CF = { size: 96, canvas: null, ctx: null };
function corpusFeatures(img) {
  if (!CF.canvas) { CF.canvas = document.createElement("canvas"); CF.canvas.width = CF.size; CF.canvas.height = CF.size; CF.ctx = CF.canvas.getContext("2d", { willReadFrequently: true }); }
  const ctx = CF.ctx;
  ctx.clearRect(0, 0, CF.size, CF.size);
  ctx.drawImage(img, 0, 0, CF.size, CF.size);
  const d = ctx.getImageData(0, 0, CF.size, CF.size).data;
  const N = CF.size * CF.size;
  let mr = 0, mg = 0, mb = 0, sr = 0, sg = 0, sb = 0, satSum = 0, sat2 = 0, valSum = 0, val2 = 0, gSum = 0, g2 = 0;
  const hueH = new Array(12).fill(0), valH = new Array(8).fill(0), rgbH = new Array(27).fill(0);
  const gray = new Float32Array(N);
  let satFrac = 0, darkFrac = 0, rgS = 0, ybS = 0, rgS2 = 0, ybS2 = 0;
  for (let p = 0, i = 0; i < N; i++, p += 4) {
    const r = d[p] / 255, g = d[p + 1] / 255, b = d[p + 2] / 255;
    mr += r; mg += g; mb += b; sr += r * r; sg += g * g; sb += b * b;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dl = mx - mn;
    const sat = mx > 0 ? dl / Math.max(mx, 1e-6) : 0;
    satSum += sat; sat2 += sat * sat;
    valSum += mx; val2 += mx * mx;
    let hue = 0;
    if (dl > 1e-6) {
      if (mx === r) hue = (((g - b) / dl) % 6 + 6) % 6;
      else if (mx === g) hue = (b - r) / dl + 2;
      else hue = (r - g) / dl + 4;
    }
    hue = ((hue / 6) % 1 + 1) % 1;
    hueH[Math.min(11, Math.floor(hue * 12))] += sat;
    valH[Math.min(7, Math.floor(mx * 8))] += 1;
    const q = (v) => Math.max(0, Math.min(2, Math.floor(v * 3)));
    rgbH[q(r) * 9 + q(g) * 3 + q(b)] += 1;
    const gr = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = gr; gSum += gr; g2 += gr * gr;
    if (sat > 0.5) satFrac++;
    if (mx < 0.2) darkFrac++;
    const rg = r - g, yb = 0.5 * (r + g) - b;
    rgS += rg; ybS += yb; rgS2 += rg * rg; ybS2 += yb * yb;
  }
  const mean = (s) => s / N;
  const std = (s2, m) => Math.sqrt(Math.max(0, s2 / N - m * m));
  let gx = 0, gy = 0;
  for (let yy = 0; yy < CF.size; yy++) for (let xx = 0; xx < CF.size; xx++) {
    const i = yy * CF.size + xx;
    if (xx < CF.size - 1) gx += Math.abs(gray[i + 1] - gray[i]);
    if (yy < CF.size - 1) gy += Math.abs(gray[i + CF.size] - gray[i]);
  }
  gx /= (CF.size * (CF.size - 1)); gy /= (CF.size * (CF.size - 1));
  const gm = mean(gSum);
  const rgM = mean(rgS), ybM = mean(ybS);
  const colour = Math.sqrt(std(rgS2, rgM) ** 2 + std(ybS2, ybM) ** 2) + 0.3 * Math.sqrt(rgM ** 2 + ybM ** 2);
  const mrM = mean(mr), mgM = mean(mg), mbM = mean(mb);
  const satM = mean(satSum), valM = mean(valSum);
  const f = [
    mrM, mgM, mbM, std(sr, mrM), std(sg, mgM), std(sb, mbM),
    satM, std(sat2, satM), valM, std(val2, valM), gm, std(g2, gm)
  ];
  hueH.forEach((v) => f.push(v / N));
  valH.forEach((v) => f.push(v / N));
  f.push(gx, gy, Math.sqrt(gx * gy), satFrac / N, darkFrac / N, colour);
  rgbH.forEach((v) => f.push(v / N));
  return f;
}

function classifyFeatures(f) {
  const M = CP.model;
  if (!M || !M.weights) return null;
  const z = f.map((v, i) => (v - M.featureMean[i]) / (M.featureStd[i] || 1e-6));
  const scores = M.classes.map((c, k) => {
    let s = M.bias[k];
    for (let i = 0; i < z.length; i++) s += z[i] * M.weights[i][k];
    return s;
  });
  const mx = Math.max.apply(null, scores);
  const ex = scores.map((s) => Math.exp(s - mx));
  const sum = ex.reduce((a, b) => a + b, 0);
  let best = 0;
  scores.forEach((s, i) => { if (s > scores[best]) best = i; });
  return { topic: M.classes[best], confidence: ex[best] / sum, all: M.classes.map((c, i) => [c, ex[i] / sum]) };
}

const PRESET = {
  "Cairo street": { dead: false, hook: true, captions: true },
  "street market": { dead: false, hook: true, captions: true },
  "portrait": { dead: true, hook: true, captions: true },
  "coffee shop": { dead: true, hook: false, captions: false },
  "cat": { dead: true, hook: false, captions: false },
  "kitchen": { dead: true, hook: true, captions: true }
};

function frameImage() {
  return new Promise((res) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; res(v); } };
    if (S.video) {
      const v = S.video;
      const t = Math.min(Math.max(0.1, typeof pvElapsed === "function" ? pvElapsed() : 0), Math.max(0.1, (v.duration || 1) - 0.1));
      const draw = () => {
        try {
          const c = document.createElement("canvas");
          c.width = 320; c.height = 180;
          c.getContext("2d").drawImage(v, 0, 0, 320, 180);
          done(c);
        } catch (e) { done(null); }
      };
      v.addEventListener("seeked", function once() { v.removeEventListener("seeked", once); draw(); });
      try { v.currentTime = t; } catch (e) { draw(); }
      setTimeout(() => done(null), 4000);
      return;
    }
    if (CP.pick) {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => done(im);
      im.onerror = () => done(null);
      im.src = "./corpus/" + CP.pick.file;
      if (im.complete && im.naturalWidth) done(im);
      setTimeout(() => done(im.naturalWidth ? im : null), 5000);
      return;
    }
    done(null);
  });
}

async function suggestForScene() {
  const out = $("#suggestOut");
  if (!CP.model) { out.innerHTML = '<div class="tiny">موديل التدريب مش متحمّل.</div>'; return; }
  out.innerHTML = '<div class="tiny">بيحسب…</div>';
  const img = await frameImage();
  if (!img) { out.innerHTML = '<div class="tiny">حمّل فيديو أو اختار صورة من الكوربس الأول.</div>'; return; }
  const r = classifyFeatures(corpusFeatures(img));
  if (!r) { out.innerHTML = '<div class="tiny">تعذّر التصنيف.</div>'; return; }
  const pal = (CP.model.palettes || {})[r.topic] || {};
  const pct = Math.round(r.confidence * 100);
  const top = r.all.sort((a, b) => b[1] - a[1]).slice(0, 3);
  out.innerHTML =
    '<div class="scene"><div class="top"><span class="name">أقرب موضوع: ' + escapeHtml(r.topic) + '</span>' +
    '<span class="pill">' + pct + '% ثقة</span></div>' +
    '<div class="meta">' + top.map((t) => escapeHtml(t[0]) + " " + Math.round(t[1] * 100) + "%").join(" · ") + '</div>' +
    '<div class="meta">لوك الكوربس للموضوع ده: سطوع ' + (pal.val != null ? Math.round(pal.val * 100) + "%" : "—") +
    ' · تشبّع ' + (pal.sat != null ? Math.round(pal.sat * 100) + "%" : "—") + '</div>' +
    '<button class="small" id="applyPreset" style="margin-top:8px">طبّق إعدادات الخطة المقترحة</button></div>';
  const btn = $("#applyPreset");
  if (btn) btn.addEventListener("click", () => {
    const p = PRESET[r.topic] || {};
    Object.keys(p).forEach((k) => { if (OPTS[k]) OPTS[k].on = p[k]; });
    if (typeof buildPlanToggles === "function" && $("#planToggles")) buildPlanToggles();
    btn.textContent = "اتطبّقت على الخطة";
  });
}

if ($("#corpusCard")) {
  loadCorpus();
  $("#suggestBtn").addEventListener("click", suggestForScene);
}
