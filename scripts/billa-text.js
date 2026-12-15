// Exact names and prices for Billa, from the text version of the weekly leaflet that Billa
// publishes for blind and partially sighted readers (linked from billa.bg/promocii).
// It lists every offer in leaflet order but not where it sits on the page, so the OCR tap areas
// (billa-ocr.js) are matched to these offers by name, pack size and page order.
import path from "node:path";
import { CACHE, get, readJson, today, writeJson } from "./lib.js";
import { applyTags } from "./billa-tags.js";

const SITE = "https://ssbbilla.site";
// Pages that list the others: the weekly leaflet, the upcoming one (sometimes next week's text is
// there early) and, in a menu on these pages, the catalogues.
const SEEDS = [`${SITE}/catalog/sedmichna-broshura`, `${SITE}/catalog/predstoyashta-broshura`];
const LABEL = /^(Супер цена|Само с Billa Card|Само с Billa App|Сега в Billa|Ново в Billa|Кешбек оферта|И още в Billa App с Billa Card) - /i;
const MULTIPACK = /^Мултипак оферта(?: за \d+ бр\.| \d+ ?\+ ?\d+)?(?:, маркиран със синя звезда)?\s*/i;
// Where the product name ends and extra details begin.
const DETAILS = / (?=От деликатесната|От топлата|От Billa пекарна|Градините в|ЗНП|Произход -|Сорт|Лимитирана оферта|До \d+ бр\. на клиент|Продукт, маркиран|Цена за \d|1 изпиране)/;
const QTY = /((?:\d+\s*[xх+]\s*)?\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+)?\s*(?:г|кг|мл|л|бр\.?|пранета|м)|За 1 ?кг)(?![\p{L}])/iu;

const clean = (s) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const capitalise = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const euro = (s) => (s == null ? null : Number(String(s).replace(",", ".")));

/**
 * Every text page on the site that has offers: [{ url, start, end, offers }]. Fetched once per run.
 * The site doesn't always answer (CI runs have failed to load it), so every page read is kept in
 * cache/billa-text.json, and a page that can't be loaded comes from there instead. `textFailed`
 * says that the site failed and nothing was saved to take its place.
 */
let pagesPromise = null;
export let textFailed = false;
const CACHE_FILE = path.join(CACHE, "billa-text.json");

// A page that can't be loaded is said so: a silent failure looks like "no text version yet".
// `null` means it failed; a missing page (404) is just empty.
const load = (url) =>
  get(url, { retries: 5 }).catch((err) => {
    console.warn(`  Billa text version: ${err.message}${err.cause ? ` (${err.cause.code || err.cause.message})` : ""}`);
    return /HTTP 404/.test(err.message) ? "" : null;
  });

export function billaTextPages() {
  pagesPromise ??= (async () => {
    const urls = new Set(SEEDS);
    const htmls = new Map();
    let failed = false;
    for (const url of SEEDS) {
      const html = await load(url);
      htmls.set(url, html);
      for (const m of (html ?? "").matchAll(/href="(https:\/\/ssbbilla\.site\/catalog\/[a-z0-9-]+)"/gi)) urls.add(m[1]);
    }
    const pages = [];
    for (const url of urls) {
      const html = htmls.has(url) ? htmls.get(url) : await load(url);
      if (html == null) {
        failed = true;
        continue;
      }
      const page = parsePage(url, html);
      if (page) pages.push(page);
    }
    // Pages read before (still valid) fill in what this run couldn't load.
    const cached = ((await readJson(CACHE_FILE, [])) || []).filter((p) => p.end >= today());
    const key = (p) => `${p.url} ${p.end}`;
    if (failed) {
      const have = new Set(pages.map(key));
      const extra = cached.filter((p) => !have.has(key(p)));
      if (extra.length) console.warn(`  Billa text version: using ${extra.length} page(s) saved by an earlier run`);
      pages.push(...extra);
      // A leaflet that had a text version is in the saved pages, so with them a leaflet missing
      // one never had it (some catalogues don't). Without them, nothing can tell.
      textFailed = !cached.length;
    }
    const fresh = new Set(pages.map(key));
    await writeJson(CACHE_FILE, [...pages, ...cached.filter((p) => !fresh.has(key(p)))]);
    return pages;
  })();
  return pagesPromise;
}

function parsePage(url, html) {
  const valid = html.match(/Валидност:?[^<]*?(\d{2})\.(\d{2})\.[^<]*?(\d{2})\.(\d{2})\.(\d{4})/);
  const offers = [];
  for (const block of html.split('<div class="product">').slice(1)) {
    const text = clean(block.match(/class="actualProduct"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "");
    const prices = [...block.matchAll(/class="price">([^<]*)</g)].map((m) => clean(m[1]));
    const offer = parseOffer(text, prices);
    if (offer) offers.push(offer);
  }
  if (!valid || !offers.length) return null;
  const [, d1, m1, d2, m2, y] = valid;
  const y1 = Number(m1) > Number(m2) ? Number(y) - 1 : Number(y);
  return { url, start: `${y1}-${m1}-${d1}`, end: `${y}-${m2}-${d2}`, offers };
}

/**
 * Fills in exact names and prices from the text version that belongs to this leaflet, first on the
 * name OCR's products, then from the price tags (`tagsPerPage`, from billa-tags.js), which add the
 * offers whose names OCR couldn't read.
 * A weekly leaflet is matched by its dates. A catalogue has no dates on billa.bg, so every text page
 * is tried and the one that matches most of its products wins; its dates become the catalogue's.
 * Returns { matched, tagged, offers, url } or null when no text version fits.
 */
export async function applyBillaText(b, perPage, tagsPerPage = []) {
  const pages = await billaTextPages();
  const total = perPage.reduce((n, p) => n + (p?.length || 0), 0);
  let page = null;
  let offerOf = new Map();
  let matched = 0;
  if (!b.catalogue) {
    page = pages.find((p) => p.end === b.end && (!b.start || p.start === b.start));
    if (!page) return null;
    matched = applyOffers(perPage, page.offers, offerOf);
  } else {
    let best = null;
    for (const p of pages) {
      if (p.end < today()) continue;
      const trial = structuredClone(perPage);
      const map = new Map();
      const n = applyOffers(trial, p.offers, map);
      if (!best || n > best.matched) best = { page: p, matched: n, trial, map };
    }
    // A weekly text page shares a few products with any catalogue; the real one matches most of them.
    if (!best || best.matched < Math.max(20, total * 0.4)) return null;
    perPage.splice(0, perPage.length, ...best.trial);
    ({ page, matched, map: offerOf } = best);
    b.start = page.start;
    b.end = page.end;
  }
  const tagged = applyTags(perPage, tagsPerPage, page.offers, offerOf, (text, offer) => score({ name: text }, offer));
  const unplaced = locateRest(page.offers, offerOf, perPage.length);
  if (process.env.BILLA_ORDER_CHECK) orderCheck(page.offers, offerOf);
  return { matched, tagged, offers: page.offers.length, url: page.url, unplaced };
}

/**
 * The offers neither the name OCR nor the price tags found on a page. The text version lists
 * offers in leaflet order, so each one sits between the pages of the placed offers before and
 * after it. Returns one list per page (on the first page it could be on), each entry with
 * `pages: [first, last]` (1-based) when the offer could be on more than one page.
 */
function locateRest(offers, offerOf, pageCount) {
  const pageAt = offers.map((_, i) => offerOf.get(i)?.page ?? null);
  const near = (i, dir) => {
    for (let k = i + dir; k >= 0 && k < offers.length; k += dir) if (pageAt[k] != null) return pageAt[k];
    return dir < 0 ? 0 : pageCount - 1;
  };
  const perPage = Array.from({ length: pageCount }, () => []);
  offers.forEach((o, i) => {
    if (pageAt[i] != null) return;
    // Neighbours can be out of order where the text version lists a page's offers differently.
    const [a, b] = [near(i, -1), near(i, 1)].sort((x, y) => x - y);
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
    };
    if (b > a) product.pages = [a + 1, b + 1];
    perPage[a].push(product);
  });
  return perPage;
}

// Debug: how well leaflet order predicts the page of offers whose page is known (BILLA_ORDER_CHECK=1).
function orderCheck(offers, offerOf) {
  const pageAt = offers.map((_, i) => offerOf.get(i)?.page ?? null);
  let n = 0, one = 0, inRange = 0;
  const widths = {};
  pageAt.forEach((p, i) => {
    if (p == null) return;
    let a = null, b = null;
    for (let k = i - 1; k >= 0; k--) if (pageAt[k] != null) { a = pageAt[k]; break; }
    for (let k = i + 1; k < offers.length; k++) if (pageAt[k] != null) { b = pageAt[k]; break; }
    if (a == null || b == null) return;
    n++;
    const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
    if (lo === hi && p === lo) one++;
    if (p >= lo && p <= hi) inRange++;
    widths[hi - lo] = (widths[hi - lo] || 0) + 1;
  });
  console.log(`  order check: ${n} placed offers; ${one} right on a single page, ${inRange} inside their neighbours' page range; range widths ${JSON.stringify(widths)}`);
}

function parseOffer(text, prices) {
  let price = null;
  let oldPrice = null;
  let discount = null;
  let note = null;
  // Multipack: "Цена за N бр. без отстъпка X € … Цена за N бр. с отстъпка Y €". The text has typos
  // (wrong N, "без" twice), so take the first pack price as the old one and the last as the deal.
  const pack = [...text.matchAll(/Цена за \d+ бр\. (?:с|без) отстъпка ([\d,]+) €/g)].map((m) => euro(m[1]));
  if (pack.length >= 2) {
    price = pack.at(-1); // the big price in the leaflet: what the whole pack costs
    oldPrice = pack[0];
    discount = text.match(/отстъпка (-\d+%)/)?.[1] ?? null;
  } else {
    const nums = prices.filter((p) => /^\d+[.,]\d{2}$/.test(p)).map(euro);
    const pct = prices.find((p) => /^\d+%$/.test(p));
    if (nums.length >= 2) [oldPrice, price] = [nums[0], nums.at(-1)];
    else if (nums.length === 1) price = nums[0];
    if (pct) discount = `-${pct}`;
  }
  if (price == null) return null; // headings, footnotes, adverts
  if (/^Само с Billa Card/i.test(text)) note = "с BILLA Card";
  else if (/^Само с Billa App/i.test(text)) note = "с Billa App";

  let rest = text.replace(LABEL, "").replace(MULTIPACK, "");
  const cut = rest.search(DETAILS);
  const details = cut >= 0 ? rest.slice(cut + 1) : "";
  rest = (cut >= 0 ? rest.slice(0, cut) : rest).replace(/\*+$/, "").trim();
  const q = rest.match(QTY);
  const quantity = q ? q[1].replace(/^За /, "") : null;
  const name = (q ? rest.slice(0, q.index) + rest.slice(q.index + q[0].length) : rest).replace(/\s+/g, " ").trim();
  const description = details.replace(/Цена за .*$/, "").replace(/\*+/g, "").trim() || null;
  return { full: text, name, quantity, description, price, oldPrice, discount, note };
}

// ---------- matching OCR products to offers ----------
const LAT = { a: "а", b: "в", c: "с", e: "е", h: "н", k: "к", m: "м", o: "о", p: "р", t: "т", x: "х", y: "у" };
const norm = (w) => [...w.toLowerCase()].map((c) => LAT[c] ?? c).join("");
// Normalised like the tokens. "Billa" is no stop word: it tells own-brand offers (Billa Бри) from
// others (Gran D'oro Сирене Бри); score() just won't match on brand words alone.
const STOP = new Set(["цена", "отстъпка", "без", "оферта", "мултипак", "супер", "сега", "само", "card", "произход", "българия", "опаковка", "от"].map(norm));
const OWN = new Set(["billa", "premium", "clever"].map(norm)); // Billa's own brands
const tokens = (s) => [...new Set((s.match(/[\p{L}]{3,}/gu) || []).map(norm).filter((w) => !STOP.has(w)))];
const numbers = (s) => (s?.match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(",", "."));

function near(a, b) {
  if (a === b) return true;
  // OCR often drops or garbles the last letter: "lacm" ~ "lacmi", "жълт" ~ "жълти".
  if (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)) && Math.abs(a.length - b.length) <= 2) return true;
  // A word cut at the end of a line ("адапти" ~ "адаптирано", "разтвор" ~ "разтворима").
  if (Math.min(a.length, b.length) >= 6 && (a.startsWith(b) || b.startsWith(a))) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let d = 0;
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return true;
}

function score(product, offer) {
  const q = tokens(`${product.brand || ""} ${product.name}`);
  if (!q.length) return 0;
  const o = tokens(offer.full);
  const hit = (t) => o.some((w) => near(t, w));
  // "BILLA PREMIUM" over a garbled name ("озесир") fits every Billa Premium offer: with Billa's own
  // brand, some word of the name itself must match. (Other brands are telling: GENTLEMAN JACK "диск".)
  const brand = tokens(product.brand || "");
  if (brand.length && brand.every((t) => OWN.has(t)) && !tokens(product.name).some(hit)) return 0;
  let s = q.filter(hit).length / q.length;
  // Pack sizes must agree when both are known ("12 x 0,5 л" vs the 10 л bottle).
  const pq = numbers(product.quantity);
  const oq = numbers(offer.quantity);
  if (pq.length && oq.length) s += pq.join() === oq.join() ? 0.3 : -0.4;
  return s;
}

/**
 * Fills in exact name/price on the OCR products (one list per page, in page order) from the
 * offers (leaflet order). Confident matches pin down which offers belong to which pages; every
 * other product is only matched within the window between its neighbouring pages' offers.
 * Returns the number of products matched; `offerOf` gets offer index -> { product, page }.
 */
export function applyOffers(perPage, offers, offerOf = new Map()) {
  const pick = (cands, minScore) => {
    let best = null;
    for (const c of cands) if (c.s >= minScore && (!best || c.s > best.s)) best = c;
    return best;
  };
  const all = perPage.flatMap((list, page) => (list || []).map((p) => ({ p, page })));
  const taken = new Map(); // offer index -> product

  // Pass 1: near-certain matches anywhere.
  for (const item of all) {
    const scored = offers.map((o, i) => ({ i, s: score(item.p, o) })).sort((a, b) => b.s - a.s);
    const [first, second] = scored;
    if (first && first.s >= 1 && (!second || first.s - second.s >= 0.25) && !taken.has(first.i)) {
      item.match = first.i;
      taken.set(first.i, item);
    }
  }
  // Leaflet order: the offers of page n come after those of earlier pages.
  const lo = [];
  const hi = [];
  for (let n = 0; n < perPage.length; n++) {
    const idx = all.filter((x) => x.page === n && x.match != null).map((x) => x.match);
    lo[n] = idx.length ? Math.min(...idx) : null;
    hi[n] = idx.length ? Math.max(...idx) : null;
  }
  const windowFor = (n) => {
    let from = 0;
    let to = offers.length - 1;
    for (let k = n - 1; k >= 0; k--) if (hi[k] != null) { from = Math.max(0, lo[k]); break; }
    for (let k = n + 1; k < perPage.length; k++) if (lo[k] != null) { to = hi[k]; break; }
    return [from, to];
  };
  // Pass 2: the rest, best scores first, only inside their page's window.
  const pending = [];
  for (const item of all) {
    if (item.match != null) continue;
    const [from, to] = windowFor(item.page);
    const mine = [];
    for (let i = from; i <= to; i++) if (!taken.has(i)) mine.push({ item, i, s: score(item.p, offers[i]) });
    // A name that fits different offers equally well ("уиски" with its brand unread) says nothing
    // about which one it is: leave it to the price tags.
    const top = Math.max(...mine.map((c) => c.s));
    if (new Set(mine.filter((c) => c.s === top).map((c) => offers[c.i].full)).size > 1) continue;
    pending.push(...mine);
  }
  pending.sort((a, b) => b.s - a.s);
  for (const c of pending) {
    if (c.s < 0.6 || c.item.match != null || taken.has(c.i)) continue;
    c.item.match = c.i;
    taken.set(c.i, c.item);
  }

  let matched = 0;
  for (const item of all) {
    if (item.match == null) continue;
    const o = offers[item.match];
    const b = item.p.brand?.toLowerCase();
    const brand = b && o.name.toLowerCase().startsWith(b) && /^(\s|$)/.test(o.name.slice(b.length)) ? o.name.slice(0, b.length) : null;
    Object.assign(item.p, {
      name: capitalise((brand ? o.name.slice(brand.length) : o.name).trim() || o.name),
      brand,
      quantity: o.quantity,
      description: o.description,
      price: o.price,
      oldPrice: o.oldPrice,
      discount: o.discount,
      note: o.note,
      exact: true,
    });
    offerOf.set(item.match, { product: item.p, page: item.page });
    matched++;
  }
  return matched;
}
