// Free product detection from a leaflet PDF's text layer (no AI).
//
// Leaflets from Lidl and Kaufland are real PDFs: every name and price is text with a
// position and font size, and product photos are images with a position. Per page:
//   1. big price text ("2.79€" in a large font) = one product offer (the anchor)
//   2. every other text line joins the nearest anchor -> brand, name, size, old price
//   3. every photo joins the nearest product -> tap area = text + photos
// All coordinates are percentages of the page (0,0 = top-left).
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

const PRICE = /^(\d{1,4})[.,](\d{2})\s*(€|лв\.?)?\s*\*?$/;
// "-24%" (Kaufland) or "24%" (Lidl, printed over "по-евтино"): a discount badge, never a name.
const DISCOUNT = /^[-–]?\s?\d{1,2}\s?%$/;
export const QUANTITY = /\d\s*(x\s*\d+\s*)?(g|kg|ml|l|г|гр|кг|мл|л|бр|м|см|cl)(?!\p{L})|\/\s*(опаковка|onakoвka|кг|бр|л)/iu;
const NOISE = /^(\d+ ?\+ ?\d+|безплатно|гратис|около|ценадо|на покупка|от свежата витрина|цена ?([\d.,]+ ?€? ?)?до( .*)?|от (понеделник|вторник|сряда|четвъртък|петък|събота|неделя)( .*)?|продуктите,? обозначени.*|по-евтино|(само )?с lidl plus|акция|цена|(супер|топ|ниска|мега|нова) цена|€|лв\.?|\*|ново|new|xtra|lidl plus|клас:? ?i+|%|-|\d{1,3}|xxl( .*)?|xtra( .*)?)$/i;

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const center = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const rectDist = (a, b) => Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]));
const contains = (outer, inner) => inner[0] >= outer[0] - 0.5 && inner[1] >= outer[1] - 0.5 && inner[2] <= outer[2] + 0.5 && inner[3] <= outer[3] + 0.5;
const clip = (b) => [Math.max(0, b[0]), Math.max(0, b[1]), Math.min(100, b[2]), Math.min(100, b[3])];
const round = (b) => b.map((v) => Math.round(v * 10) / 10);
const isCaps = (s) => /\p{L}/u.test(s) && s === s.toUpperCase();
// Only a pack size ("4 бр.", "2.3 kg"): printed as a badge, never a product's name.
const qtyOnly = (str) => QUANTITY.test(str) && !/\p{L}{3,}/u.test(str.replace(QUANTITY, ""));

/** Text items with page-percentage boxes and font size. Joins "2.79" + "€" pieces drawn separately. */
async function textItems(page, vp) {
  const tc = await page.getTextContent();
  const items = [];
  for (const it of tc.items) {
    // Some leaflets print "%" as the small form "﹪" (U+FE6A) or full-width "％" (U+FF05).
    const str = it.str.replace(/[﹪％]/g, "%").replace(/\s+/g, " ").replace(/[oо][nп][aа][kк][oо][вb][kк][aа]/giu, "опаковка").trim();
    if (!str) continue;
    const [, , c, d, e, f] = it.transform;
    const size = Math.hypot(c, d);
    const [x, y] = vp.convertToViewportPoint(e, f);
    const x0 = (x / vp.width) * 100;
    const y1 = (y / vp.height) * 100;
    items.push({ str, size: Math.round(size * 10) / 10, box: [x0, y1 - ((size * 0.75) / vp.height) * 100, x0 + (it.width / vp.width) * 100, y1] });
  }
  // Some PDFs draw a duplicate copy of a word in pieces ("1.3" + "9" over "1.39"): drop the pieces.
  const deduped = items.filter(
    (it) => !items.some((o) => o !== it && o.str.length > it.str.length && o.str.includes(it.str) && contains(o.box, it.box)),
  );
  // Join pieces of one line drawn separately ("Т" "ОП" "ЦЕНА", "-" "50%", "2.79" "€").
  deduped.sort((a, b) => a.box[3] - b.box[3] || a.box[0] - b.box[0]);
  const merged = [];
  for (const it of deduped) {
    const prev = merged.find((p) => {
      const gap = it.box[0] - p.box[2];
      return Math.abs(p.box[3] - it.box[3]) < 0.5 && gap > -0.5 && gap < 0.8 && Math.max(p.size, it.size) / Math.min(p.size, it.size) < 1.5;
    });
    if (prev) {
      prev.str += (it.box[0] - prev.box[2] < 0.3 && !/[€]/.test(it.str)) || /^[%€]/.test(it.str) ? it.str : ` ${it.str}`;
      prev.str = prev.str.replace(/(\d) €$/, "$1€");
      prev.box = union(prev.box, it.box);
      prev.size = Math.max(prev.size, it.size);
    } else merged.push({ ...it });
  }
  return merged;
}

/** Bounding boxes of images drawn on the page. */
async function imageBoxes(page, vp) {
  const ops = await page.getOperatorList();
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const boxes = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, ops.argsArray[i]);
    else if (fn === OPS.paintFormXObjectBegin && ops.argsArray[i]?.[0]) {
      stack.push(ctm);
      ctm = mul(ctm, ops.argsArray[i][0]);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => vp.convertToViewportPoint(ctm[0] * u + ctm[2] * v + ctm[4], ctm[1] * u + ctm[3] * v + ctm[5]));
      const xs = pts.map((p) => (p[0] / vp.width) * 100);
      const ys = pts.map((p) => (p[1] / vp.height) * 100);
      boxes.push(clip([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]));
    }
  }
  // Drop backgrounds, slivers and images nested inside another image.
  const useful = boxes.filter((b) => area(b) > 4 && area(b) < 3500);
  return useful.filter((b, i) => !useful.some((o, j) => j !== i && contains(o, b) && (area(o) > area(b) || j < i)));
}

// Lines that sit directly under each other (left- or centre-aligned) form one text block.
function textBlocks(items) {
  const blocks = [];
  for (const it of [...items].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0])) {
    const b = blocks.find((bl) => {
      const last = bl.lines[bl.lines.length - 1];
      const gap = it.box[1] - last.box[3];
      const aligned = Math.abs(it.box[0] - bl.box[0]) < 1.5 || Math.abs(center(it.box)[0] - center(last.box)[0]) < 1.5;
      return aligned && gap > -1 && gap < 1.6;
    });
    if (b) {
      b.lines.push(it);
      b.box = union(b.box, it.box);
    } else blocks.push({ lines: [it], box: it.box });
  }
  return blocks;
}

// In these leaflets the price sits to the right of or below its name, and the photo to the
// left of or above it, so links in the other direction are penalised.
const PENALTY = 12;
const blockToPrice = (block, anchor) =>
  rectDist(block.box, anchor.box) + (anchor.box[3] < block.box[1] - 0.5 ? PENALTY : 0) + (anchor.box[2] < block.box[0] - 0.5 ? PENALTY : 0);
const imageToText = (img, text) => {
  const [cx, cy] = center(img);
  return rectDist(img, text) + 0.25 * Math.hypot(cx - center(text)[0], cy - center(text)[1]) + (cx > text[2] || cy > text[3] ? PENALTY : 0);
};

function pageProducts(items, images) {
  const prices = items.filter((it) => PRICE.test(it.str));
  if (!prices.length) return [];
  // Body text size = the size most characters are printed in.
  const weights = new Map();
  for (const it of items) if (/\p{L}{3}/u.test(it.str)) weights.set(it.size, (weights.get(it.size) || 0) + it.str.length);
  const body = [...weights].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;
  // The reference size is the biggest price, unless one "hero" offer is printed far bigger than
  // every other: then the next size, or the page's normal offers would count as small print.
  const sizes = [...new Set(prices.map((p) => p.size))].sort((a, b) => b - a);
  // (Some PDFs draw the same price twice on the same spot: count places, not text items.)
  const heroes = new Set(prices.filter((p) => p.size === sizes[0]).map((p) => p.box.map(Math.round).join())).size;
  const maxPrice = heroes === 1 && sizes[1] >= body * 1.8 && sizes[0] > sizes[1] * 1.6 ? sizes[1] : sizes[0];
  // An offer's own price is printed much larger than body text and old prices.
  const anchors = prices.filter((p) => p.size >= Math.max(body * 1.8, maxPrice * 0.45));
  // A smaller "price" right next to a much bigger one is its crossed-out old price.
  for (let i = anchors.length - 1; i >= 0; i--) {
    if (anchors.some((q) => q.size > anchors[i].size * 1.4 && rectDist(q.box, anchors[i].box) < 5)) anchors.splice(i, 1);
  }
  if (!anchors.length) return [];
  const products = anchors.map((a) => ({ anchor: a, main: null, extra: [], small: [], text: a.box, images: [] }));

  // Old prices and discount badges belong to the closest big price.
  const words = [];
  for (const it of items) {
    if (anchors.includes(it) || it.box[2] - it.box[0] > 45) continue; // page-wide header/footer lines
    if (PRICE.test(it.str) || DISCOUNT.test(it.str)) {
      const best = products.reduce((a, p) => (rectDist(it.box, p.anchor.box) < rectDist(it.box, a.anchor.box) ? p : a));
      if (rectDist(it.box, best.anchor.box) < 8) best.small.push(it);
    } else if (!NOISE.test(it.str)) words.push(it);
  }

  // Each price gets one name block (greedy 1:1 on the best links), other blocks join as extras.
  const blocks = textBlocks(words);
  const pairs = [];
  for (const b of blocks) for (const p of products) pairs.push({ b, p, d: blockToPrice(b, p.anchor) });
  pairs.sort((x, y) => x.d - y.d);
  const used = new Set();
  for (const { b, p, d } of pairs) {
    if (d > 20 || p.main || used.has(b) || !b.lines.some((l) => /\p{L}{2}/u.test(l.str) && !qtyOnly(l.str))) continue;
    p.main = b;
    used.add(b);
  }
  for (const b of blocks) {
    if (used.has(b)) continue;
    const best = pairs.find((x) => x.b === b);
    if (best && best.d < 6) best.p.extra.push(b);
  }

  for (const p of products) for (const b of [p.main, ...p.extra].filter(Boolean)) p.text = union(p.text, b.box);
  for (const img of images) {
    const best = products.reduce((a, p) => (imageToText(img, p.text) < imageToText(img, a.text) ? p : a));
    // A photo far wider than the product's text usually shows several products: skip it.
    const tooWide = img[2] - img[0] > 2.2 * (best.text[2] - best.text[0]);
    if (imageToText(img, best.text) < 15 && !tooWide) best.images.push(img);
  }

  const num = (s) => Number(s.match(PRICE).slice(1, 3).join("."));
  return products
    .filter((p) => p.main)
    .map((p) => {
      const lines = p.main.lines;
      // The title is the biggest text, but not a pack-size badge printed bigger ("4 бр.", "2.3 kg").
      const named = lines.filter((l) => /\p{L}{2}/u.test(l.str) && !qtyOnly(l.str));
      const titleSize = Math.max(...(named.length ? named : lines).map((l) => l.size));
      const title = lines.filter((l) => l.size >= titleSize * 0.95 && !qtyOnly(l.str));
      const brandLines = [];
      for (const l of title) if (isCaps(l.str) && title.indexOf(l) === brandLines.length) brandLines.push(l);
      const rest = [...lines.filter((l) => !title.includes(l)), ...p.extra.flatMap((b) => b.lines)];
      const quantity = [...rest, ...title].find((l) => QUANTITY.test(l.str) && /\d/.test(l.str));
      const nameLines = title.filter((l) => !brandLines.includes(l) && l !== quantity);
      const brand = brandLines.map((l) => l.str).join(" ") || null;
      // Footnotes printed under a name start with "*" ("* Цената не включва амбалаж"): cut them off.
      // Words hyphenated across lines ("съдо-" + "миялна") are joined back.
      const name = nameLines.map((l) => l.str).join(" ").replace(/\s+\*.*$/, "").replace(/(\p{L})- (\p{Ll})/gu, "$1$2").replace(/\s+/g, " ").trim() || brand;
      const discount = p.small.find((it) => DISCOUNT.test(it.str));
      // The old price is a bigger price nearby; when a discount is printed, the one that fits it: a
      // neighbouring offer's price table ("4 части 56.19") can sit next to this offer's own old price.
      const price = num(p.anchor.str);
      const pct = discount && Number(discount.str.match(/\d+/)[0]);
      const olds = p.small.filter((it) => PRICE.test(it.str) && num(it.str) > price);
      const fits = (it) => Math.abs(Math.round((1 - price / num(it.str)) * 100) - pct) <= 2;
      const oldPrice = (pct && olds.find(fits)) || olds[0];
      let box = p.text;
      for (const img of p.images) box = union(box, img);
      return {
        name,
        brand: nameLines.length ? brand : null,
        quantity: quantity?.str ?? null,
        description: rest.filter((l) => l !== quantity).map((l) => l.str).join(", ").slice(0, 160) || null,
        price: num(p.anchor.str),
        oldPrice: oldPrice ? num(oldPrice.str) : null,
        discount: discount?.str.replace(/\s/g, "") ?? null,
        box: round(clip(box)),
        core: round(clip(p.text)), // name + price only: exact, used to decide between overlapping boxes
        noPhoto: !p.images.some((img) => area(img) > 60), // logos and badges are not product photos
      };
    })
    .filter((p) => p.name && /\p{L}{2}/u.test(p.name))
    .map(({ noPhoto, ...p }, i, all) => (noPhoto ? { ...p, box: growUp(p.box, all.filter((o, j) => j !== i).map((o) => o.box)) } : p));
}

// When no photo was found for a product (Kaufland pages are one flattened picture),
// assume it sits above the text and stretch the tap area upwards until it would touch another product.
export function growUp(box, others) {
  const [x0, y0, x1, y1] = box;
  const limit = Math.max(4, y0 - Math.min(25, Math.max(12, (y1 - y0) * 2.5)));
  let top = y0;
  while (top - 0.5 > limit) {
    const next = top - 0.5;
    if (others.some((o) => o[0] < x1 - 1 && o[2] > x0 + 1 && o[3] > next && o[1] < y1)) break;
    top = next;
  }
  return round([x0, top, x1, y1]);
}

/** Returns one product list per PDF page. */
export async function extractProducts(pdfFile) {
  const doc = await getDocument({ url: pdfFile, verbosity: 0, disableFontFace: true }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const items = await textItems(page, vp);
    pages.push(items.length ? pageProducts(items, await imageBoxes(page, vp)) : null);
    page.cleanup();
  }
  await doc.destroy();
  return pages;
}
