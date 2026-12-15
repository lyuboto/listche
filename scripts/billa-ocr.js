// Product names for leaflets that are only pictures (Billa), read with free local OCR.
//
// Billa prints every offer as a left-aligned text block: BRAND, name (bold), pack size, then
// "Цена за 1 бр. …" lines. We OCR each page twice — once keeping only white text (on red cells),
// once keeping only dark text (on pink cells) — group the lines into left-aligned blocks, and keep
// blocks that look like an offer. OCR misreads (Latin look-alikes, a wrong letter) are corrected
// against the words in this week's Lidl and Kaufland product names, which are real text.
// Prices are not read: the big price is stylised and the small "Цена за" lines are not consistent.
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import Tesseract from "tesseract.js";
import sharp from "sharp";
import { growUp, QUANTITY } from "./pdf-products.js";
import { GROCERY_WORDS } from "./words.js";

const INFO = /ц[еeo]н[аaоo]|^ц[еeoс]н|отст|omcm|o[тm]c[тm]|billa ?card|€/i;
const NOISE = /^(мултипак|супер|цена|card|с ?billa|ново|\d+ ?\+ ?\d+|-?\d+ ?%)$/i;
// Billa's pack-size font makes "г" look like "2": "250 г" is read as "2502" or "250 2".
const fixGrams = (s) => s.replace(/^(\d{2,3}) ?2$/, "$1 г");
const height = (l) => l.box[3] - l.box[1];
const isCaps = (s) => /\p{L}/u.test(s) && s === s.toUpperCase();
const letters = (s) => (s.match(/\p{L}/gu) || []).length;

// Language data comes from npm packages (installed with the project), not from a CDN during the run:
// a dropped download used to crash the whole update. tesseract.js reads all languages from one folder.
const LANGS = ["bul", "eng"];
async function langFolder(cachePath) {
  const dir = path.join(cachePath, "4.0.0_best_int");
  await fs.mkdir(dir, { recursive: true });
  const require = createRequire(import.meta.url);
  for (const lang of LANGS) {
    const src = path.join(path.dirname(require.resolve(`@tesseract.js-data/${lang}/package.json`)), "4.0.0_best_int", `${lang}.traineddata.gz`);
    await fs.copyFile(src, path.join(dir, `${lang}.traineddata.gz`));
  }
  return dir;
}

export async function createOcr(cachePath) {
  const langPath = await langFolder(cachePath);
  const worker = await Tesseract.createWorker(LANGS, 1, { cachePath, langPath });
  await worker.setParameters({ tessedit_pageseg_mode: "11" }); // sparse text: offers are scattered
  return worker;
}

/** Words used in real product names, for correcting OCR output. */
export function vocabulary(brochures) {
  const words = new Set(GROCERY_WORDS);
  for (const b of brochures)
    for (const page of b.pages)
      for (const p of page.products || [])
        for (const w of `${p.name} ${p.description || ""}`.toLowerCase().match(/\p{L}{3,}/gu) || []) words.add(w);
  return [...words];
}

/** OCR text lines of one page image: [{ str, conf, box }] with boxes in page percent. */
export async function ocrLines(worker, file) {
  const scale = 1.5; // small white text reads noticeably better enlarged
  let img = sharp(file).removeAlpha();
  if (scale !== 1) img = img.resize({ width: Math.round((await sharp(file).metadata()).width * scale) });
  const { data: px, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = info;
  const mask = (keep) => {
    const out = Buffer.alloc(W * H);
    for (let i = 0, j = 0; j < out.length; i += 3, j++) out[j] = keep(px[i], px[i + 1], px[i + 2]) ? 0 : 255;
    return sharp(out, { raw: { width: W, height: H, channels: 1 } }).png().toBuffer();
  };
  const lines = [];
  const white = 170;
  for (const keep of [(r, g, b) => Math.min(r, g, b) > white, (r, g, b) => Math.max(r, g, b) < 100]) {
    const { data } = await worker.recognize(await mask(keep), {}, { blocks: true });
    for (const block of data.blocks || [])
      for (const para of block.paragraphs)
        for (const l of para.lines) {
          const str = l.text.replace(/\s+/g, " ").trim();
          if (l.confidence < 55 || letters(str) + (str.match(/\d/g) || []).length < 2) continue;
          const { x0, y0, x1, y1 } = l.bbox;
          lines.push({ str, conf: l.confidence, box: [(x0 / W) * 100, (y0 / H) * 100, (x1 / W) * 100, (y1 / H) * 100] });
        }
  }
  return lines;
}

/** The offers on one page, from its OCR lines. */
export function linesToProducts(lines, vocab) {
  return blocksToProducts(groupBlocks(dedupe(lines.map((l) => ({ ...l, str: fixGrams(l.str), box: [...l.box] })))), vocab);
}

// The two passes can read the same line; keep the more confident reading.
function dedupe(lines) {
  lines.sort((a, b) => b.conf - a.conf);
  const kept = [];
  for (const l of lines) if (!kept.some((k) => overlap(k.box, l.box) > 0.5)) kept.push(l);
  return kept;
}
function overlap(a, b) {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1]));
}

// Lines stacked closely on top of each other, aligned on the left or (names printed left of a
// photo) on the right, form one block.
function groupBlocks(lines) {
  lines.sort((a, b) => a.box[1] - b.box[1]);
  const blocks = [];
  for (const l of lines) {
    const h = l.box[3] - l.box[1];
    const below = (b) => {
      const last = b.at(-1);
      const gap = l.box[1] - last.box[3];
      return gap > -h / 2 && gap < Math.max(h, last.box[3] - last.box[1]) * 1.3;
    };
    // Right-aligned lines must also overlap mostly, or text beside a block would join it.
    const overlapX = (a, b) => (Math.min(a[2], b[2]) - Math.max(a[0], b[0])) / Math.min(a[2] - a[0], b[2] - b[0]);
    const block =
      blocks.find((b) => below(b) && Math.abs(l.box[0] - b.at(-1).box[0]) < 1.2) ??
      blocks.find((b) => below(b) && Math.abs(l.box[2] - b.at(-1).box[2]) < 1.2 && overlapX(l.box, b.at(-1).box) > 0.5);
    if (block) block.push(l);
    else blocks.push([l]);
  }
  return blocks;
}

function blocksToProducts(blocks, vocab) {
  const products = [];
  for (const block of blocks) {
    const kind = (l) =>
      INFO.test(l.str) ? "info" : QUANTITY.test(l.str) && /\d/.test(l.str) ? "qty" : NOISE.test(l.str) || letters(l.str) < 3 ? "noise" : "text";
    const kinds = block.map(kind);
    // An offer has a pack size or "Цена за" line under its name, or at least a BRAND line followed
    // by a name in normal case. Packaging text (JACOBS / MONARCH on a jar) has neither.
    let end = kinds.findIndex((k) => k === "info" || k === "qty");
    if (end < 0) end = block.length;
    const head = block.slice(0, end).filter((_, i) => kinds[i] === "text");
    if (!head.length) continue;
    const shaped = head.length >= 2 && isCaps(head[0].str) && head.slice(1).some((l) => !isCaps(l.str));
    if (end === block.length && !shaped) continue;
    const brandLines = [];
    for (const l of head) if (isCaps(l.str) && head.indexOf(l) === brandLines.length) brandLines.push(l);
    // The name is set in a bigger bold font than the origin/description lines under it
    // ("От деликатесната витрина", "Произход - Франция").
    const rest = head.filter((l) => !brandLines.includes(l));
    const nameH = rest.length ? height(rest[0]) : 0;
    const nameLines = [];
    for (const l of rest) {
      if (height(l) < nameH * 0.75 || /^(от|om|произход|с\. |гр\. )/i.test(l.str)) break;
      nameLines.push(l);
    }
    const brand = brandLines.map((l) => l.str.replace(/^[^\p{L}\d]+/u, "")).join(" ") || null;
    const name = nameLines.length ? correct(nameLines.map((l) => l.str).join(" "), vocab) : brand;
    if (!name || letters(name) < 3) continue;
    const quantity = block.find((l, i) => kinds[i] === "qty");
    let box = block.reduce((b, l) => [Math.min(b[0], l.box[0]), Math.min(b[1], l.box[1]), Math.max(b[2], l.box[2]), Math.max(b[3], l.box[3])], [100, 100, 0, 0]);
    products.push({ name, brand: nameLines.length ? brand : null, quantity: quantity?.str ?? null, box, core: box.map((v) => Math.round(v * 10) / 10) });
  }
  // The price sits to the right of the text and the photo above it: widen each box to the
  // right (up to the next offer) and let it grow upwards like the photo-less PDF products.
  for (const p of products) {
    const right = products.filter((o) => o !== p && o.box[0] > p.box[0] + 5 && o.box[1] < p.box[3] && o.box[3] > p.box[1]).map((o) => o.box[0] - 0.5);
    p.box = [p.box[0], p.box[1], Math.max(p.box[2], Math.min(100, p.box[0] + 30, ...right)), p.box[3]];
  }
  return products.map((p, i) => ({
    name: p.name,
    brand: p.brand,
    quantity: p.quantity,
    description: null,
    price: null,
    oldPrice: null,
    discount: null,
    box: growUp(p.box, products.filter((_, j) => j !== i).map((o) => o.box)),
    core: p.core,
  }));
}

// ---------- OCR correction ----------
// Letters OCR confuses between Latin and Cyrillic in Billa's fonts (italic т looks like m, п like n).
const LOOKALIKE = { a: "а", b: "в", c: "с", d: "д", e: "е", f: "г", g: "д", h: "н", k: "к", m: "т", n: "п", o: "о", p: "р", r: "г", t: "т", u: "и", v: "ъ", x: "х", y: "у", 3: "з", 6: "б", 8: "в", 0: "о" };
const toCyrillic = (w) => [...w.toLowerCase()].map((c) => LOOKALIKE[c] ?? c).join("");

function correct(text, vocab) {
  if (!vocab.length) return text;
  // OCR sometimes splits a word in two ("бос члек"): rejoin pairs that together are a known word.
  const words = text.split(" ");
  for (let i = 0; i < words.length - 1; i++) {
    const [a, b] = [words[i], words[i + 1]];
    if (!/^\p{L}+$/u.test(a + b) || vocab.includes(a.toLowerCase()) || vocab.includes(b.toLowerCase())) continue;
    const joined = (a + b).toLowerCase();
    if (joined.length < 6) continue;
    const match = vocab.find((v) => Math.abs(v.length - joined.length) <= 1 && distance(joined, v, 2) <= 1);
    if (match) words.splice(i, 2, a[0] === a[0].toUpperCase() ? match[0].toUpperCase() + match.slice(1) : match);
  }
  text = words.join(" ");
  return text.replace(/[\p{L}\d]{3,}/gu, (word) => {
    const lower = word.toLowerCase();
    if (vocab.includes(lower)) return word;
    // Words in Latin letters or with digits in them are usually misread Cyrillic; trust real
    // Cyrillic words more and only fix a single wrong letter in longer ones.
    const isLatin = /^[a-z\d]+$/i.test(word);
    if (!isLatin && !/\d/.test(word) && word.length < 5) return word;
    const forms = isLatin ? [lower, toCyrillic(word)] : [lower];
    const limit = !isLatin && !/\d/.test(word) ? 1 : word.length >= 5 ? 2 : 1;
    let best = null;
    let bestD = limit + 1;
    for (const form of forms)
      for (const v of vocab) {
        if (Math.abs(v.length - form.length) > limit) continue;
        const d = distance(form, v, bestD);
        if (d < bestD) [best, bestD] = [v, d];
      }
    // No close match: most likely a real Latin brand or product name.
    if (!best) return word;
    return word[0] === word[0].toUpperCase() ? best[0].toUpperCase() + best.slice(1) : best;
  });
}

function distance(a, b, max) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin >= max) return max;
    prev = cur;
  }
  return prev[b.length];
}
