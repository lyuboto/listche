# Листче

Browse the current Lidl, Kaufland and Billa (Bulgaria) leaflets on your phone and tap a product to add it to a shopping list. Free: no AI, no API keys.

```bash
npm install
npm run update   # download current leaflets + find products (~30 s, +3 min OCR when Billa's leaflet is new)
npm start        # http://localhost:5173 (+ LAN URL for your phone)
```

`npm run update -- --store lidl` refreshes one store.

## How tapping works

- **Lidl, Kaufland** – their leaflet PDFs contain real text. `scripts/pdf-products.js` reads every
  name and price with its position: each big price is one offer; nearby text gives brand, name, pack
  size and old price; nearby photos widen the tap area. Prices are exact, never guessed.
  Taps on a photo next to a product go to the nearest product.
- **Billa** – its PDF is only pictures. `scripts/billa-ocr.js` finds where each offer is printed with
  free local OCR (tesseract.js); `scripts/billa-text.js` then matches it to the text version of the
  leaflet that Billa publishes for blind and partially sighted readers (ssbbilla.site, linked from
  billa.bg/promocii), which gives the exact name, pack size, price, old price and discount. Offers
  that can't be matched keep their OCR name (corrected against the week's Lidl/Kaufland words and
  `scripts/words.js`) and no price. A tap that misses every offer saves a picture of that spot.
  Names printed on photos often can't be read, so `scripts/billa-tags.js` also finds every offer's
  price tag (the red "-38%" label over the white price box) by colour, reads the discount and the
  price, and matches the tag to the text version's offer by price, discount and page order. The
  price font beats Tesseract for some digits, so the digit shapes are learnt each run from tags
  that fit only one offer. Together this finds ~87% of Billa's offers (name OCR alone: ~66%).
  OCR takes ~3 minutes for 50 pages and is cached per page in `cache/ocr/` and `cache/tags/`.

## Favorites

The **Любими** tab keeps search phrases you buy often (e.g. „сирене“, „кафе lavazza“) and shows,
on one page, every current or upcoming offer that matches each of them, so you don't have to search
or scroll through the leaflets. Add one there, or with the star above search results. Favorites
are phrases rather than single offers because leaflet products change every week. They are kept
on the device (localStorage) and, once the list is shared, shared with it like the list items.

## Shared lists

The share button on the list screen makes the list shared: everyone who opens its link sees and
changes the same list, live. It uses Firebase Firestore on the free Spark plan (no card, so no
bill: at worst syncing pauses until the daily quota resets). `public/sync.js` stores each item as
its own document (favorites too, in a `favorites` collection next to `items`) and sends quantity
changes as increments, so two people editing at once don't
overwrite each other; phones keep working offline and catch up later. Item pictures stay on each
phone and are cut again from the leaflet page. Lists that aren't shared never load Firebase.

Access is "anyone with the link", like a Google Docs link: the list id is 128 random bits, and
`firestore.rules` lets a list be opened by id but never listed, and checks every item's shape and
size. The web config in `sync.js` is public by design.

Setup (once): paste `firestore.rules` into Firebase console → Firestore Database → **Rules** tab
(next to Data) → Publish. (`firebase deploy --only firestore:rules` failed for this project with
"HTTP 400, invalid argument" on CLI 11 and 14, while the Rules REST API accepted the same file.)
The browser API key is restricted to the site and localhost in Google Cloud console → APIs &
Services → Credentials; add any new address the app is served from there.

Local test without touching the real database: `firebase emulators:start --only firestore`, then
open `http://127.0.0.1:5173/?emulator`.

## MCP server (for Claude, ChatGPT and other AI assistants)

`mcp/` lets an AI assistant browse the leaflets: search offers, compare a product across stores,
find the biggest discounts, work out where a shopping list is cheapest, and put products on a
shared Листче list. It reads the data published on GitHub Pages (refreshed every 15 minutes), so it
needs no `npm run update`. Set `LISTCHE_DATA=./public/data` to use local data instead.
`add_to_list` is the only tool that writes: it needs the list's share link (or `LISTCHE_LIST` set
to it); `LISTCHE_FIRESTORE_EMULATOR=127.0.0.1:8080` sends its writes to the Firestore emulator.

| Tool | What it does |
| --- | --- |
| `list_brochures` | Current and upcoming leaflets, dates, offer counts, app links |
| `search_offers` | Search by name/brand/type; filter by store, price, discount; sort by relevance, price, price per kg/l, discount |
| `get_offer` | One offer, with its picture cut from the leaflet page |
| `compare_prices` | A product across Lidl, Kaufland and Billa, with price per kg/l |
| `top_deals` | Biggest discounts (percent or euros saved), optionally for a kind of product |
| `plan_basket` | A shopping list → cheapest split across stores and the total in each single store |
| `get_brochure_page` | Offers on a leaflet page, optionally with the page picture |
| `add_to_list` | Put offers (by id) and other products on a shared Листче shopping list; an offer already there gets its quantity raised |

Prompts: `weekly_menu_from_deals`, `cheapest_basket`.

**Local (stdio)** – Claude Code: `claude mcp add listche -- node /path/to/listche/mcp/stdio.js`.
Claude Desktop / Cursor (`mcpServers` in their config):

```json
{ "listche": { "command": "node", "args": ["/path/to/listche/mcp/stdio.js"] } }
```

**Remote (Streamable HTTP)** – `npm run mcp:http` serves `POST /mcp` on `$PORT` (default 8787),
stateless, no login. Host it on any Node service (Render, Fly.io, a VPS…) and add
`https://<host>/mcp` as a custom connector in claude.ai or ChatGPT. GitHub Pages cannot run it.

## Hosting (GitHub Pages)

`.github/workflows/refresh.yml` runs `npm run update` and publishes `public/` to GitHub Pages
every morning at 04:00 UTC, on every push to `main`, and on demand (Actions → Refresh leaflets →
Run workflow). Leaflet data is not committed; each run fetches it fresh (about 100 MB of page
images, Pages allows 1 GB). If a store fails to load, nothing is published and the site keeps
its last good version.

One-time setup: Settings → Pages → Source: **GitHub Actions**. Pages is free for public repos.

GitHub pauses scheduled workflows in repositories with no commits for 60 days. It emails a
warning first, and one click on **Enable workflow** in the Actions tab restarts it.

## Files

- `scripts/sources.js` – finds the current leaflets (Lidl/Kaufland: Schwarz leaflet API, Billa: Publitas)
- `scripts/fetch.js` – downloads page images and PDFs, writes `public/data/`, drops expired leaflets
- `scripts/pdf-products.js` – product detection from the PDF text layer
- `scripts/billa-ocr.js`, `scripts/words.js` – where Billa's offers are on each page (OCR)
- `scripts/billa-text.js` – exact Billa names and prices from the text version of the leaflet
- `scripts/billa-tags.js` – where Billa's offers are, from their price tags (finds the ones name OCR misses)
- `mcp/` – MCP server: `catalog.js` (data, search, unit prices), `server.js` (tools), `stdio.js` / `http.js` (transports)
- `public/` – the mobile web app (no build step); the list is stored on the device (localStorage)
  and, once shared, in Firestore (`public/sync.js`, rules in `firestore.rules`)
