#!/usr/bin/env node
/**
 * بيكسل مايند — جامع المكتبة
 * بيجيب صور مسموح باستخدامها، يشيل المكرر والوحش، يحلّل كل صورة
 * (شبكة ٨×٨ + إضاءة + تشبّع + حِدّة) ويخزّنها في corpus/ مع فهرس.
 *
 * التشغيل:
 *   node collect.mjs --topics "Cairo street,portrait" --count 8
 *   node collect.mjs --topics "cat" --count 12 --min 800
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const TOPICS = arg('topics', 'Cairo street').split(',').map((s) => s.trim()).filter(Boolean);
const PER_TOPIC = Number(arg('count', '8'));
const MIN_W = Number(arg('min', '640'));
const MINUTES = Number(arg('minutes', '10'));          // ميزانية المشاهدة اليومية بالفيديو
const BUDGET_S = Math.max(0, Math.round(MINUTES * 60));
const FRAMES_PER_S = 1;                                 // إطار كل ثانية
const OUT = path.resolve(arg('out', 'corpus'));
const INDEX = path.join(OUT, 'index.json');
const FRAMES_INDEX = path.join(OUT, 'frames.json');
const UA = 'PixelMindCorpus/1.0 (https://github.com/ahmedelhadad5699-eg/pixelmind-video; ahmedelhadad5699-eg@users.noreply.github.com)';
const OK_LICENSE = /(cc0|public domain|pd-|cc[ -]?by([ -]?sa)?[ -]?[1-4]\.\d)/i;

function readIndex() {
  try { return JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch { return { updatedAt: null, items: [] }; }
}
function writeIndex(idx) {
  idx.updatedAt = new Date().toISOString();
  idx.count = idx.items.length;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(INDEX, JSON.stringify(idx, null, 1));
}
const slug = (s) => s.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40) || 'topic';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url, tries = 3) {
  let last = '';
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA, 'accept': 'application/json' } });
      const body = await r.text();
      if (!r.ok) { last = 'HTTP ' + r.status + ' ' + body.slice(0, 140); }
      else {
        try {
          const j = JSON.parse(body);
          if (j && j.error) last = 'API ' + JSON.stringify(j.error).slice(0, 140);
          else return j;
        } catch (e) { last = 'JSON ' + body.slice(0, 140); }
      }
    } catch (e) { last = 'NET ' + (e && e.message ? e.message : e); }
    await sleep(800 * (i + 1));
  }
  console.error('  × ' + last);
  return null;
}

/* المصدر الأول: ويكيميديا كومنز */
async function searchCommons(topic, limit) {
  const url = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2' +
    '&generator=search&gsrnamespace=6&gsrlimit=' + limit +
    '&gsrsearch=' + encodeURIComponent('filetype:bitmap ' + topic) +
    '&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=640';
  const j = await getJSON(url);
  if (!j) return [];
  const pages = (j.query && j.query.pages) || [];
  return pages.map((p) => {
    const ii = (p.imageinfo && p.imageinfo[0]) || {};
    const md = ii.extmetadata || {};
    return {
      id: 'commons-' + p.pageid,
      title: String(p.title || '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
      page: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(p.title || ''),
      url: ii.url,
      thumbUrl: ii.thumburl || ii.url,
      width: ii.width || 0,
      height: ii.height || 0,
      license: (md.LicenseShortName && md.LicenseShortName.value) || '',
      author: ((md.Artist && md.Artist.value) || '').replace(/<[^>]+>/g, '').trim().slice(0, 120),
      source: 'commons',
      topic
    };
  }).filter((x) => x.url && OK_LICENSE.test(x.license || '') && x.width >= MIN_W);
}

/* المصدر الثاني: تصنيفات كومنز — مش بتعتمد على محرك البحث اللي بيعتذر كتير */
const TOPIC_CATS = {
  'cairo street': ['Streets in Cairo', 'Cairo'],
  'street market': ['Street markets', 'Marketplaces'],
  'portrait': ['Portrait photographs', 'Portrait paintings'],
  'coffee shop': ['Coffeehouses', 'Cafés'],
  'cat': ['Felis silvestris catus', 'Cats'],
  'kitchen': ['Kitchens'],
  'forest': ['Forests'],
  'superhero': ['Superheroes', 'Comics characters']
};
function catsFor(topic) {
  const k = topic.toLowerCase().trim();
  if (TOPIC_CATS[k]) return TOPIC_CATS[k];
  return [topic, topic.charAt(0).toUpperCase() + topic.slice(1)];
}

async function searchCategory(cat, limit, topic) {
  const u = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2' +
    '&list=categorymembers&cmtype=file&cmlimit=' + Math.min(50, limit) +
    '&cmtitle=' + encodeURIComponent('Category:' + cat);
  const j = await getJSON(u);
  if (!j) return [];
  const titles = ((j.query && j.query.categorymembers) || []).map((m) => m.title).slice(0, 20);
  if (!titles.length) return [];
  const u2 = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2' +
    '&titles=' + encodeURIComponent(titles.join('|')) +
    '&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=640';
  const j2 = await getJSON(u2);
  if (!j2) return [];
  return ((j2.query && j2.query.pages) || []).map((p) => {
    const ii = (p.imageinfo && p.imageinfo[0]) || {};
    const md = ii.extmetadata || {};
    return {
      id: 'commons-' + p.pageid,
      title: String(p.title || '').replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
      page: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(p.title || ''),
      url: ii.url,
      thumbUrl: ii.thumburl || ii.url,
      width: ii.width || 0,
      height: ii.height || 0,
      license: (md.LicenseShortName && md.LicenseShortName.value) || '',
      author: ((md.Artist && md.Artist.value) || '').replace(/<[^>]+>/g, '').trim().slice(0, 120),
      source: 'commons-category',
      topic: topic
    };
  }).filter((x) => x.url && OK_LICENSE.test(x.license || '') && x.width >= MIN_W);
}

/* فيديوهات من كومنز (نفس الأسلوب: بحث، وبعده تصنيفات) */
async function searchVideos(topic, limit) {
  const url = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2' +
    '&generator=search&gsrnamespace=6&gsrlimit=' + limit +
    '&gsrsearch=' + encodeURIComponent('filetype:video ' + topic) +
    '&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=640';
  const j = await getJSON(url, 2);
  const pages = (j && j.query && j.query.pages) || [];
  return pages.map((p) => {
    const ii = (p.imageinfo && p.imageinfo[0]) || {};
    const md = ii.extmetadata || {};
    return {
      id: 'commonsv-' + p.pageid,
      title: String(p.title || '').replace(/^File:/, ''),
      page: 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(p.title || ''),
      url: ii.url,
      width: ii.width || 0,
      license: (md.LicenseShortName && md.LicenseShortName.value) || '',
      author: ((md.Artist && md.Artist.value) || '').replace(/<[^>]+>/g, '').trim().slice(0, 120),
      topic
    };
  }).filter((x) => x.url && OK_LICENSE.test(x.license || '') && (x.width || 0) >= 320);
}

function probeSeconds(file) {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim();
    return Math.max(0, parseFloat(out) || 0);
  } catch (e) { return 0; }
}

/* إطارات من الفيديو: كل ثانية إطار، بنفس تحليل الصور */
function sampleFrames(file, seconds, t0) {
  const frames = [];
  const n = Math.max(1, Math.min(300, Math.round(seconds * FRAMES_PER_S)));
  for (let i = 0; i < n; i++) {
    const t = t0 + i;
    const grid = Array.from(ffmpegRawAt(file, t, 8, 8));
    const big = ffmpegRawAt(file, t, 64, 64);
    let lum = 0, sat = 0, grad = 0, prev = 0, k = 0;
    for (let q = 0; q < big.length; q += 3) {
      const r = big[q], g = big[q + 1], b = big[q + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      lum += l;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      sat += mx ? (mx - mn) / mx : 0;
      if (k % 64 !== 0) grad += Math.abs(l - prev);
      prev = l; k++;
    }
    frames.push({
      t,
      grid: grid.map((v) => Math.round((v / 255) * 1000) / 1000),
      luma: Math.round(lum / k),
      saturation: Math.round((sat / k) * 100) / 100,
      sharpness: Math.round((grad / k) * 10) / 10
    });
  }
  return frames;
}

function ffmpegRawAt(file, t, w, h) {
  return execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'scale=' + w + ':' + h, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 16 * 1024 * 1024 });
}

function ffmpegRaw(file, w, h) {
  return execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'scale=' + w + ':' + h, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 * 1024 * 1024 });
}

function analyse(file) {
  const grid = Array.from(ffmpegRaw(file, 8, 8));
  const big = ffmpegRaw(file, 64, 64);
  let lum = 0, sat = 0, grad = 0, prev = 0, n = 0;
  for (let i = 0; i < big.length; i += 3) {
    const r = big[i], g = big[i + 1], b = big[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    lum += l;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    sat += mx ? (mx - mn) / mx : 0;
    if (n % 64 !== 0) grad += Math.abs(l - prev);
    prev = l; n++;
  }
  return {
    grid: grid.map((v) => Math.round((v / 255) * 1000) / 1000),
    luma: Math.round(lum / n),
    saturation: Math.round((sat / n) * 100) / 100,
    sharpness: Math.round((grad / n) * 10) / 10
  };
}

async function run() {
  const idx = readIndex();
  const seen = new Set(idx.items.map((x) => x.id));
  const hashes = new Set(idx.items.map((x) => x.sha256));
  let added = 0, skipped = 0;
  for (const topic of TOPICS) {
    let topicAdded = 0;
    let found = await searchCommons(topic, PER_TOPIC * 3);
    let from = 'commons';
    if (!found.length) {
      from = 'categories';
      for (const cat of catsFor(topic)) {
        found = await searchCategory(cat, PER_TOPIC * 3, topic);
        if (found.length) break;
      }
    }
    console.log('[' + topic + '] ' + found.length + ' صورة مسموح بيها (من ' + from + ')');
    const dir = path.join(OUT, slug(topic));
    fs.mkdirSync(dir, { recursive: true });
    for (const it of found) {
      if (topicAdded >= PER_TOPIC) break;
      if (seen.has(it.id)) { skipped++; continue; }
      try {
        const r = await fetch(it.thumbUrl, { headers: { 'user-agent': UA } });
        if (!r.ok) { skipped++; continue; }
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 8000) { skipped++; continue; }
        const sha = crypto.createHash('sha256').update(buf).digest('hex');
        if (hashes.has(sha)) { skipped++; continue; }
        const file = path.join(dir, it.id + '.jpg');
        fs.writeFileSync(file, buf);
        let a = null;
        try { a = analyse(file); } catch (e) { console.error('  تحليل فشل: ' + it.title); }
        idx.items.push({ ...it, file: path.relative(OUT, file), bytes: buf.length, sha256: sha, analysis: a, addedAt: new Date().toISOString() });
        seen.add(it.id); hashes.add(sha); added++; topicAdded++;
        console.log('  + ' + it.title.slice(0, 60) + ' [' + it.license + ']');
      } catch (e) { skipped++; }
    }
  }
  /* المشاهدة: ميزانية دقائق فيديو يوميًا، تتوزّع على المواضيع */
  const t0 = Date.now();
  let framesIdx = { updatedAt: null, watchedSeconds: 0, videos: [], frames: 0 };
  try { framesIdx = { ...framesIdx, ...JSON.parse(fs.readFileSync(FRAMES_INDEX, 'utf8')) }; } catch (e) {}
  const seenVideos = new Set((framesIdx.videos || []).map((v) => v.id));
  if (BUDGET_S > 0) {
    const per = Math.max(5, Math.floor(BUDGET_S / Math.max(1, TOPICS.length)));
    let watched = 0;
    const vdir = path.join(OUT, 'video-frames');
    fs.mkdirSync(vdir, { recursive: true });
    for (const topic of TOPICS) {
      if (watched >= BUDGET_S) break;
      let vids = [];
      try { vids = await searchVideos(topic, 3); } catch (e) {}
      for (const v of vids) {
        if (watched >= BUDGET_S) break;
        if (seenVideos.has(v.id)) continue;
        const want = Math.min(per, BUDGET_S - watched);
        const tmp = path.join(vdir, v.id + '.video');
        try {
          const r = await fetch(v.url, { headers: { 'user-agent': UA } });
          if (!r.ok) continue;
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length > 80 * 1024 * 1024) { console.log('  ~ كبير أوي: ' + v.title.slice(0, 40)); continue; }
          fs.writeFileSync(tmp, buf);
          const dur = probeSeconds(tmp);
          const take = Math.min(want, dur || want);
          if (take < 1) { fs.unlinkSync(tmp); continue; }
          const frames = sampleFrames(tmp, take, 0);
          framesIdx.videos.push({ id: v.id, title: v.title, page: v.page, license: v.license, author: v.author, topic, seconds: Math.round(take), frames: frames.length });
          framesIdx.frames = (framesIdx.frames || 0) + frames.length;
          framesIdx.sample = (framesIdx.sample || []).concat(frames.slice(0, 3).map((f) => ({ t: f.t, luma: f.luma, sharpness: f.sharpness }))).slice(-12);
          watched += take;
          fs.unlinkSync(tmp);
          console.log('  ▶ ' + v.title.slice(0, 45) + ' · ' + Math.round(take) + ' ث · ' + frames.length + ' إطار');
        } catch (e) { try { fs.unlinkSync(tmp); } catch (e2) {} }
      }
    }
    framesIdx.watchedSeconds = Math.round((framesIdx.watchedSeconds || 0) + watched);
    framesIdx.lastRunSeconds = Math.round((Date.now() - t0) / 1000);
    framesIdx.updatedAt = new Date().toISOString();
    fs.writeFileSync(FRAMES_INDEX, JSON.stringify(framesIdx, null, 1));
    console.log('شاهد: ' + Math.round(watched) + ' ثانية فيديو · ' + (framesIdx.frames || 0) + ' إطار في المكتبة · التشغيل أخد ' + framesIdx.lastRunSeconds + ' ثانية');
  }
  writeIndex(idx);
  console.log('\nخلص: ' + added + ' جديدة · ' + skipped + ' اتشالت (مكرر/وحش) · المكتبة فيها ' + idx.items.length + ' صورة');
  if (!added) process.exitCode = 0;
}

run().catch((e) => { console.error(e); process.exit(1); });
