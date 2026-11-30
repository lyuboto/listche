// Downloads the current leaflets of every store into public/data.
// Usage: npm run update [-- --store lidl]
// Exits with code 1 when a store fails, so the scheduled publish stops and the site keeps the last good version.
import fs from "node:fs/promises";
import path from "node:path";
import { CACHE, DATA, exists, get, pool, readJson, today, writeJson } from "./lib.js";
import { extractProducts } from "./pdf-products.js";
import { STORES } from "./sources.js";

const args = process.argv.slice(2);
const only = args.includes("--store") ? args[args.indexOf("--store") + 1] : null;

const index = [];
const keep = new Set();
const refreshed = new Set(); // stores whose discovery succeeded this run
const failed = [];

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

    // Products + tap areas from the PDF text layer. Pages without one (Billa) get
    // products: null, which the app treats as "tap to save a picture".
    let perPage = [];
    if (b.pdf) {
      try {
        const pdfFile = path.join(CACHE, "pdfs", `${b.id}.pdf`);
        if (!(await exists(pdfFile))) {
          await fs.mkdir(path.dirname(pdfFile), { recursive: true });
          await fs.writeFile(pdfFile, await get(b.pdf, { as: "buffer" }));
        }
        perPage = await extractProducts(pdfFile);
        if (perPage.length !== b.pages.length) console.warn(`  PDF has ${perPage.length} pages, viewer has ${b.pages.length}`);
        console.log(`  ${perPage.reduce((n, p) => n + (p?.length || 0), 0)} products found`);
      } catch (err) {
        console.warn(`  could not read products from PDF: ${err.message}`);
      }
    }
    b.pages = b.pages.map(({ url, ...p }, i) => ({ ...p, products: perPage[i] ?? null }));
    delete b.pdf;
    delete b.imageType;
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
console.log(`\n${all.length} brochures in public/data/index.json`);
if (failed.length) {
  console.error(`Failed: ${failed.join(", ")}`);
  process.exitCode = 1;
}
