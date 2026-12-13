# Menu JSON for `scripts/build_menu_pdf.mjs`

All text in Bulgarian. Prices are numbers in EUR. The script computes the totals and savings itself, so do not add them.

```json
{
  "title": "Меню за 5 дни — Billa",
  "store": "Billa",
  "storeCount": 1,
  "people": 2,
  "days": 5,
  "dateFrom": "2026-12-14",
  "meals": ["Обяд", "Вечеря"],
  "dataDate": "13.12.2026",
  "summary": "Едно-две изречения: на какви промоции е построено менюто.",
  "notes": ["Ден 4–5: седмичната брошура на Billa изтича на 16.12 — купете рибата и месото до тогава и замразете."],
  "menu": [
    {
      "day": 1,
      "date": "2026-12-14",
      "warning": null,
      "meals": [
        { "meal": "Обяд", "dish": "Леща яхния със салата от зеле и моркови", "promo": ["леща", "зеле"], "leftover": null, "fruit": null, "cost": 2.2 },
        { "meal": "Вечеря", "dish": "Печено пилешко бутче с картофи и броколи", "recipeId": "r2", "promo": ["пилешки бут"], "cost": 2.6 }
      ]
    },
    {
      "day": 2,
      "date": "2026-12-15",
      "meals": [
        { "meal": "Закуска", "dish": "Овесена каша с кисело мляко", "fruit": "мандарини", "promo": ["кисело мляко", "мандарини"], "cost": 1.1 },
        { "meal": "Обяд", "dish": "Пилешко бутче със салата", "leftover": "от вечеря ден 1", "promo": [], "cost": 3.1 }
      ]
    }
  ],
  "recipes": [
    {
      "id": "r2",
      "name": "Печено пилешко бутче с картофи и броколи",
      "servings": 4,
      "time": "60 мин",
      "days": "Ден 1 (вечеря) + ден 2 (обяд)",
      "ingredients": [
        { "text": "1 кг пилешки бут", "promo": true },
        { "text": "800 г картофи" },
        "1 глава броколи",
        "2 с.л. зехтин, сол, червен пипер, чубрица"
      ],
      "steps": [
        "Загрейте фурната на 200 °C.",
        "Овкусете бутчетата с подправките и зехтина, наредете ги с нарязаните картофи в тава.",
        "Печете 45 мин, добавете броколите за последните 15 мин."
      ],
      "tip": "Половината оставете за обяд на следващия ден."
    }
  ],
  "shopping": [
    {
      "offerId": "billa-3595040~2~0",
      "name": "Пресен пилешки бут цял, Българска ферма",
      "quantity": "2 × 1 кг",
      "count": 2,
      "price": 1.99,
      "oldPrice": 3.06,
      "validTo": "2026-12-16",
      "store": "Billa",
      "link": "https://lyuboto.github.io/listche/#/b/billa-3595040/2",
      "usedIn": ["r2"]
    },
    {
      "offerId": "billa-3595040~30~4",
      "name": "Лаврак филе",
      "kg": 0.6,
      "price": 19.99,
      "validTo": "2026-12-16",
      "store": "Billa",
      "link": "https://lyuboto.github.io/listche/#/b/billa-3595040/30",
      "usedIn": ["r2"]
    }
  ],
  "pantry": ["зехтин", "картофи 1,5 кг", "лук 3 глави", "чесън", "подправки"]
}
```

Fields:

- `menu[].meals[].meal` — the meal names as shown in the table header: `Закуска`, `Обяд`, `Вечеря`, `Междинно` (snack). Use the same spelling every day; the columns are always ordered breakfast → lunch → snack → dinner.
- `cost` — **required** on every meal: the approximate price of that meal in EUR for **all people** (number, e.g. `3.4`). Count only what the meal uses: promo products at the promo price prorated by the amount used (250 g of a 500 g pack at €1.19 → €0.60; 0.6 kg at €1.99/kg → €1.19), products without promotion at a rough regular price (a guess is fine), pantry basics (oil, spices, salt) as a few cents to €0.30 in total, and the meal's fruit. A recipe cooked for two meals (leftovers) splits its cost between them. The script shows it in each cell with the price per person, sums it per day and for the whole menu, and gives the average per person per meal.
- `recipeId` — link to a recipe; leave it out for trivial meals and for leftovers.
- `leftover` — text such as "от вечеря ден 1" when the meal is a planned leftover.
- `fruit` — the promoted fruit eaten with that meal.
- `warning` — per day, e.g. "офертата за сьомга изтича на 16.12".
- `ingredients[]` — a string, or `{ "text", "promo": true }` to highlight promoted products.
- `shopping[].offerId` — the offer's `id` from the listche search results. Not shown in the PDF; it is what `add_to_list` needs to put the exact offer on the user's list.
- `shopping[].count` — number of packs; `price` and `oldPrice` are per pack. `quantity` is optional human text.
- `shopping[].kg` — for offers priced **per kg** (loose produce, meat, fish; "За 1 кг", "цена за kg"): the weight to buy. Then `price` and `oldPrice` are the per-kg prices exactly as in the leaflet, and the script shows "0,6 кг = 11,99 €" and adds that to the total. Do not prorate prices yourself. Use either `count` or `kg`, not both.
- `usedIn` — recipe ids that use the product, e.g. `["r2", "r5"]`; shown as recipe numbers. Free text ("закуски") is also fine.
- `storeCount` — set to 2+ when several stores are used; the shopping table then gets a "Магазин" column.
