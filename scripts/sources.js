// Discovers the current leaflets for each store and normalises them to:
// { id, store, title, start, end, pdf?, imageType, pages: [{ n, key, url, width?, height? }] }
// `pdf` is set when the leaflet PDF has a text layer we can read products from.
// Page images are the stores' full-size versions (about 100 MB for a typical week;
// GitHub Pages allows 1 GB).
import { get } from "./lib.js";

const SCHWARZ_API = "https://endpoints.leaflets.schwarz/v4/flyer";

async function schwarzFlyer(store, identifier, region) {
  const url = `${SCHWARZ_API}?flyer_identifier=${encodeURIComponent(identifier)}&region_id=${region}&region_code=${region}`;
  const data = await get(url, { as: "json" });
  const f = data?.flyer;
  if (!data?.success || !f?.pages?.length) return null;
  return {
    id: `${store}-${f.id}`,
    store,
    title: f.title || f.name || identifier,
    start: f.offerStartDate || f.startDate || null,
    end: f.offerEndDate || f.endDate || null,
    pdf: f.pdfUrl || null,
    imageType: "webp", // the image server sends WebP when asked, about a third smaller than JPEG
    pages: f.pages.map((p) => ({
      n: p.number,
      key: `${store}-${p.id}`,
      url: p.zoom || p.image,
      width: p.width,
      height: p.height,
    })),
  };
}

export async function lidl() {
  const html = await get("https://www.lidl.bg/c/broshura/s10020060");
  const slugs = [...new Set([...html.matchAll(/\/l\/bg\/broshura\/([^/"]+)\/ar\/(\d+)/g)].map((m) => `${m[1]}|${m[2]}`))];
  const out = [];
  for (const s of slugs) {
    const [slug, region] = s.split("|");
    try {
      const b = await schwarzFlyer("lidl", slug, region);
      if (b) out.push(b);
    } catch (err) {
      console.warn(`  lidl ${slug}: ${err.message}`);
    }
  }
  return out;
}

export async function kaufland() {
  const html = await get("https://www.kaufland.bg/broshuri.html");
  const ids = [...new Set([...html.matchAll(/leaflets\.kaufland\.com\/bg-BG\/([^/"']+)\/ar\/(\d+)/g)].map((m) => `${m[1]}|${m[2]}`))];
  const out = [];
  for (const s of ids) {
    const [id, region] = s.split("|");
    try {
      const b = await schwarzFlyer("kaufland", id, region);
      if (b) out.push(b);
    } catch (err) {
      console.warn(`  kaufland ${id}: ${err.message}`);
    }
  }
  return out;
}

export async function billa() {
  // The current leaflet and, from about Monday, next week's one (on a page of its own).
  const pages = ["https://www.billa.bg/promocii/sedmichna-broshura", "https://www.billa.bg/billa-predstoyascha-broshura"];
  const html = (await Promise.all(pages.map((u, i) => get(u).catch((err) => (i ? "" : Promise.reject(err)))))).join("\n");
  const weekly = slugsIn(html).filter((s) => /weekly|leaflet|broshur/i.test(s));

  // Catalogues (e.g. Christmas) each have a page of their own, linked from Промоции.
  const catalogues = [];
  const promo = await get("https://www.billa.bg/promocii").catch(() => "");
  for (const href of new Set([...promo.matchAll(/href="(\/katalog-[a-z0-9-]+)"/g)].map((m) => m[1]))) {
    const page = await get(`https://www.billa.bg${href}`).catch(() => "");
    // The name ("Каталог "Светли и уютни празници"") is in the page title or headline; the page
    // title is not always set (it was "Billa BG" on GitHub's runners), so look for the word.
    const name = page.replace(/&quot;/g, '"').match(/[КK]аталог\s*"([^"<]{3,80})"/)?.[1];
    const title = name ? `Каталог „${name.trim()}“` : "Каталог";
    for (const slug of slugsIn(page)) if (!weekly.includes(slug)) catalogues.push({ slug, title });
  }

  const out = [];
  for (const { slug, title } of [...weekly.map((slug) => ({ slug })), ...catalogues]) {
    try {
      const base = `https://view.publitas.com/billa-bulgaria/${slug}`;
      const [meta, spreads] = await Promise.all([get(`${base}/data.json`, { as: "json" }), get(`${base}/spreads.json`, { as: "json" })]);
      const pages = spreads
        .flatMap((sp) => sp.pages)
        .map((p) => ({ n: p.number, key: `billa-${p.id}`, url: `https://view.publitas.com${p.images.at1600 || p.images.at1200}` }))
        .sort((a, b) => a.n - b.n);
      // Weekly slugs look like ..._26-11-02-12-2026_... (dd-mm-dd-mm-yyyy). Catalogues have no dates:
      // they come from the matching text version (billa-text.js).
      const m = slug.match(/(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{4})/);
      let start = null;
      let end = null;
      if (m) {
        const [, d1, m1, d2, m2, y] = m;
        const y1 = Number(m1) > Number(m2) ? Number(y) - 1 : Number(y);
        start = `${y1}-${m1}-${d1}`;
        end = `${y}-${m2}-${d2}`;
      }
      out.push({
        id: `billa-${meta.id}`,
        store: "billa",
        title: title || (start ? "Седмична брошура" : meta.sourceDocumentTitle || slug),
        start,
        end,
        catalogue: Boolean(title),
        imageType: "jpg",
        ocr: true, // the PDF is only pictures: names are read with OCR
        pages,
      });
    } catch (err) {
      console.warn(`  billa ${slug}: ${err.message}`);
    }
  }
  return out;
}

// Leaflets hosted on Publitas, without the terms & conditions documents that are hosted there too.
function slugsIn(html) {
  const slugs = [...html.matchAll(/view\.publitas\.com(?:\/|\\u002F)billa-bulgaria(?:\/|\\u002F)([a-z0-9_-]+)/gi)].map((m) => m[1]);
  return [...new Set(slugs)].filter((s) => !/terms|rules|(^|[-_])tc([-_]|$)|docx|privacy|giveaway/i.test(s));
}

export const STORES = { lidl, kaufland, billa };
