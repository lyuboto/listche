// The offers of every current leaflet, loaded from the published site (or a local public/data folder),
// with search, unit prices and links back to the app.
import fs from "node:fs/promises";
import path from "node:path";

export const SITE = (process.env.LISTCHE_SITE || "https://lyuboto.github.io/listche/").replace(/\/?$/, "/");
// LISTCHE_DATA: a URL or a local folder holding index.json and b/<id>.json. Default: the published site.
const DATA = process.env.LISTCHE_DATA || `${SITE}data/`;
const REMOTE = /^https?:\/\//.test(DATA);
const TTL = 15 * 60 * 1000; // the site refreshes twice a day; 15 minutes keeps the server current enough

export const STORE_NAMES = { lidl: "Lidl", kaufland: "Kaufland", billa: "Billa" };

/** Today's date in Sofia, as YYYY-MM-DD (leaflets run by local dates). */
export const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Sofia" }).format(new Date());

async function load(rel, as = "json") {
  if (REMOTE) {
    const res = await fetch(new URL(rel, DATA.replace(/\/?$/, "/")));
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${rel}`);
    return as === "json" ? res.json() : Buffer.from(await res.arrayBuffer());
  }
  const buf = await fs.readFile(path.resolve(DATA, rel));
  return as === "json" ? JSON.parse(buf.toString("utf8")) : buf;
}

/** A page image (path as stored in the data, e.g. "data/img/<id>/3.jpg"). */
export async function loadImage(img) {
  const rel = img.replace(/^data\//, "");
  if (REMOTE) return load(rel, "buffer");
  return fs.readFile(path.resolve(DATA, rel));
}

let cache = null; // { at, catalog }
let pending = null;

export async function getCatalog() {
  if (cache && Date.now() - cache.at < TTL) return cache.catalog;
  pending ??= build()
    .then((catalog) => {
      cache = { at: Date.now(), catalog };
      return catalog;
    })
    .catch((err) => {
      if (cache) return cache.catalog; // keep serving the last good data if the site is unreachable
      throw err;
    })
    .finally(() => (pending = null));
  return pending;
}

async function build() {
  const now = today();
  const index = (await load("index.json")).filter((b) => !b.end || b.end >= now);
  const brochures = [];
  const offers = [];
  const files = await Promise.all(index.map((b) => load(`b/${b.id}.json`).catch(() => null)));
  index.forEach((entry, bi) => {
    const b = files[bi];
    if (!b) return;
    const brochure = {
      id: b.id,
      store: b.store,
      storeName: STORE_NAMES[b.store] || b.store,
      title: b.title,
      start: b.start,
      end: b.end,
      status: b.start && b.start > now ? "upcoming" : "active",
      pages: b.pages.length,
      ocr: Boolean(b.ocr),
      link: `${SITE}#/b/${encodeURIComponent(b.id)}`,
      pageData: b.pages,
      offerCount: 0,
    };
    brochures.push(brochure);
    for (const page of b.pages) {
      (page.products || []).forEach((p, i) => {
        offers.push(makeOffer(brochure, page, p, i));
        brochure.offerCount++;
      });
      // Billa offers known from the text version but not found on the page: page is approximate.
      (page.more || []).forEach((p, i) => {
        const o = makeOffer(brochure, page, p, `m${i}`);
        if (p.pages) o.pages = p.pages;
        offers.push(o);
        brochure.offerCount++;
      });
    }
  });
  const byId = new Map(offers.map((o) => [o.id, o]));
  return { brochures, offers, byId, loadedAt: new Date().toISOString(), source: DATA };
}

function makeOffer(brochure, page, p, i) {
  const discount = parseDiscount(p.discount) ?? (p.price && p.oldPrice > p.price ? Math.round((1 - p.price / p.oldPrice) * 100) : null);
  const unit = unitPrice(p);
  const o = {
    id: `${brochure.id}~${page.n}~${i}`,
    store: brochure.store,
    name: clean(p.name),
    brand: cleanBrand(p.brand),
    quantity: clean(p.quantity),
    description: cleanDescription(p.description),
    price: p.price ?? null,
    oldPrice: p.oldPrice ?? null,
    discountPercent: discount,
    unitPrice: unit,
    validFrom: brochure.start,
    validTo: brochure.end,
    status: brochure.status,
    // Billa offers without a price come only from OCR of the picture: the name is a guess.
    approximate: brochure.ocr && p.price == null,
    brochureId: brochure.id,
    brochureTitle: brochure.title,
    page: page.n,
    link: `${SITE}#/b/${encodeURIComponent(brochure.id)}/${page.n}`,
    _img: page.img,
    _box: p.box,
  };
  o._words = {
    name: words(o.name),
    brand: words(o.brand),
    other: words(`${o.quantity || ""} ${o.description || ""}`),
  };
  return o;
}

const clean = (s) => (s ? String(s).replace(/\s+/g, " ").trim() || null : null);
// Brands are sometimes repeated in the PDF text ("ROOMBA ROOMBA IROBOT IROBOT").
const cleanBrand = (s) => clean(s && [...new Set(String(s).split(/\s+/))].join(" "));

// Lidl descriptions carry article numbers and garbled warranty badges; keep the readable part.
function cleanDescription(s) {
  if (!s) return null;
  const parts = String(s)
    .split(/,\s*/)
    .filter((x) => !/^№\s*\d+/.test(x) && !/^-?\d+\s*[%﹪]$/.test(x) && !/^[А-ЯA-Z.]{1,3}$/.test(x) && !/ГАРАНЦ|ЯИЦ|НАРАГ/.test(x));
  return clean(parts.join(", "));
}

function parseDiscount(s) {
  const m = s && String(s).match(/(\d+)\s*[%﹪]/);
  return m ? Number(m[1]) : null;
}

const NUM = (s) => Number(String(s).replace(",", "."));
const UNITS = { g: ["kg", 0.001], г: ["kg", 0.001], гр: ["kg", 0.001], kg: ["kg", 1], кг: ["kg", 1], ml: ["l", 0.001], мл: ["l", 0.001], l: ["l", 1], л: ["l", 1] };
const LIMIT = /(?:до\s*)?\d+(?:[.,]\d+)?\s*(?:кг|kg|бр\.?)\s*на покупка/giu;
const QTY = /(?:(\d+)\s*[xх×]\s*)?(\d+(?:[.,]\d+)?)(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?\s*(kg|кг|гр|g|г|ml|мл|l|л)(?![\p{L}])/iu;

/** Price per kg or per litre, when the pack size is known (ranges like "80-100 г" use the smaller size). */
export function unitPrice(p) {
  if (p.price == null) return null;
  // Lidl "Цена за kg" with no amount after it: the price itself is per kg; "≈ 1.2 kg/опаковка" is only
  // the rough pack weight. ("Цена за 1 kg – 1.40 €" is a printed unit price and is handled below.)
  if (/цена за kg(?!\s*[–-]?\s*\d)/i.test(p.description || "")) return { value: p.price, per: "kg" };
  // Kaufland purchase limits ("до 5 кг на покупка") are not the pack size; neither is a quantity read from one.
  const limited = /на покупка/i.test(`${p.name || ""} ${p.quantity || ""}`);
  const text = `${limited ? "" : p.quantity || ""} ${p.description || ""}`.replace(LIMIT, " ");
  // Kaufland prints "кг" on its own after loose products ("Банани кг"): sold by weight.
  if (limited || /(?:^|\s)кг(?:\s|$)/i.test(p.name || "")) {
    if (!text.match(QTY)) return { value: p.price, per: "kg" };
  }
  const m = /^\s*до\s/i.test(p.quantity || "") ? null : text.match(QTY); // "до 250 г" is a capacity, not the pack
  if (m) {
    const [unit, factor] = UNITS[m[3].toLowerCase()];
    const amount = (m[1] ? Number(m[1]) : 1) * NUM(m[2]) * factor;
    if (amount > 0) return { value: round(p.price / amount), per: unit, approximate: /[-–]/.test(m[0]) || undefined };
  }
  // Sold by weight: "кг", "За 1 кг", "цена за 1 kg" with no pack size.
  if (/(?:^|[\s,])(?:за\s*)?1?\s*(кг|kg)(?![\p{L}])/iu.test(text) && !/цена за 1 kg/i.test(text)) return { value: p.price, per: "kg" };
  return null;
}

const round = (n) => Math.round(n * 100) / 100;

// ---------- search ----------

const LAT2CYR = [["sht", "щ"], ["zh", "ж"], ["ch", "ч"], ["sh", "ш"], ["yu", "ю"], ["ya", "я"], ["ts", "ц"], ["a", "а"], ["b", "б"], ["v", "в"], ["g", "г"], ["d", "д"], ["e", "е"], ["z", "з"], ["i", "и"], ["y", "й"], ["k", "к"], ["l", "л"], ["m", "м"], ["n", "н"], ["o", "о"], ["p", "п"], ["r", "р"], ["s", "с"], ["t", "т"], ["u", "у"], ["f", "ф"], ["h", "х"], ["c", "к"], ["w", "в"], ["q", "к"], ["x", "кс"]];
const CYR2LAT = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sht", ъ: "a", ь: "y", ю: "yu", я: "ya" };

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, (c, i, str) => (str[i - 1] === "и" && c === "̆" ? c : "")) // keep й
    .normalize("NFC");
}

function words(s) {
  return norm(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function translit(token) {
  if (/^[a-z0-9]+$/.test(token)) {
    let out = "";
    for (let i = 0; i < token.length; ) {
      const pair = LAT2CYR.find(([l]) => token.startsWith(l, i));
      if (pair) {
        out += pair[1];
        i += pair[0].length;
      } else out += token[i++];
    }
    return out;
  }
  if (/[а-я]/.test(token)) return [...token].map((c) => CYR2LAT[c] ?? c).join("");
  return null;
}

// A light stem so that "домати" finds "домат" and "сиренето" is found by "сирене".
function stem(token) {
  if (token.length >= 7) return token.slice(0, -2);
  if (token.length >= 5) return token.slice(0, -1);
  return token;
}

// [stem, full form] pairs for the token and its transliteration.
function variants(token) {
  const t = translit(token);
  return [token, t && t.length >= 3 ? t : null].filter(Boolean).map((v) => [stem(v), v]);
}

const VOWEL = /[аеиоуъюяaeiouy]/;
// A stem match counts only when the word goes on like an ending of the same word: "маслени" for "масло"
// (е for о), not "протектор" for "протеин" (к for и).
function stemHit(w, [st, full]) {
  if (!w.startsWith(st)) return false;
  const a = w[st.length];
  const b = full[st.length];
  // When the query word ends at the stem ("лук"), there is no letter to compare: the full-word rule in hit()
  // already covers its forms, so a longer word ("луканка") is a different word.
  if (b === undefined) return a === undefined;
  return a === undefined || a === b || (VOWEL.test(a) && VOWEL.test(b));
}

// 2: the word is the query word or a form of it ("масло" → "маслото"); 1: only the stem matches ("маслени").
function hit(list, token) {
  const full = [token, translit(token)].filter((v) => v && v.length >= 2);
  const stems = variants(token);
  let best = 0;
  list.forEach((w, i) => {
    const s = full.some((v) => w.startsWith(v) && w.length - v.length <= 3) ? 2 : stems.some((v) => stemHit(w, v)) ? 1 : 0;
    if (s) best = Math.max(best, s + (i === 0 ? 0.5 : 0));
  });
  return best;
}

// Offers for pets or babies should not win a search for the plain product ("мляко", "банани").
const SPECIAL = /котк|котешк|куче|кучешк|месеца|бебе|бебешк/;

/** Score an offer against a query; 0 means not every query word matched. */
export function score(offer, query, allowMissing = 0) {
  const tokens = words(query).filter((t) => t.length > 1 || /\d/.test(t));
  if (!tokens.length) return 1;
  let s = 0;
  let missing = 0;
  for (const t of tokens) {
    const n = hit(offer._words.name, t);
    if (n) s += 2 * n;
    else if (hit(offer._words.brand, t)) s += 2;
    else if (hit(offer._words.other, t)) s += 1;
    else if (++missing > allowMissing) return 0;
  }
  if (missing === tokens.length) return 0;
  if (!SPECIAL.test(norm(query)) && SPECIAL.test(offer._words.name.join(" ") + " " + offer._words.other.join(" "))) s -= 2;
  return Math.max(s, 0.1);
}

// Every query word must match; when nothing does, one word may be missing ("краве масло" finds "Немско масло").
export function search(catalog, filters) {
  const strict = searchWith(catalog, filters, 0);
  if (strict.length || words(filters.query).length < 2) return strict;
  return searchWith(catalog, filters, 1);
}

function searchWith(catalog, { query = "", stores, includeUpcoming = true, includeUnpriced = false, maxPrice, minDiscount }, allowMissing) {
  const out = [];
  for (const o of catalog.offers) {
    if (stores?.length && !stores.includes(o.store)) continue;
    if (!includeUpcoming && o.status === "upcoming") continue;
    if (!includeUnpriced && o.price == null) continue;
    if (maxPrice != null && (o.price == null || o.price > maxPrice)) continue;
    if (minDiscount != null && (o.discountPercent ?? 0) < minDiscount) continue;
    const s = score(o, query, allowMissing);
    if (s > 0) out.push({ offer: o, score: s });
  }
  return out;
}

/** The offer as returned to the client (no internal fields, no empty ones). */
export function publicOffer(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) if (!k.startsWith("_") && v != null && v !== false) out[k] = v;
  out.storeName = STORE_NAMES[o.store] || o.store;
  return out;
}

export function publicBrochure(b) {
  const { pageData, ...rest } = b;
  return rest;
}
