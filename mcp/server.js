// MCP server for the Lidl, Kaufland and Billa (Bulgaria) leaflets: find offers, compare prices,
// top deals and the cheapest way to buy a shopping list, and add items to a shared Листче list (add_to_list,
// the only tool that writes). The transport is set up in stdio.js / http.js.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import sharp from "sharp";
import { z } from "zod";
import { getCatalog, loadImage, publicBrochure, publicOffer, search, SITE, STORE_NAMES, today } from "./catalog.js";
import { addItems, manualItem, offerItem, parseListId } from "./lists.js";

const STORES = Object.keys(STORE_NAMES);
const store = z.enum(STORES);
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const INSTRUCTIONS = `Листче: the current weekly leaflets (брошури) of Lidl, Kaufland and Billa in Bulgaria, refreshed twice a day.
- Product names are in Bulgarian, as printed in the leaflet; search in Bulgarian for best results (e.g. "кафе", "сирене", "домати"). Latin queries are transliterated, and brands often match in Latin.
- Prices are in euro (EUR). Offers are valid only between validFrom and validTo; status "upcoming" means the leaflet has not started yet.
- unitPrice is the price per kg or per litre, worked out from the pack size; use it to compare different pack sizes.
- Some Billa offers come only from reading the leaflet picture: they have no price and their names are approximate. They are left out unless includeUnpriced is set.
- Every offer has a link that opens the leaflet page in the Листче app (${SITE}), where the user can add it to their shopping list.
- add_to_list puts offers (by id) and other products straight onto the user's shared Листче list. It changes the user's list, so call it only after the user has approved what goes on it.`;

const json = (data) => ({ content: [{ type: "text", text: JSON.stringify(data, null, 1) }] });
const fail = (message) => ({ content: [{ type: "text", text: message }], isError: true });

function sortOffers(list, sort) {
  const unit = (o) => o.unitPrice?.value ?? Infinity;
  const cmp = {
    relevance: (a, b) => b.score - a.score || (a.offer.price ?? Infinity) - (b.offer.price ?? Infinity),
    price: (a, b) => (a.offer.price ?? Infinity) - (b.offer.price ?? Infinity),
    unit_price: (a, b) => unit(a.offer) - unit(b.offer) || (a.offer.price ?? Infinity) - (b.offer.price ?? Infinity),
    discount: (a, b) => (b.offer.discountPercent ?? -1) - (a.offer.discountPercent ?? -1),
  }[sort];
  return list.sort(cmp);
}

/** The most relevant matches for a query (all with the best score), cheapest first. */
function bestMatches(matches) {
  const top = Math.max(0, ...matches.map((m) => m.score));
  return matches.filter((m) => m.score === top).sort((a, b) => a.offer.price - b.offer.price);
}

async function cropImage(img, box, width) {
  const buf = await loadImage(img);
  let pic = sharp(buf);
  if (box) {
    const { width: w, height: h } = await pic.metadata();
    const pad = 4; // percent of the page around the offer: the box is the text, the photo is usually next to it
    const x1 = Math.max(0, ((box[0] - pad) / 100) * w);
    const y1 = Math.max(0, ((box[1] - pad) / 100) * h);
    const x2 = Math.min(w, ((box[2] + pad) / 100) * w);
    const y2 = Math.min(h, ((box[3] + pad) / 100) * h);
    pic = sharp(buf).extract({ left: Math.round(x1), top: Math.round(y1), width: Math.max(1, Math.round(x2 - x1)), height: Math.max(1, Math.round(y2 - y1)) });
  }
  const out = await pic.resize({ width, withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
  return { type: "image", data: out.toString("base64"), mimeType: "image/jpeg" };
}

export function createServer() {
  const server = new McpServer({ name: "listche", title: "Листче – брошури Lidl, Kaufland, Billa", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "list_brochures",
    {
      title: "List current leaflets",
      description: "List the current and upcoming leaflets of Lidl, Kaufland and Billa: validity dates, number of pages and offers, and a link to open each one in the app.",
      inputSchema: { store: store.optional().describe("Only this store") },
      annotations: READ_ONLY,
    },
    async ({ store }) => {
      const c = await getCatalog();
      const brochures = c.brochures.filter((b) => !store || b.store === store).map(publicBrochure);
      return json({ today: today(), currency: "EUR", brochures, dataLoadedAt: c.loadedAt });
    },
  );

  server.registerTool(
    "search_offers",
    {
      title: "Search offers",
      description:
        "Search the offers in all current leaflets by product name, brand or type (Bulgarian works best, e.g. \"кафе\", \"пилешко филе\", \"Milka\"). Filter by store, price and discount; sort by relevance, price, unit price (per kg/l) or discount. An empty query lists everything that passes the filters.",
      inputSchema: {
        query: z.string().default("").describe("Words to look for; every word must match"),
        stores: z.array(store).optional().describe("Only these stores"),
        maxPrice: z.number().positive().optional().describe("Highest price in EUR"),
        minDiscount: z.number().min(0).max(100).optional().describe("Lowest discount in percent"),
        includeUpcoming: z.boolean().default(true).describe("Include leaflets that start later this week"),
        includeUnpriced: z.boolean().default(false).describe("Include Billa offers read from the picture only (no price, approximate name)"),
        sort: z.enum(["relevance", "price", "unit_price", "discount"]).default("relevance"),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: READ_ONLY,
    },
    async ({ query, stores, maxPrice, minDiscount, includeUpcoming, includeUnpriced, sort, limit }) => {
      const c = await getCatalog();
      const matches = sortOffers(search(c, { query, stores, maxPrice, minDiscount, includeUpcoming, includeUnpriced }), sort);
      return json({
        query,
        total: matches.length,
        currency: "EUR",
        offers: matches.slice(0, limit).map((m) => publicOffer(m.offer)),
        ...(matches.length === 0 && { hint: "No match. Try a shorter or more general word in Bulgarian (e.g. \"сирене\" instead of \"краве сирене БДС\")." }),
      });
    },
  );

  server.registerTool(
    "get_offer",
    {
      title: "Offer details",
      description: "Full details of one offer by its id (from search results), with a picture of it cut from the leaflet page.",
      inputSchema: {
        offerId: z.string().describe("The offer id, e.g. \"lidl-…~4~2\""),
        includeImage: z.boolean().default(true).describe("Add the picture of the offer from the leaflet"),
      },
      annotations: READ_ONLY,
    },
    async ({ offerId, includeImage }) => {
      const c = await getCatalog();
      const o = c.byId.get(offerId);
      if (!o) return fail(`No offer with id ${offerId}. Leaflets change weekly; search again for current offers.`);
      const result = json(publicOffer(o));
      if (includeImage && o._img) {
        try {
          result.content.push(await cropImage(o._img, o._box, 600));
        } catch (err) {
          result.content.push({ type: "text", text: `(picture unavailable: ${err.message})` });
        }
      }
      return result;
    },
  );

  server.registerTool(
    "compare_prices",
    {
      title: "Compare prices across stores",
      description:
        "Compare a product across Lidl, Kaufland and Billa: the cheapest matching offers in each store, with price per kg/l so different pack sizes can be compared, and the overall cheapest.",
      inputSchema: {
        query: z.string().min(1).describe("The product, e.g. \"масло\", \"бира\", \"кашкавал\""),
        stores: z.array(store).optional(),
        includeUpcoming: z.boolean().default(true),
        perStore: z.number().int().min(1).max(10).default(3).describe("Offers to show per store"),
      },
      annotations: READ_ONLY,
    },
    async ({ query, stores, includeUpcoming, perStore }) => {
      const c = await getCatalog();
      const matches = bestMatches(search(c, { query, stores, includeUpcoming }));
      const byStore = {};
      for (const s of stores?.length ? stores : STORES) {
        const list = matches.filter((m) => m.offer.store === s).map((m) => m.offer);
        byStore[s] = {
          store: STORE_NAMES[s],
          matches: list.length,
          cheapest: list.slice(0, perStore).map(publicOffer),
        };
      }
      const all = matches.map((m) => m.offer);
      const withUnit = all.filter((o) => o.unitPrice).sort((a, b) => a.unitPrice.value - b.unitPrice.value);
      return json({
        query,
        currency: "EUR",
        cheapestByPrice: all[0] ? publicOffer(all[0]) : null,
        cheapestByUnitPrice: withUnit[0] ? publicOffer(withUnit[0]) : null,
        byStore,
        note: "Offers can differ in brand, quality and pack size; unitPrice (per kg or l) is the fairest comparison when present.",
      });
    },
  );

  server.registerTool(
    "top_deals",
    {
      title: "Top deals",
      description:
        "The biggest discounts in the current leaflets, optionally in one store or for a kind of product (e.g. \"месо\", \"плодове\", \"шоколад\"). Good for recommendations and for planning meals around what is on sale.",
      inputSchema: {
        query: z.string().default("").describe("Optional product words to narrow the deals"),
        stores: z.array(store).optional(),
        minDiscount: z.number().min(0).max(100).default(20).describe("Lowest discount in percent"),
        sort: z.enum(["percent", "savings"]).default("percent").describe("Biggest percentage off, or most euros saved"),
        includeUpcoming: z.boolean().default(true),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: READ_ONLY,
    },
    async ({ query, stores, minDiscount, sort, includeUpcoming, limit }) => {
      const c = await getCatalog();
      const saved = (o) => (o.oldPrice ?? o.price) - o.price;
      const list = search(c, { query, stores, minDiscount, includeUpcoming })
        .map((m) => m.offer)
        .filter((o) => o.discountPercent != null)
        .sort((a, b) => (sort === "savings" ? saved(b) - saved(a) : b.discountPercent - a.discountPercent || saved(b) - saved(a)));
      return json({
        total: list.length,
        currency: "EUR",
        deals: list.slice(0, limit).map((o) => ({ ...publicOffer(o), ...(o.oldPrice && { saves: Math.round(saved(o) * 100) / 100 }) })),
      });
    },
  );

  server.registerTool(
    "plan_basket",
    {
      title: "Cheapest way to buy a shopping list",
      description:
        "Given a shopping list, find the best leaflet offer for each item in every store, then show (a) the cheapest plan if the user shops in several stores and (b) the total in each single store and how many items it covers. Items with no offer are listed so they can be bought at regular price.",
      inputSchema: {
        items: z.array(z.string().min(1)).min(1).max(50).describe("Products to buy, one per entry, in Bulgarian, e.g. [\"мляко\", \"яйца\", \"банани\"]"),
        stores: z.array(store).optional().describe("Only consider these stores"),
        includeUpcoming: z.boolean().default(false).describe("Also use offers from leaflets that have not started yet"),
      },
      annotations: READ_ONLY,
    },
    async ({ items, stores, includeUpcoming }) => {
      const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const c = await getCatalog();
      const storeList = stores?.length ? stores : STORES;
      const perItem = items.map((item) => {
        // "check" when the item's words are not at the start of the product name (e.g. "банани" → baby fruit
        // purée, "чесън" → pasta sauce with garlic). In each store a good match beats a cheaper partial one.
        const strong = (o) => words(item).every((t) => o._words.name.slice(0, 2).some((w) => w.startsWith(t.slice(0, Math.max(3, t.length - 2)))));
        const best = bestMatches(search(c, { query: item, stores: storeList, includeUpcoming }))
          .map((m) => ({ offer: m.offer, match: strong(m.offer) ? "good" : "check" }))
          .sort((a, b) => (a.match === "good" ? 0 : 1) - (b.match === "good" ? 0 : 1) || a.offer.price - b.offer.price);
        const byStore = {};
        for (const m of best) byStore[m.offer.store] ??= m;
        return { item, byStore };
      });

      const split = { total: 0, stores: {}, notFound: [] };
      for (const { item, byStore } of perItem) {
        const pick = Object.values(byStore).sort((a, b) => (a.match === "good" ? 0 : 1) - (b.match === "good" ? 0 : 1) || a.offer.price - b.offer.price)[0];
        if (!pick) {
          split.notFound.push(item);
          continue;
        }
        split.total += pick.offer.price;
        (split.stores[pick.offer.store] ??= []).push({ item, match: pick.match, ...publicOffer(pick.offer) });
      }
      split.total = Math.round(split.total * 100) / 100;

      const singleStore = storeList
        .map((s) => {
          const found = perItem.filter((p) => p.byStore[s]);
          return {
            store: STORE_NAMES[s],
            covers: `${found.length} of ${items.length}`,
            total: Math.round(found.reduce((n, p) => n + p.byStore[s].offer.price, 0) * 100) / 100,
            missing: perItem.filter((p) => !p.byStore[s]).map((p) => p.item),
            offers: found.map((p) => ({ item: p.item, match: p.byStore[s].match, ...publicOffer(p.byStore[s].offer) })),
          };
        })
        .sort((a, b) => b.offers.length - a.offers.length || a.total - b.total);

      return json({
        currency: "EUR",
        cheapestSplit: split,
        singleStore,
        note: "One unit of each offer is counted. match \"check\" means the product name only partly fits the item. Matches are by name, so check that each offer is the product meant (brand, pack size). Prices are leaflet prices; some need a loyalty card (e.g. Lidl Plus, Kaufland Card).",
      });
    },
  );

  server.registerTool(
    "get_brochure_page",
    {
      title: "Leaflet page",
      description: "The offers printed on one page of a leaflet, optionally with the picture of the page. Use list_brochures for ids and page counts.",
      inputSchema: {
        brochureId: z.string(),
        page: z.number().int().min(1),
        includeImage: z.boolean().default(false).describe("Add the picture of the page"),
      },
      annotations: READ_ONLY,
    },
    async ({ brochureId, page, includeImage }) => {
      const c = await getCatalog();
      const b = c.brochures.find((x) => x.id === brochureId);
      if (!b) return fail(`No current leaflet with id ${brochureId}. Use list_brochures.`);
      const p = b.pageData.find((x) => x.n === page);
      if (!p) return fail(`The leaflet has pages 1–${b.pages}.`);
      const offers = c.offers.filter((o) => o.brochureId === b.id && o.page === page).map(publicOffer);
      const result = json({ brochure: publicBrochure(b), page, link: `${b.link}/${page}`, offers });
      if (includeImage && p.img) {
        try {
          result.content.push(await cropImage(p.img, null, 1100));
        } catch (err) {
          result.content.push({ type: "text", text: `(picture unavailable: ${err.message})` });
        }
      }
      return result;
    },
  );

  server.registerTool(
    "add_to_list",
    {
      title: "Add to the shopping list",
      description:
        "Add products to the user's shared shopping list in the Листче app: leaflet offers by their id (from search results) and, optionally, other products by name (bought at regular price, listed under \"Друго\"). An offer already on the list gets its quantity raised. Needs the list's share link (Листче → Списък → Сподели) or its id, unless LISTCHE_LIST is set for the server. This changes the user's list: call it only after the user has approved the items.",
      inputSchema: {
        list: z.string().optional().describe("Share link of the list (https://lyuboto.github.io/listche/#/s/<id>) or its 22-character id. Default: the server's LISTCHE_LIST."),
        items: z
          .array(
            z
              .object({
                offerId: z.string().optional().describe("Offer id from search results, e.g. \"billa-3595040~2~0\""),
                name: z.string().min(1).max(200).optional().describe("A product with no offer, e.g. \"лук 1 кг\" (ignored when offerId is given)"),
                qty: z.number().int().min(1).max(99).default(1).describe("Number of packs (for per-kg offers: 1, put the weight in note)"),
                note: z.string().max(200).optional().describe("Short note shown with the item, e.g. \"≈ 1,2 кг\" or \"за мусаката\""),
              })
              .refine((x) => x.offerId || x.name, "each item needs offerId or name"),
          )
          .min(1)
          .max(100),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ list, items }) => {
      const id = parseListId(list || process.env.LISTCHE_LIST);
      if (!id)
        return fail(
          list
            ? "That is not a Листче list link or id. Ask the user for the share link: Листче → Списък → Сподели (it looks like https://lyuboto.github.io/listche/#/s/…)."
            : "No list given. Ask the user for the share link of their Листче list (Листче → Списък → Сподели), or set LISTCHE_LIST for the server.",
        );
      const c = await getCatalog();
      const toAdd = [];
      const skipped = [];
      for (const it of items) {
        if (it.offerId) {
          const o = c.byId.get(it.offerId);
          if (!o) skipped.push({ offerId: it.offerId, reason: "no current offer with this id (leaflets change; search again)" });
          else if (o.price == null) skipped.push({ offerId: it.offerId, reason: "offer has no price (read from the picture only)" });
          else toAdd.push(offerItem(o, it.qty, it.note));
        } else toAdd.push(manualItem(it.name, it.qty, it.note));
      }
      if (!toAdd.length) return fail(`Nothing added. ${JSON.stringify(skipped)}`);
      try {
        const res = await addItems(id, toAdd);
        return json({ list: `${SITE}#/s/${id}`, added: res.created.length, raised: res.increased.length, ...res, skipped });
      } catch (err) {
        return fail(`Could not write to the list: ${err.message}`);
      }
    },
  );

  server.registerPrompt(
    "weekly_menu_from_deals",
    {
      title: "Weekly menu from this week's deals",
      description: "Plan meals for the week around the current leaflet offers, with a shopping list grouped by store.",
      argsSchema: {
        people: z.string().optional().describe("Who is eating, e.g. \"2 adults and a toddler\""),
        preferences: z.string().optional().describe("Diet, dislikes, cooking time"),
      },
    },
    ({ people, preferences }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Plan a weekly menu (lunch and dinner) for ${people || "a family of two"}${preferences ? `; preferences: ${preferences}` : ""}.
Use the Листче tools: first top_deals for meat, fish, vegetables, fruit and dairy, then build the meals around the best offers.
Finish with plan_basket on the ingredients, and give the shopping list grouped by store with prices in EUR, the total, and which items are not on offer.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "cheapest_basket",
    {
      title: "Where is my shopping list cheapest?",
      description: "Find where a shopping list is cheapest this week across Lidl, Kaufland and Billa.",
      argsSchema: { list: z.string().describe("The shopping list, comma or line separated") },
    },
    ({ list }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `Where is this shopping list cheapest this week? ${list}
Translate the items to Bulgarian product words if needed, call plan_basket, check that the matched offers are really the products meant (use compare_prices or search_offers for doubtful ones), and recommend one store or a split, with totals in EUR.`,
          },
        },
      ],
    }),
  );

  return server;
}
