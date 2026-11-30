# Листче

Browse the current Lidl, Kaufland and Billa (Bulgaria) leaflets on your phone and tap a product to add it to a shopping list. Free: no AI, no API keys.

```bash
npm install
npm run update   # download current leaflets + find products (~30 s)
npm start        # http://localhost:5173 (+ LAN URL for your phone)
```

`npm run update -- --store lidl` refreshes one store.

## How tapping works

- **Lidl, Kaufland** – their leaflet PDFs contain real text. `scripts/pdf-products.js` reads every
  name and price with its position: each big price is one offer; nearby text gives brand, name, pack
  size and old price; nearby photos widen the tap area. Prices are exact, never guessed.
  Taps on a photo next to a product go to the nearest product.
- **Billa** – its PDF is only pictures, so a tap saves a picture of that spot to the list;
  tap the name in the list to give it one.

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
- `public/` – the mobile web app (no build step); the list is stored on the device (localStorage)
