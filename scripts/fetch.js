// Downloads the current leaflets of every store into public/data.
// Usage: npm run update [-- --store lidl]
// Exits with code 1 when a store fails, so the scheduled publish stops and the site keeps the last good version.
import fs from "node:fs/promises";
import path from "node:path";
import { CACHE, DATA, exists, get, pool, readJson, today, writeJson } from "./lib.js";
import { createOcr, linesToProducts, ocrLines, vocabulary } from "./billa-ocr.js";
import { addNameText, createDigitOcr, readTags } from "./billa-tags.js";
import { applyBillaText, textFailed } from "./billa-text.js";
import { extractProducts } from "./pdf-products.js";
import { STORES } from "./sources.js";
// Billa price tag cache format; bump when readTags finds more, so cached pages are read again.
const TAGS_VERSION = 2; // 2: also prices without a red discount label

const args = process.argv.slice(2);
const only = args.includes("--store") ? args[args.indexOf("--store") + 1] : null;

const index = [];
const keep = new Set();
const refreshed = new Set(); // stores whose discovery succeeded this run
const failed = [];
const livePages = new Set(); // page keys, for clearing the OCR cache

for (const [store, discover] of Object.entries(STORES)) {
  if (only && store !== only) continue;
  console.log(`${store}: discovering leaflets…`);
  let brochures = [];
  try {
    brochures = await discover();
  } catch (err) {
    console.error(`  ${store} failed: ${err.message}`);
    failed.push(store);
    continue;
  }
  if (!brochures.length) {
    console.error(`  ${store}: no leaflets found`);
    failed.push(store);
    continue;
  }
  refreshed.add(store);
  for (const b of brochures) {
    if (b.end && b.end < today()) continue; // expired
    // Products + tap areas from the PDF text layer. Pages without one (Billa) get
    // products: null, which the app treats as "tap to save a picture".
    let perPage = [];
    let more = []; // Billa offers placed by leaflet order only, one list per page
    if (b.pdf) {
      try {
        const pdfFile = path.join(CACHE, "pdfs", `${b.id}.pdf`);
        if (!(await exists(pdfFile))) {
          await fs.mkdir(path.dirname(pdfFile), { recursive: true });
          await fs.writeFile(pdfFile, await get(b.pdf, { as: "buffer" }));
        }
        perPage = await extractProducts(pdfFile);
        if (perPage.length !== b.pages.length) console.warn(`  PDF has ${perPage.length} pages, viewer has ${b.pages.length}`);
        const found = perPage.reduce((n, p) => n + (p?.length || 0), 0);
        // A PDF with real text but not a single price is not an offers leaflet (e.g. Lidl's
        // "Заслужава си" brochure about improved recipes): leave it out.
        if (found === 0 && perPage.some(Boolean)) {
          console.log(`  ${b.title}: no prices in the leaflet, skipped`);
          continue;
        }
        console.log(`  ${b.title}: ${found} products found`);
      } catch (err) {
        console.warn(`  could not read products from PDF: ${err.message}`);
      }
    }

    const dir = path.join(DATA, "img", b.id);
    await fs.mkdir(dir, { recursive: true });
    const ext = b.imageType || "jpg";
    let done = 0;
    await pool(b.pages, 6, async (p) => {
      const file = path.join(dir, `${p.n}.${ext}`);
      if (!(await exists(file))) await fs.writeFile(file, await get(p.url, { as: "buffer", accept: `image/${ext === "jpg" ? "jpeg" : ext}` }));
      p.img = `data/img/${b.id}/${p.n}.${ext}`;
      done++;
      if (process.stdout.isTTY) process.stdout.write(`\r  ${b.title} — ${done}/${b.pages.length} pages`);
    });
    if (process.stdout.isTTY) process.stdout.write("\n");
    else console.log(`  ${b.title} — ${b.pages.length} pages`);

    // Picture-only leaflets (Billa): read the offers' names with OCR.
    if (b.ocr) {
      try {
        const ocr = await ocrBrochure(b, dir, ext);
        perPage = ocr.products;
        console.log(`  ${perPage.reduce((n, p) => n + p.length, 0)} products read with OCR`);
        let tags = [];
        try {
          tags = await tagBrochure(b, dir, ext);
          addNameText(tags, ocr.lines);
          console.log(`  ${tags.reduce((n, t) => n + t.length, 0)} price tags found`);
        } catch (err) {
          console.warn(`  price tags failed: ${err.message}`);
        }
        // Exact names and prices from Billa's text version of the leaflet, when it is out.
        let text = null;
        try {
          text = await applyBillaText(b, perPage, tags);
          if (text) {
            more = text.unplaced;
            const n = more.reduce((k, l) => k + l.length, 0);
            console.log(`  ${text.matched} matched by name + ${text.tagged} by price tag, of ${text.offers} offers in the text version (${text.url}); ${n} more listed by leaflet order without a tap area`);
          }
          else if (textFailed) {
            // Billa's text site didn't answer: publishing now would replace a priced leaflet with
            // OCR guesses. Fail the run instead, so the site keeps its last good version.
            console.error("  text version could not be loaded: leaflet would have no prices");
            if (!failed.includes(store)) failed.push(store);
          } else console.warn("  no text version for this leaflet yet: OCR names only");
        } catch (err) {
          console.warn(`  text version failed: ${err.message}`);
        }
        // A catalogue without a text version would be names without prices and dates: leave it out.
        if (b.catalogue && !text) {
          for (const p of b.pages) livePages.add(p.key); // keep its OCR, so the next run is quick
          console.log(`  ${b.title}: no matching text version, skipped`);
          continue;
        }
      } catch (err) {
        console.warn(`  OCR failed: ${err.message}`);
        delete b.ocr;
      }
    }
    for (const p of b.pages) livePages.add(p.key);
    // `more`: Billa offers known from the text version but not found on the page (no tap area).
    b.pages = b.pages.map(({ url, ...p }, i) => ({ ...p, products: perPage[i] ?? null, ...(more?.[i]?.length && { more: more[i] }) }));
    delete b.pdf;
    delete b.imageType;
    delete b.catalogue; // b.ocr stays: the app shows names as OCR guesses and saves a picture for other taps
    await writeJson(path.join(DATA, "b", `${b.id}.json`), b);
    keep.add(b.id);
    index.push({ id: b.id, store: b.store, title: b.title, start: b.start, end: b.end, cover: b.pages[0]?.img, pageCount: b.pages.length });
  }
}

// Keep brochures of stores that were not refreshed (or failed) this run, then drop expired ones.
const prevIndex = (await readJson(path.join(DATA, "index.json"), [])).filter(
  (b) => !keep.has(b.id) && !refreshed.has(b.store) && (!b.end || b.end >= today()),
);
const all = [...index, ...prevIndex].sort((a, b) => a.store.localeCompare(b.store) || b.pageCount - a.pageCount);
await writeJson(path.join(DATA, "index.json"), all);

// Remove files of brochures that are no longer listed.
const live = new Set(all.map((b) => b.id));
for (const dir of [path.join(DATA, "b"), path.join(DATA, "img"), path.join(CACHE, "pdfs")]) {
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (!live.has(name.replace(/\.(json|pdf)$/, ""))) await fs.rm(path.join(dir, name), { recursive: true, force: true });
  }
}
if (!only) {
  for (const sub of ["ocr", "tags"]) {
    for (const name of await fs.readdir(path.join(CACHE, sub)).catch(() => [])) {
      if (!livePages.has(name.replace(/\.json$/, ""))) await fs.rm(path.join(CACHE, sub, name), { force: true });
    }
  }
}
console.log(`\n${all.length} brochures in public/data/index.json`);
if (failed.length) {
  console.error(`Failed: ${failed.join(", ")}`);
  process.exitCode = 1;
}

// OCR is slow (~5 s a page), so raw lines are cached per page; leaflets change weekly.
// Names are corrected against the words of the Lidl/Kaufland products written in this run or earlier.
async function ocrBrochure(b, dir, ext) {
  const others = [];
  for (const name of await fs.readdir(path.join(DATA, "b")).catch(() => [])) {
    if (!name.startsWith(`${b.store}-`)) others.push(await readJson(path.join(DATA, "b", name)));
  }
  const vocab = vocabulary(others.filter(Boolean));
  const cacheDir = path.join(CACHE, "ocr");
  await fs.mkdir(cacheDir, { recursive: true });
  const todo = [];
  const lines = await Promise.all(b.pages.map(async (p) => readJson(path.join(cacheDir, `${p.key}.json`))));
  b.pages.forEach((p, i) => lines[i] || todo.push(i));
  if (todo.length) {
    const workers = await Promise.all(Array.from({ length: Math.min(3, todo.length) }, () => createOcr(path.join(CACHE, "tessdata"))));
    let done = 0;
    const free = [...workers];
    await pool(todo, workers.length, async (i) => {
      const worker = free.pop();
      const p = b.pages[i];
      try {
        lines[i] = await ocrLines(worker, path.join(dir, `${p.n}.${ext}`));
      } finally {
        free.push(worker);
      }
      await writeJson(path.join(cacheDir, `${p.key}.json`), lines[i]);
      done++;
      if (process.stdout.isTTY) process.stdout.write(`\r  OCR ${done}/${todo.length} pages`);
    });
    if (process.stdout.isTTY) process.stdout.write("\n");
    await Promise.all(workers.map((w) => w.terminate()));
  }
  return { lines, products: lines.map((l) => linesToProducts(l, vocab)) };
}

// Billa's price tags per page (billa-tags.js), cached per page like the OCR lines.
async function tagBrochure(b, dir, ext) {
  const cacheDir = path.join(CACHE, "tags");
  await fs.mkdir(cacheDir, { recursive: true });
  const tags = await Promise.all(b.pages.map(async (p) => {
    const cached = await readJson(path.join(cacheDir, `${p.key}.json`));
    return cached?.v === TAGS_VERSION ? cached.tags : null;
  }));
  const todo = b.pages.map((_, i) => i).filter((i) => !tags[i]);
  if (todo.length) {
    const worker = await createDigitOcr(path.join(CACHE, "tessdata"));
    try {
      for (const i of todo) {
        const p = b.pages[i];
        tags[i] = await readTags(worker, path.join(dir, `${p.n}.${ext}`));
        await writeJson(path.join(cacheDir, `${p.key}.json`), { v: TAGS_VERSION, tags: tags[i] });
      }
    } finally {
      await worker.terminate();
    }
  }
  return tags;
}
