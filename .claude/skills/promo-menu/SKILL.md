---
name: promo-menu
description: Plan a healthy, varied menu for a number of days, people and meals (breakfast, lunch, dinner, snack) built around the products and fruit on promotion in the current supermarket leaflets (listche MCP), delivered as a PDF in Bulgarian with full recipes and a priced shopping list. Uses the Billa leaflet and 2 people by default. Use whenever the user asks for a menu, meal plan, weekly menu, what to cook this week, "меню", "какво да готвим", "меню за седмицата", or meals based on what is on sale / in the brochure — even if they do not mention promotions or a PDF.
---

# Promo menu

Build a menu from the products on promotion in the current leaflets (listche MCP), then give a shopping list priced from those offers.

## 1. Get the parameters

| Parameter | Default | Ask if missing? |
|---|---|---|
| Store | **Billa** | No. Use another store (Lidl, Kaufland, or several) only when the user names it. |
| People | **2** | Yes, with 2 as the recommended answer. |
| Days | none | Yes. |
| Meals per day | none | Yes. Options: breakfast, lunch, dinner, snack (several can be picked). |

Ask for everything missing in **one** `AskUserQuestion` call (one question per missing parameter):

- "How many people?" — options: `2 (Recommended)`, `1`, `3`, `4`.
- "How many days?" — options: `3`, `5`, `7`, `Until the leaflet ends`.
- "Which meals each day?" — `multiSelect: true`, options: `Breakfast`, `Lunch`, `Dinner`, `Snack`.

Do not ask about anything the user already gave. Read common phrasings as answers: "седмично", "за седмицата" = 7 days; "за уикенда" = 2 days (Saturday–Sunday); "за двама" = 2 people; "до края на брошурата" = until the leaflet ends. Also take note of any diet, dislikes or allergies they mention, but do not ask about them.

## 2. Collect the offers

**Day 1 is tomorrow**, unless the user says otherwise (people plan before they shop). Leaflets switch often on Sunday/Monday, so this matters: a leaflet that ends before day 1 is useless, and one that starts on day 1 is the one to use.

1. `list_brochures` for the store(s). Note each leaflet's `start`/`end`; drop those that end before day 1. Billa often has a weekly leaflet plus a longer seasonal catalog; Lidl has extra themed leaflets — use all that are valid.
2. Pull the promoted food with **many small, targeted searches** run in parallel (`search_offers`, `stores` set, `limit: 5–10` for narrow words, up to 30 for the by-weight search). Big searches are counter-productive: an empty query with `limit: 100` returns 50–60k characters and still covers only a fraction of the leaflet, and words like "месо" or "плодове" match product *names*, not categories, so they find almost nothing. Every query word must match, so use short stems (`пилешк` finds "пилешко" and "пилешки").
   - **Sold by weight** — the best single search for fresh food: query `кг` (Billa, Kaufland) or `цена за kg` (Lidl), `sort: "price"`. It surfaces loose vegetables, fruit, meat and fish.
   - **Protein**: `пиле`, `пилешк`, `пуешк`, `свинск`, `телешк`, `кайма`, `риба`, `филе`, `сьомга`, `пъстърв`, `скумрия`, `лаврак`, `риба тон`, `яйца`.
   - **Dairy**: `кисело мляко`, `извара`, `сирене`, `кашкавал`, `скир`, `котидж`.
   - **Vegetables & legumes**: `домати`, `краставиц`, `чушк`, `картофи`, `моркови`, `зеле`, `тиква`, `спанак`, `броколи`, `гъби`, `печурк`, `леща`, `боб`, `нахут`.
   - **Grains**: `овесени`, `пълнозърнест`, `ориз`, `булгур`, `спагети`, `макарони` (not `паста` — it also finds toothpaste), `хляб`.
   - **Fruit** — easy to miss, search it separately: `ябълк`, `круш`, `банан`, `портокал`, `мандарин`, `клементин`, `киви`, `грозде`, `нар`, `ягод`, `боровинк`, `авокадо`, `фурми`.
   - Optionally one `top_deals` without a query (`limit: 30`) to spot the strongest discounts.
   If a staple has no offer, buy it at regular price (pantry list) rather than searching on. If a search result is too large to show, save it and filter it (e.g. with `jq`) rather than repeating it.
3. Drop offers whose `validTo` is before day 1 — older leaflets of the same store still show up in searches.
4. Keep only food usable in cooking. Drop drinks, non-food and alcohol; set aside sweets, chips, ready meals and processed meats — use them rarely, if at all (see "Healthy first" below).
5. Remove duplicates (the same product in two leaflets) — keep the one valid longest.
6. Read the price correctly:
   - **Per-kg offers** ("За 1 кг", "цена за kg", loose fish/meat/produce): `price` is per kg. listche's `unitPrice` is unreliable for these — ignore it. Record them as per-kg items in the JSON (see `references/menu-json.md`); the script multiplies by the weight you buy.
   - **"1 кг" as the quantity** is ambiguous (a 1 kg pack or a per-kg price): if the product is loose/weighed (meat, fish, fruit, vegetables), treat it as per kg. If a per-kg product is only sold as a whole piece or bag (e.g. a 3 kg bag of carrots), `kg` is the whole pack you must buy, not just what the menu uses.
   - **No quantity at all** (e.g. "СВИНСКО КАРЕ 3.48"): if the old price or the product type suggests per kg, treat it as per kg and say so in the notes.
   - **Conditional prices**: "цена за втория продукт", "2+1", "при покупка на 2", Lidl Plus / Kaufland Card prices — the printed price is not the price of one item. Use the normal price for one item, or skip the offer; never put the conditional price in the shopping list as if it were the unit price. Mention a card price in the notes if you use it.
   - **Prices that look like misreads** (e.g. minced meat 250 g for €0.49, far below anything similar): leave them out.
   - Offers without `oldPrice` are still leaflet offers; use them, they just add nothing to the savings.
7. Leave out unpriced picture-only offers (default); include them only if the leaflet gives too little to plan with, and say so.

## 3. Plan the menu

- **Promoted products are the backbone**: each lunch and dinner should be built around at least one promoted main ingredient (meat, fish, eggs, dairy, legumes, vegetables). Breakfasts and snacks should use promoted dairy, eggs, wholegrain bread or oats, and fruit where possible.
- **Healthy first.** No diet restrictions — meat, fish, dairy, vegetables, everything is fine — but lean towards balanced, mostly unprocessed food:
  - Prefer lean meat (chicken, turkey, lean pork/beef), fish at least twice a week (oily fish like сьомга or скумрия when on offer), eggs, legumes, dairy like кисело мляко, извара, сирене.
  - Every lunch and dinner has a vegetable part (salad, side or in the dish); aim for half the plate vegetables.
  - Prefer wholegrain (пълнозърнест хляб, кафяв ориз, овесени ядки, булгур) over white where available.
  - Cook by baking, stewing, grilling, boiling; keep frying, breaded and ready-made products, processed meats (salami, sausages, ham) and sweets occasional, not daily — even if they are the biggest discounts. A cheap promo is not a reason to put an unhealthy item on the menu.
  - If the promotions offer too few healthy options for a meal, use regular-price fresh produce or basics rather than an unhealthy promo item, and list them under "Not on promotion".
- **Fruit every day.** Include promoted fruit on every day of the menu, rotating between the fruits on offer: in breakfasts and snacks, or — when the user picked only lunch and/or dinner — as a dessert or in a salad with one of those meals. If no fruit is on promotion, say so and suggest seasonal fruit at regular price.
- Cook real, home-style meals that suit Bulgarian kitchens (e.g. пиле с картофи и салата, пълнени чушки, боб чорба, леща яхния, сьомга с броколи, омлет със зеленчуци, таратор, салата Шопска).
- **Reuse ingredients** across days so packs are used up (a 1 kg pack of chicken legs → two dinners; leftovers of dinner → next day's lunch is fine and should be marked).
- **Diversity.** Make the menu varied:
  - No dish repeats in the menu (planned leftovers excepted); breakfasts rotate too, not the same thing every day.
  - Rotate main proteins across the week (poultry, pork/beef, fish, eggs, legumes, cheese) and do not repeat one on consecutive days when the offers allow (planned leftovers do not count); include at least one meatless lunch or dinner every 3 days.
  - Vary vegetables, grains (картофи, ориз, паста, булгур, хляб) and cooking styles (soup, stew, oven, salad, grill), and mix Bulgarian classics with a few other cuisines (Mediterranean, Asian-style stir-fry, etc.).
- Scale portions to the number of people.
- **Several stores**: pick one main store for the bulk of the list (the one whose leaflet covers the whole menu period) and take from the other only clear wins — a product the main store lacks, or a clearly lower price. Fewer shops is better than saving a few cents. Give the store per line and suggest which trip buys what.
- **Validity**: every day of the menu must fall inside the offer's `validFrom`–`validTo`. If the requested days run past the leaflet end, tell the user which days rely on offers that will have ended and suggest either buying (non-perishables / freezable) up front or swapping those meals. If a leaflet is `upcoming`, say from which date its offers apply.
- Basics not on promotion (oil, salt, spices, flour, onions, garlic, etc.) are allowed; list them separately as "regular price / pantry".

## 4. Output: a PDF in Bulgarian

The result is a **PDF file in Bulgarian** with the menu, full recipes and the shopping list. Everything in it is Bulgarian: dish names, recipes, meal names (Закуска, Обяд, Междинно, Вечеря), notes. Product names stay as printed in the leaflet.

1. Write the menu as JSON following `references/menu-json.md` (read it first; it has a full example). Put it in the scratchpad / a temp folder, not in the project.
2. Build the PDF with the bundled script:
   ```bash
   node <skill-dir>/scripts/build_menu_pdf.mjs <menu.json> <out.pdf>
   ```
   It lays out the menu table, recipe cards and shopping list, works out the total and savings, and uses headless Chrome to print. If it prints "Menu JSON problems", fix the JSON and run it again. Add `--html <path>` to keep the HTML it prints from, if you want to check the layout without a PDF viewer.
   - Default output: `menu_<first-day>_<store>.pdf` (e.g. `menu_2026-12-14_billa.pdf`) in the current working directory, unless the user gave another place.
3. Open it for the user (`open <out.pdf>` on macOS) and reply in chat — in Bulgarian — with only a short summary: store, people, days, meals, promo total and savings, the average price per person per meal (from the script's output), any validity warnings, and the full path of the PDF. Then go to step 5.

What goes into the PDF:

- **Menu** — days as rows, meals as columns. Each cell: the dish, the promoted ingredients, the promoted fruit, "↺ от вечеря ден 2" for planned leftovers, and the **approximate price of the meal** (`cost` in the JSON, for all people; the script adds the price per person, the day total and the menu total). Estimate it from the amounts the meal actually uses, not whole packs — see `references/menu-json.md`.
- **Recipes** — a full recipe for every lunch and dinner and for any breakfast or snack that takes cooking (e.g. баница, палачинки, омлет). Each recipe has: servings for the number of people (double it when it is cooked for a leftover too), time, ingredients with exact quantities (mark promoted products with `"promo": true`), numbered steps that a home cook can follow without guessing (temperatures, times, order), and an optional tip (storage, leftovers, swaps). Trivial meals (кисело мляко с мед и орехи) need no recipe.
- **Shopping list (on promotion)** — product as in the leaflet, quantity to buy, price, old price, valid until, link. Quantity must cover the whole menu: packs as `count` ("2 × 1 кг"), per-kg products as `kg` (e.g. `"kg": 1.2` at €14.79/kg).
- **Not on promotion** — basics and fresh produce at regular price, with rough quantities.
- **Notes** — validity warnings (offers that end during the menu, upcoming leaflets).

## 5. Add to the Листче list (after approval)

When the menu is ready, ask the user whether to approve it and put the products on their Листче shopping list — use `AskUserQuestion` with options like `Добави промо продуктите`, `Добави всичко (и без промоция)`, `Промени менюто първо`, `Не`. Never add anything before the user says yes: `add_to_list` changes their real, shared list.

- If they want changes, swap the meals, rebuild the PDF and ask again.
- On yes, call `add_to_list` (listche MCP) once with all items:
  - Promo products by `offerId` (kept in the menu JSON), `qty` = number of packs. Per-kg products: `qty: 1` and the weight in `note` (e.g. "≈ 1,2 кг").
  - With "всичко", also the "not on promotion" products by `name` (e.g. "Лук 1 кг"); leave out spices, salt, oil and other pantry basics people usually have.
- The tool needs the list's share link. If it says no list is set, ask the user for it (in the app: Списък → Сподели → copy the link `https://lyuboto.github.io/listche/#/s/…`) and pass it as `list`. The list must be shared for this to work; a list that lives only on the phone cannot be reached.
- Report what was added, raised (already on the list) and skipped, and give the list link.

Afterwards, offer to: run `plan_basket` on the shopping list to compare with other stores, or swap any meal (then rebuild the PDF).

Do not invent offers: every product in the promo shopping list must come from a listche result in this session, with its real price and link.
