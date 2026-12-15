// Where Billa's offers are on a page, found from their price tags rather than their names.
//
// Every Billa offer has the same tag: a red label with the discount ("-38%") on top of a white box
// with the price in red. The label is easy to find by colour, even where the product name is printed
// on a photo and OCR can't read it. Per tag we read the discount (Tesseract reads it reliably) and cut
// the price into single digit shapes. Billa's price font (heavy, condensed, raised cents) defeats
// Tesseract for some digits, so `applyTags` learns the digits from the leaflet itself: tags whose
// discount and readable digits fit exactly one offer in Billa's text list teach what each digit looks
// like, and those shapes then read every price. Tags are matched to the text list's offers by price,
// discount and leaflet order.
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import Tesseract from "tesseract.js";
import sharp from "sharp";
import { growUp } from "./pdf-products.js";

const SCAN = 400; // width the page is scanned at to find labels; plenty for shapes ~40 px wide
const isRed = (r, g, b) => r > 170 && g < 70 && b < 80;
const isLight = (r, g, b) => Math.min(r, g, b) > 205;
const round = (b) => b.map((v) => Math.round(v * 10) / 10);

/** Red discount labels and the white price boxes under them, in page percent. */
export async function findTags(file) {
  const { data, info } = await sharp(file).resize({ width: SCAN }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const px = (x, y) => {
    const i = (y * W + x) * 3;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const red = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) red[i] = isRed(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]) ? 1 : 0;

  const tags = [];
  for (const [x0, y0, x1, y1, count] of components(red, W, H)) {
    const w = x1 - x0;
    const h = y1 - y0;
    // A label is 8–25% of the page wide, wider than tall and mostly solid red (white digits in it).
    // Red photos (tomatoes, packaging) are irregular, so they fail the fill test.
    if (w < W * 0.08 || w > W * 0.25 || h < W * 0.03 || h >= w || count / (w * h) < 0.55) continue;
    // The price box: rows under the label that are white with red digits, across the label's width.
    let bottom = y1;
    let gap = 0;
    for (let y = y1; y < H && y < y1 + w * 1.6; y++) {
      let light = 0;
      let digits = 0;
      for (let x = x0; x < x1; x++) {
        const c = px(x, y);
        if (isLight(...c)) light++;
        else if (isRed(...c)) digits++;
      }
      if (light / w > 0.15 && (light + digits) / w > 0.5) {
        bottom = y + 1;
        gap = 0;
      } else if (++gap > 3) break;
    }
    if (bottom - y1 < w * 0.3) continue; // no price box under it: a red badge of some other kind
    const pc = (v, of) => (v / of) * 100;
    tags.push({ label: [pc(x0, W), pc(y0, H), pc(x1, W), pc(y1, H)], price: [pc(x0, W), pc(y1, H), pc(x1, W), pc(bottom, H)] });
  }
  return [...tags, ...plainPrices(red, px, W, H, tags)];
}

/**
 * Prices without a red label (offers with no discount: own brands, non-food, "Сега в Billa"):
 * big red digits with raised cents, on white all around them. `label` is null for these.
 */
function plainPrices(red, px, W, H, labelled) {
  const pieces = components(red, W, H).filter((c) => c[4] > 8);
  // Whole-euro digits: tall, condensed, fairly solid red glyphs.
  const digits = pieces
    .filter(([x0, y0, x1, y1, n]) => {
      const [w, h] = [x1 - x0, y1 - y0];
      return h >= W * 0.035 && h <= W * 0.13 && w <= h * 0.9 && w >= h * 0.2 && n / (w * h) > 0.3;
    })
    .sort((a, b) => a[0] - b[0]);
  const grow = (box, c) => [Math.min(box[0], c[0]), Math.min(box[1], c[1]), Math.max(box[2], c[2]), Math.max(box[3], c[3])];
  const pc = (b) => [(b[0] / W) * 100, (b[1] / H) * 100, (b[2] / W) * 100, (b[3] / H) * 100];
  const used = new Set();
  const out = [];
  for (const d of digits) {
    if (used.has(d)) continue;
    used.add(d);
    const h = d[3] - d[1];
    let box = d.slice(0, 4);
    // More euro digits of the same size right next to it.
    for (const o of digits)
      if (!used.has(o) && o[0] >= box[0] && o[0] - box[2] < h * 0.3 && Math.abs(o[1] - box[1]) < h * 0.2 && Math.abs(o[3] - box[3]) < h * 0.2) {
        box = grow(box, o);
        used.add(o);
      }
    // The raised cents and "€": smaller pieces right after, near the top.
    const euroRight = box[2];
    for (const o of pieces) {
      const oh = o[3] - o[1];
      if (o[0] >= euroRight - 2 && o[0] - box[2] < h * 0.4 && oh < h * 0.75 && oh > h * 0.2 && o[1] >= box[1] - h * 0.15 && o[1] < box[1] + h * 0.3) box = grow(box, o);
    }
    if (box[2] - euroRight < h * 0.3) continue; // no cents: not a price
    // The price box: white all around the digits.
    const m = Math.round(h * 0.25);
    let ring = 0;
    let light = 0;
    for (let y = Math.max(0, box[1] - m); y < Math.min(H, box[3] + m); y++)
      for (let x = Math.max(0, box[0] - m); x < Math.min(W, box[2] + m); x++) {
        if (x >= box[0] && x < box[2] && y >= box[1] && y < box[3]) continue;
        ring++;
        if (isLight(...px(x, y))) light++;
      }
    if (!ring || light / ring < 0.6) continue;
    const price = pc([box[0] - m, box[1] - m, box[2] + m, box[3] + m]);
    if (labelled.some((t) => overlaps(t.price, price) || overlaps(t.label, price))) continue;
    out.push({ label: null, price: price.map((v) => Math.max(0, Math.min(100, v))) });
  }
  return out;
}

/** Connected pieces of a 0/1 mask: [x0, y0, x1, y1, pixels] with exclusive x1, y1. */
function components(ink, W, H) {
  const seen = new Uint8Array(W * H);
  const out = [];
  for (let s = 0; s < W * H; s++) {
    if (!ink[s] || seen[s]) continue;
    let [x0, y0, x1, y1, n] = [W, H, 0, 0, 0];
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const j = stack.pop();
      const x = j % W;
      const y = (j - x) / W;
      n++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      for (const k of [x > 0 ? j - 1 : -1, x < W - 1 ? j + 1 : -1, j - W, j + W])
        if (k >= 0 && k < W * H && ink[k] && !seen[k]) {
          seen[k] = 1;
          stack.push(k);
        }
    }
    out.push([x0, y0, x1 + 1, y1 + 1, n]);
  }
  return out;
}

// Language data from the npm package, as in billa-ocr.js.
async function langFolder(cachePath) {
  const dir = path.join(cachePath, "4.0.0_best_int");
  await fs.mkdir(dir, { recursive: true });
  const require = createRequire(import.meta.url);
  const src = path.join(path.dirname(require.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int", "eng.traineddata.gz");
  await fs.copyFile(src, path.join(dir, "eng.traineddata.gz"));
  return dir;
}

/** A Tesseract worker for the digits on labels and prices. */
export async function createDigitOcr(cachePath) {
  const worker = await Tesseract.createWorker(["eng"], 1, { cachePath, langPath: await langFolder(cachePath) });
  await worker.setParameters({ user_defined_dpi: "300" }); // stops Tesseract guessing from the tiny crops
  return worker;
}

const SCALE = 3; // the page area is enlarged before reading: small digits read far better
const GW = 12; // digit shapes are compared at GW × GH
const GH = 20;

/** A box of the page as a 0/1 mask of the pixels `keep` accepts. */
async function mask(file, meta, box, keep) {
  const [x0, y0, x1, y1] = box;
  const left = Math.max(0, Math.floor((x0 / 100) * meta.width));
  const top = Math.max(0, Math.floor((y0 / 100) * meta.height));
  const width = Math.max(1, Math.min(meta.width - left, Math.ceil(((x1 - x0) / 100) * meta.width)));
  const height = Math.max(1, Math.min(meta.height - top, Math.ceil(((y1 - y0) / 100) * meta.height)));
  const { data, info } = await sharp(file).extract({ left, top, width, height }).resize({ width: width * SCALE }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const ink = new Uint8Array(info.width * info.height);
  for (let i = 0, j = 0; j < ink.length; i += 3, j++) ink[j] = keep(data[i], data[i + 1], data[i + 2]) ? 1 : 0;
  return { w: info.width, h: info.height, ink };
}

/** PNG of a box of a mask, black on white, optionally `height` px tall, with the margin Tesseract needs. */
function png(m, [x0, y0, x1, y1], height) {
  const w = x1 - x0;
  const h = y1 - y0;
  const out = Buffer.alloc(w * h, 255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m.ink[(y0 + y) * m.w + x0 + x]) out[y * w + x] = 0;
  let img = sharp(out, { raw: { width: w, height: h, channels: 1 } });
  if (height) img = img.resize({ height });
  return img.extend({ top: 14, bottom: 14, left: 14, right: 14, background: "#ffffff" }).png().toBuffer();
}

/** A digit's shape: its box scaled to GH rows tall, centred in GW columns, as a "0"/"1" string. */
function shape(m, [x0, y0, x1, y1]) {
  const w = x1 - x0;
  const h = y1 - y0;
  const scale = GH / h;
  let out = "";
  for (let gy = 0; gy < GH; gy++)
    for (let gx = 0; gx < GW; gx++) {
      // The source pixel under the centre of this cell (aspect ratio kept, centred).
      const sx = Math.floor(x0 + w / 2 + (gx + 0.5 - GW / 2) / scale);
      const sy = Math.floor(y0 + (gy + 0.5) / scale);
      out += sx >= x0 && sx < x1 && m.ink[sy * m.w + sx] ? "1" : "0";
    }
  return out;
}

/** Splits a run of glyphs into single digits at empty columns; too-wide pieces are cut at the thinnest column. */
function splitDigits(m, [x0, y0, x1, y1]) {
  const ink = (x) => {
    let n = 0;
    for (let y = y0; y < y1; y++) n += m.ink[y * m.w + x];
    return n;
  };
  const runs = [];
  let start = -1;
  for (let x = x0; x <= x1; x++) {
    const has = x < x1 && ink(x) > 0;
    if (has && start < 0) start = x;
    if (!has && start >= 0) {
      runs.push([start, x]);
      start = -1;
    }
  }
  const out = [];
  for (const [a, b] of runs) {
    // Condensed digits are about half as wide as tall; two touching digits are wider than 0.8.
    if (b - a > (y1 - y0) * 0.8) {
      let cut = a + Math.round((b - a) / 2);
      let least = Infinity;
      for (let x = a + Math.round((b - a) * 0.3); x < a + (b - a) * 0.7; x++) if (ink(x) < least) [least, cut] = [ink(x), x];
      out.push([a, cut], [cut, b]);
    } else if (b - a >= 4) out.push([a, b]); // thinner slivers are specks, not digits
  }
  // Each digit's own ink height.
  return out.map(([a, b]) => {
    let top = y1;
    let bottom = y0;
    for (let y = y0; y < y1; y++)
      for (let x = a; x < b; x++)
        if (m.ink[y * m.w + x]) {
          if (y < top) top = y;
          if (y >= bottom) bottom = y + 1;
        }
    return [a, top, b, bottom];
  });
}

/**
 * The digits of the price in a tag's price box: { euros: [digit], cents: [digit] } where each digit
 * is { shape, guess } (guess = Tesseract's reading of that digit alone, or "?").
 * Billa prints big whole euros, then raised smaller cents, then "€" ("0,⁵⁹€"). Glyphs are told
 * apart by size: the tallest are the euros; the shorter ones right of them at the top are the cents
 * (the old price is lower down, and dark, so the red-only mask has already dropped it).
 */
async function priceDigits(worker, m) {
  // Digits sit inside the box; red that touches its sides is a banner ("СУПЕР ЦЕНА") or the page
  // background around a tag on a red page. Lines and specks are not digits either.
  const glyphs = components(m.ink, m.w, m.h).filter(
    ([x0, y0, x1, y1, n]) => x0 > 0 && x1 < m.w && y1 - y0 > m.h * 0.08 && x1 - x0 < (y1 - y0) * 2.5 && n > 30,
  );
  if (!glyphs.length) return null;
  const tall = Math.max(...glyphs.map((g) => g[3] - g[1]));
  const big = glyphs.filter((g) => g[3] - g[1] > tall * 0.75);
  const top = Math.min(...big.map((g) => g[1]));
  const right = Math.max(...big.map((g) => g[2]));
  const euroBox = [Math.min(...big.map((g) => g[0])), top, right, Math.max(...big.map((g) => g[3]))];
  const small = glyphs.filter((g) => g[0] >= right - 2 && g[3] - g[1] <= tall * 0.75 && g[1] < top + tall * 0.25);
  if (!small.length) return null;
  const centBox = [Math.min(...small.map((g) => g[0])), Math.min(...small.map((g) => g[1])), Math.max(...small.map((g) => g[2])), Math.max(...small.map((g) => g[3]))];
  const euros = splitDigits(m, euroBox);
  const cents = splitDigits(m, centBox).slice(0, 2); // what follows is "€"
  if (!euros.length || euros.length > 3 || cents.length !== 2) return null;
  await worker.setParameters({ tessedit_char_whitelist: "0123456789", tessedit_pageseg_mode: "10" });
  const read = async (box) => ({
    shape: shape(m, box),
    guess: (await worker.recognize(await png(m, box, 32))).data.text.replace(/\D/g, "").slice(0, 1) || "?",
  });
  const out = { euros: [], cents: [] };
  for (const box of euros) out.euros.push(await read(box));
  for (const box of cents) out.cents.push(await read(box));
  return out;
}

/**
 * One page's tags: [{ label, price, discount: "-38%" | null, digits: { euros, cents } | null }].
 * Raw readings only (cacheable); `applyTags` turns them into prices and offers.
 */
export async function readTags(worker, file) {
  const tags = await findTags(file);
  if (!tags.length) return [];
  const meta = await sharp(file).metadata();
  for (const tag of tags) {
    tag.discount = null;
    if (tag.label) {
      const label = await mask(file, meta, tag.label, (r, g, b) => Math.min(r, g, b) > 170);
      await worker.setParameters({ tessedit_char_whitelist: "0123456789%-", tessedit_pageseg_mode: "11" });
      const pct = (await worker.recognize(await png(label, [0, 0, label.w, label.h]))).data.text.replace(/\D/g, "");
      if (/^\d{1,2}$/.test(pct) && Number(pct) > 0) tag.discount = `-${pct}%`;
    }
    // Red digits only: the crossed-out old price under the price is dark grey.
    const price = await mask(file, meta, tag.price, (r, g, b) => r > 140 && g < 110 && b < 110);
    tag.digits = await priceDigits(worker, price);
    if (tag.label) tag.label = round(tag.label);
    tag.price = round(tag.price);
  }
  return tags;
}

// ---------- reading prices and matching tags to offers ----------

/**
 * The OCR text of the name printed next to each tag, as `tag.text` (one list of tags and one of
 * OCR lines per page). Billa prints the name to the left of the price box, ending at about its
 * bottom ("СЕГА В BILLA" ribbon included).
 */
export function addNameText(tagsPerPage, linesPerPage) {
  tagsPerPage.forEach((tags, page) => {
    for (const t of tags || []) {
      const [x0, y0, , y1] = t.price;
      const near = (linesPerPage[page] || []).filter((l) => l.box[0] >= x0 - 34 && l.box[0] < x0 - 1 && l.box[1] >= y0 - 2 && l.box[1] < y1 + 6);
      t.text = near.map((l) => l.str).join(" ") || null;
    }
  });
}

const digitsOfPrice = (price) => price.toFixed(2).replace(".", "");
const diff = (a, b) => {
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
};

/**
 * Learns digit shapes from tags whose discount and Tesseract's digits fit one price; { digit: [shape] }.
 * One digit may disagree: Tesseract reads this font's 7 as 1, so no 7 would ever be learnt otherwise.
 */
function learnDigits(tags, offers) {
  const samples = {};
  for (const t of tags) {
    if (!t.digits || !t.discount) continue;
    const read = [...t.digits.euros, ...t.digits.cents];
    const fits = offers.filter((o) => {
      const p = digitsOfPrice(o.price);
      if (o.discount !== t.discount || p.length !== read.length) return false;
      const known = read.filter((d) => d.guess !== "?").length;
      const wrong = read.filter((d, i) => d.guess !== "?" && d.guess !== p[i]);
      // At least two digits read, and the only mistake allowed is a 7 read as 1.
      return known >= 2 && wrong.every((d) => d.guess === "1" && p[read.indexOf(d)] === "7") && wrong.length <= 1;
    });
    // Different offers may share discount and price: fine, the digits are the same.
    if (!fits.length || new Set(fits.map((o) => o.price)).size !== 1) continue;
    const truth = digitsOfPrice(fits[0].price);
    read.forEach((d, i) => (samples[truth[i]] ??= []).push(d.shape));
  }
  return samples;
}

/** Reads a digit by its closest learnt shape, or Tesseract's guess when no learnt shape is close. */
function readDigit(d, samples) {
  let best = null;
  let bestD = Infinity;
  for (const [digit, shapes] of Object.entries(samples))
    for (const s of shapes) {
      const dist = diff(d.shape, s);
      if (dist < bestD) [best, bestD] = [digit, dist];
    }
  return best != null && bestD < GW * GH * 0.25 ? best : d.guess;
}

/**
 * Drops learnt shapes that look like another digit: most of their 7 closest shapes are nearly the
 * same and learnt as a different digit. Such a shape came from a tag whose discount and a digit or
 * two happened to fit the wrong offer (a 4,69 € tag learnt as 1,09 €), and would misread every
 * such digit after.
 */
function dropMislearnt(samples) {
  const all = Object.entries(samples).flatMap(([digit, shapes]) => shapes.map((shape) => ({ digit, shape })));
  const bad = new Set();
  for (const s of all) {
    const closest = all
      .filter((o) => o !== s)
      .map((o) => [diff(o.shape, s.shape), o.digit])
      .sort((a, b) => a[0] - b[0])
      .slice(0, 7);
    // Only near-identical shapes count: a digit seen a few times has other digits as its closest
    // shapes too, but not this close.
    const same = closest.filter(([dist, digit]) => digit !== s.digit && dist < GW * GH * 0.06);
    if (same.length >= 5) bad.add(s);
  }
  for (const s of bad) samples[s.digit].splice(samples[s.digit].indexOf(s.shape), 1);
}

/** Fills in `amount` (the price) on every tag that has readable digits. */
export function readPrices(tags, offers) {
  const samples = learnDigits(tags, offers);
  dropMislearnt(samples);
  const read = (t) => {
    const text = `${t.digits.euros.map((d) => readDigit(d, samples)).join("")}.${t.digits.cents.map((d) => readDigit(d, samples)).join("")}`;
    return /^\d+\.\d\d$/.test(text) ? Number(text) : null;
  };
  // Second round: a tag whose price, read with the shapes learnt so far, belongs to an offer with
  // its discount teaches its digits too. That fills in digits the first round saw only a few times.
  const learnt = new Set();
  for (let round = 0; round < 3; round++) {
    let more = 0;
    for (const t of tags) {
      if (!t.digits || !t.discount || learnt.has(t)) continue;
      const amount = read(t);
      if (amount == null || !offers.some((o) => o.discount === t.discount && Math.abs(o.price - amount) < 0.005)) continue;
      const truth = digitsOfPrice(amount);
      [...t.digits.euros, ...t.digits.cents].forEach((d, i) => (samples[truth[i]] ??= []).push(d.shape));
      learnt.add(t);
      more++;
    }
    if (!more) break;
  }
  dropMislearnt(samples);
  for (const t of tags) if (t.digits) t.amount = read(t);
  return Object.keys(samples).length;
}

/**
 * Adds the tags' offers to the products of each page (one list per page, leaflet order), from the
 * offers of Billa's text version (leaflet order) and `offerOf` (offer index -> { product, page }
 * for products the name OCR already matched). Matched products' tap areas grow to take in their
 * tag; tags the name OCR missed become new products; unpriced OCR guesses that sit in a new
 * product's tap area are dropped (the same offer with an unreadable name).
 * Returns the number of products added.
 */
export function applyTags(perPage, tagsPerPage, offers, offerOf, nameScore = null) {
  const all = tagsPerPage.flatMap((tags, page) => (tags || []).map((t) => ({ ...t, page })));
  readPrices(all, offers);
  // Leaflet order: page n's offers come after earlier pages' offers.
  const bound = (page, dir) => {
    for (let k = page + dir; k >= 0 && k < perPage.length; k += dir) {
      const idx = [...offerOf].filter(([, v]) => v.page === k).map(([i]) => i);
      if (idx.length) return dir < 0 ? Math.min(...idx) : Math.max(...idx);
    }
    return dir < 0 ? 0 : offers.length - 1;
  };
  // A tag's red label is its discount, so the offer must have that same discount. (Offers without
  // one, like "Сега в Billa" products, have no red label; a misread price must not land on them.)
  const fits = (t, o) => Math.abs(o.price - t.amount) < 0.005 && (!t.discount || o.discount === t.discount);

  let added = 0;
  const fresh = [];
  // Pass 1: tags that fit one offer in the whole leaflet; pass 2: one offer within the page's window.
  // Pass 2 repeats: each tag it places takes an offer out of the running for the others.
  for (let pass = 1, progress = true; pass === 1 || progress; pass++) {
    progress = false;
    for (const t of all) {
      if (t.done || t.amount == null) continue;
      // A plain price has no discount to confirm it, so a misread digit could fit an offer
      // anywhere in the leaflet: only look near its page.
      if (pass === 1 && !t.label) continue;
      const [from, to] = pass === 1 ? [0, offers.length - 1] : [bound(t.page, -1), bound(t.page, 1)];
      let cands = [];
      for (let i = from; i <= to; i++) {
        const owner = offerOf.get(i);
        // An offer that has its tag already, or that sits on another page, is out.
        if (fits(t, offers[i]) && (!owner || (owner.page === t.page && !owner.product.tagged && beside(owner.product, t)))) cands.push(i);
      }
      // Several offers with this price (0,99 € party items): the one named next to the tag.
      if (new Set(cands.map((i) => offers[i].full)).size > 1 && t.text && nameScore) {
        const scored = cands.map((i) => ({ i, s: nameScore(t.text, offers[i]) })).sort((a, b) => b.s - a.s);
        const runnerUp = scored.find((c) => offers[c.i].full !== offers[scored[0].i].full);
        if (scored[0].s >= 0.5 && scored[0].s - (runnerUp?.s ?? 0) >= 0.25) cands = cands.filter((i) => offers[i].full === offers[scored[0].i].full);
      }
      // The same offer listed twice (the text version repeats some) still means one product.
      if (new Set(cands.map((i) => offers[i].full)).size !== 1) continue;
      const i = cands.find((k) => offerOf.has(k)) ?? cands[0];
      t.done = true;
      progress = true;
      const owner = offerOf.get(i);
      if (owner) {
        // The name OCR found this offer already: its tap area now takes in the tag too.
        if (owner.product.tagged) continue; // two tags for one offer: keep the first
        owner.product.box = round(union(owner.product.box, t.label, t.price));
        owner.product.core = round(union(owner.product.core || owner.product.box, t.label, t.price));
        owner.product.tagged = true;
        continue;
      }
      const o = offers[i];
      const product = {
        name: o.name.charAt(0).toUpperCase() + o.name.slice(1),
        brand: null,
        quantity: o.quantity,
        description: o.description,
        price: o.price,
        oldPrice: o.oldPrice,
        discount: o.discount,
        note: o.note,
        exact: true,
        tagged: true,
      };
      (perPage[t.page] ||= []).push(product);
      offerOf.set(i, { product, page: t.page });
      fresh.push({ product, tag: union(t.label, t.price), page: t.page });
      added++;
    }
  }

  // Tap areas for new products: the tag, the name to its left and the photo above it.
  for (const { product, tag, page } of fresh) {
    const tags = (tagsPerPage[page] || []).map((t) => union(t.label, t.price)).filter((o) => o.join() !== tag.join());
    // Up to a third of the page to the left, stopping at the next tag on that row.
    const lefts = tags.filter((o) => o[2] <= tag[0] && o[1] < tag[3] && o[3] > tag[1]).map((o) => o[2] + 0.5);
    const box = [Math.max(0, tag[2] - 33, ...lefts), tag[1], Math.min(100, tag[2] + 1), Math.min(100, tag[3] + 1)];
    const others = perPage[page].filter((o) => o !== product && o.box).map((o) => o.core || o.box);
    product.box = growUp(box, [...others, ...tags]);
    product.core = round(tag);
  }
  for (let page = 0; page < perPage.length; page++) {
    const list = perPage[page];
    if (!list) continue;
    // Unpriced OCR guesses whose name overlaps a tagged product's tap area were that product with
    // a name OCR couldn't read.
    perPage[page] = list
      .filter((p) => p.price != null || !list.some((q) => q !== p && q.price != null && q.tagged && overlaps(p.core || p.box, q.box)))
      .map(({ tagged, ...p }) => p);
  }
  return added;
}

// A tag belongs to a name found by OCR only when it is printed next to it: the price box is right
// of the name (within about a column) and its bottom is level with the name's.
const beside = (product, t) => {
  const name = product.core || product.box;
  return t.price[0] > name[0] - 3 && t.price[0] < name[0] + 40 && Math.abs(t.price[3] - name[3]) < 12;
};
const union = (...all) => {
  const boxes = all.filter(Boolean); // plain prices have no label
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
};
const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
