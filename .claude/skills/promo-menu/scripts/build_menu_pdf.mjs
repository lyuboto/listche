#!/usr/bin/env node
// Turn a menu JSON (see ../references/menu-json.md) into an A4 PDF in Bulgarian.
// Usage: node build_menu_pdf.mjs <menu.json> <out.pdf> [--html <out.html>]
// Needs Google Chrome (or Chromium / Edge); set CHROME=/path/to/browser to override.
import { readFileSync, writeFileSync, existsSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [, , inPath, outPath, ...rest] = process.argv;
if (!inPath || !outPath) {
  console.error("Usage: node build_menu_pdf.mjs <menu.json> <out.pdf> [--html <out.html>]");
  process.exit(2);
}
const htmlOut = rest[0] === "--html" ? rest[1] : null;
const m = JSON.parse(readFileSync(inPath, "utf8"));

// ---------- checks: fail loudly so the caller can fix the JSON ----------
const errors = [];
for (const k of ["title", "store", "people", "menu", "recipes", "shopping"]) if (m[k] == null) errors.push(`missing "${k}"`);
const recipeIds = new Set((m.recipes || []).map((r) => r.id));
(m.menu || []).forEach((d, i) =>
  (d.meals || []).forEach((x) => {
    if (x.recipeId && !recipeIds.has(x.recipeId)) errors.push(`day ${i + 1}: recipeId "${x.recipeId}" has no recipe`);
    if (!(typeof x.cost === "number" && x.cost >= 0)) errors.push(`day ${i + 1} ${x.meal}: "cost" (approximate EUR for the meal, all people) must be a number`);
  }),
);
(m.shopping || []).forEach((s, i) => {
  if (typeof s.price !== "number") errors.push(`shopping[${i}] "${s.name}": price must be a number`);
  if (s.kg != null && !(typeof s.kg === "number" && s.kg > 0)) errors.push(`shopping[${i}] "${s.name}": kg must be a positive number`);
  if (!s.link) errors.push(`shopping[${i}] "${s.name}": missing link`);
});
if (errors.length) {
  console.error("Menu JSON problems:\n- " + errors.join("\n- "));
  process.exit(1);
}

// ---------- helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const eur = (n) => (n == null ? "" : n.toFixed(2).replace(".", ",") + " €");
const DOW = ["неделя", "понеделник", "вторник", "сряда", "четвъртък", "петък", "събота"];
const fmtDate = (iso) => {
  if (!iso) return "";
  const d = new Date(iso + "T12:00:00");
  return `${DOW[d.getDay()]}, ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const shortDate = (iso) => (iso ? iso.slice(8, 10) + "." + iso.slice(5, 7) : "");
const recipeNo = new Map((m.recipes || []).map((r, i) => [r.id, i + 1]));

// Packs: price × count. Per-kg offers: price is per kg, × kg bought.
const qty = (s) => (s.kg != null ? s.kg : s.count ?? 1);
const kgTxt = (n) => String(+n.toFixed(2)).replace(".", ",") + " кг";
let total = 0, saved = 0;
for (const s of m.shopping) {
  total += s.price * qty(s);
  if (s.oldPrice) saved += (s.oldPrice - s.price) * qty(s);
}

// Approximate meal prices (Claude's estimate per meal, for all people).
const approx = (n) => "≈ " + eur(n);
const dayCost = (d) => d.meals.reduce((a, x) => a + x.cost, 0);
const mealCount = m.menu.reduce((a, d) => a + d.meals.length, 0);
const mealsTotal = m.menu.reduce((a, d) => a + dayCost(d), 0);
const perMealPerson = mealCount ? mealsTotal / mealCount / m.people : 0;

// ---------- sections ----------
const ORDER = ["закуска", "обяд", "междинно", "следобедна закуска", "снакс", "вечеря"];
const rank = (n) => { const i = ORDER.indexOf(String(n).toLowerCase()); return i < 0 ? 99 : i; };
const mealNames = [...new Set(m.menu.flatMap((d) => d.meals.map((x) => x.meal)))].sort((a, b) => rank(a) - rank(b));
const menuTable = `
<table class="menu">
  <thead><tr><th class="day">Ден</th>${mealNames.map((n) => `<th>${esc(n)}</th>`).join("")}</tr></thead>
  <tbody>${m.menu
    .map(
      (d, i) => `<tr${d.warning ? ' class="warn-row"' : ""}>
      <td class="day"><b>Ден ${d.day ?? i + 1}</b><br><span class="muted">${esc(fmtDate(d.date))}</span><div class="daycost">${approx(dayCost(d))}</div>${d.warning ? `<div class="warn">⚠ ${esc(d.warning)}</div>` : ""}</td>
      ${mealNames
        .map((n) => {
          const x = d.meals.find((y) => y.meal === n);
          if (!x) return "<td></td>";
          const no = x.recipeId ? recipeNo.get(x.recipeId) : null;
          return `<td><div class="dish">${esc(x.dish)}${no ? ` <span class="ref">→ р. ${no}</span>` : ""}</div>
            ${x.leftover ? `<div class="left">↺ ${esc(x.leftover === true ? "остатък" : x.leftover)}</div>` : ""}
            ${x.fruit ? `<div class="fruit">🍎 ${esc(x.fruit)}</div>` : ""}
            ${x.promo?.length ? `<div class="promo">${x.promo.map(esc).join(" · ")}</div>` : ""}
            <div class="cost">${approx(x.cost)}${m.people > 1 ? ` <span class="muted">(${eur(x.cost / m.people)}/човек)</span>` : ""}</div></td>`;
        })
        .join("")}
    </tr>`,
    )
    .join("")}</tbody>
  <tfoot><tr><td colspan="${mealNames.length + 1}" class="r"><b>Всички хранения ${approx(mealsTotal)}</b> <span class="muted">· средно ${eur(perMealPerson)} на човек за хранене</span></td></tr></tfoot>
</table>
<p class="muted small">Цената на храненето е приблизителна: използваното количество от всеки продукт по промо цена, а продуктите без промоция по обичайна цена. Сумата в списъка за пазаруване е различна, защото там се купуват цели опаковки.</p>`;

const recipes = m.recipes
  .map(
    (r, i) => `
<section class="recipe">
  <h3><span class="num">${i + 1}</span>${esc(r.name)}</h3>
  <div class="meta">${[r.servings ? `${r.servings} порции` : "", r.time ? `⏱ ${esc(r.time)}` : "", r.days ? esc(r.days) : ""].filter(Boolean).join(" · ")}</div>
  <div class="cols">
    <div class="ing"><h4>Продукти</h4><ul>${(r.ingredients || [])
      .map((x) => {
        const t = typeof x === "string" ? { text: x } : x;
        return `<li${t.promo ? ' class="p"' : ""}>${esc(t.text)}${t.promo ? ' <span class="tag">промо</span>' : ""}</li>`;
      })
      .join("")}</ul></div>
    <div class="steps"><h4>Приготвяне</h4><ol>${(r.steps || []).map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
    ${r.tip ? `<p class="tip">💡 ${esc(r.tip)}</p>` : ""}</div>
  </div>
</section>`,
  )
  .join("");

const shopping = `
<table class="shop">
  <thead><tr><th>Продукт</th><th>Количество</th><th class="r">Цена</th><th class="r">Стара</th><th>До</th>${m.shopping.some((s) => s.store) && m.storeCount > 1 ? "<th>Магазин</th>" : ""}</tr></thead>
  <tbody>${m.shopping
    .map(
      (s) => `<tr>
      <td><a href="${esc(s.link)}">${esc(s.name)}</a>${s.usedIn ? `<div class="muted small">${esc(Array.isArray(s.usedIn) ? s.usedIn.map((id) => (recipeNo.has(id) ? "р. " + recipeNo.get(id) : id)).join(", ") : s.usedIn)}</div>` : ""}</td>
      <td>${esc(s.quantity ?? (s.kg != null ? "≈ " + kgTxt(s.kg) : s.count ? s.count + " бр." : ""))}</td>
      <td class="r">${s.kg != null
        ? `${eur(s.price)}/кг<div class="muted small">${kgTxt(s.kg)} = ${eur(s.price * s.kg)}</div>`
        : `${eur(s.price)}${(s.count ?? 1) > 1 ? `<div class="muted small">× ${s.count} = ${eur(s.price * s.count)}</div>` : ""}`}</td>
      <td class="r muted"><s>${eur(s.oldPrice)}${s.kg != null && s.oldPrice ? "/кг" : ""}</s></td>
      <td>${esc(shortDate(s.validTo))}</td>
      ${m.shopping.some((x) => x.store) && m.storeCount > 1 ? `<td>${esc(s.store ?? "")}</td>` : ""}
    </tr>`,
    )
    .join("")}</tbody>
  <tfoot><tr><td colspan="2"><b>Общо промо продукти</b></td><td class="r"><b>${eur(total)}</b></td><td class="r save" colspan="3">спестявате ${eur(saved)}</td></tr></tfoot>
</table>`;

const pantry = m.pantry?.length
  ? `<h2>Без промоция / от килера</h2><ul class="pantry">${m.pantry.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>`
  : "";
const notes = m.notes?.length ? `<div class="notes">${m.notes.map((n) => `<p>⚠ ${esc(n)}</p>`).join("")}</div>` : "";

const html = `<!doctype html><html lang="bg"><head><meta charset="utf-8"><title>${esc(m.title)}</title>
<style>
  @page { size: A4; margin: 14mm 12mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; color: #1d2421; font-size: 10.5pt; line-height: 1.4; margin: 0; }
  h1 { font-size: 22pt; margin: 0 0 2mm; color: #1f5d3a; }
  h2 { font-size: 14pt; color: #1f5d3a; border-bottom: 2px solid #cfe3d6; padding-bottom: 1mm; margin: 7mm 0 3mm; }
  h3 { font-size: 12pt; margin: 0 0 1mm; display: flex; align-items: center; gap: 2mm; }
  h4 { font-size: 9.5pt; text-transform: uppercase; letter-spacing: .04em; color: #5b6b63; margin: 0 0 1mm; }
  a { color: #1f5d3a; text-decoration: none; }
  .muted { color: #6b7a72; } .small { font-size: 8.5pt; }
  .facts { display: flex; flex-wrap: wrap; gap: 2mm; margin: 3mm 0; }
  .facts span { background: #eef6f1; border-radius: 3mm; padding: 1mm 3mm; font-size: 9.5pt; }
  .summary { margin: 2mm 0; }
  .notes { background: #fff6e5; border-left: 3px solid #e0a12b; padding: 2mm 3mm; margin: 3mm 0; }
  .notes p { margin: 1mm 0; }
  table { width: 100%; border-collapse: collapse; }
  th { text-align: left; font-size: 9pt; color: #5b6b63; border-bottom: 1.5px solid #cfe3d6; padding: 1.5mm; }
  td { vertical-align: top; padding: 1.8mm 1.5mm; border-bottom: 1px solid #e6ece8; }
  tr { break-inside: avoid; }
  .menu td.day { width: 24mm; } .menu .dish { font-weight: 600; }
  .ref { font-weight: 400; color: #1f5d3a; font-size: 8.5pt; white-space: nowrap; }
  .promo { font-size: 8.5pt; color: #b0462b; margin-top: .5mm; }
  .fruit { font-size: 8.5pt; color: #3d7a2a; } .left { font-size: 8.5pt; color: #6b7a72; font-style: italic; }
  .cost { font-size: 8.5pt; color: #1f5d3a; font-weight: 600; margin-top: .5mm; } .cost .muted { font-weight: 400; }
  .daycost { font-size: 8.5pt; color: #1f5d3a; font-weight: 600; margin-top: .5mm; }
  .warn { font-size: 8pt; color: #a5650a; margin-top: 1mm; } .warn-row { background: #fffaf0; }
  .recipe { break-inside: avoid; border: 1px solid #e0e8e3; border-radius: 3mm; padding: 3mm 4mm; margin: 0 0 3.5mm; }
  .num { background: #1f5d3a; color: #fff; border-radius: 50%; width: 6.5mm; height: 6.5mm; display: inline-flex; align-items: center; justify-content: center; font-size: 9pt; flex: none; }
  .meta { font-size: 9pt; color: #6b7a72; margin-bottom: 2mm; }
  .cols { display: grid; grid-template-columns: 38% 1fr; gap: 5mm; }
  ul, ol { margin: 0; padding-left: 4.5mm; } li { margin: .6mm 0; }
  li.p { font-weight: 600; } .tag { font-size: 7pt; background: #fbe3dc; color: #b0462b; border-radius: 1.5mm; padding: 0 1.2mm; font-weight: 600; }
  .tip { font-size: 9pt; color: #4a5a52; margin: 2mm 0 0; }
  .r { text-align: right; white-space: nowrap; } .save { color: #1f5d3a; font-weight: 600; }
  .shop td { font-size: 9.5pt; }
  .pantry { columns: 3; font-size: 9.5pt; }
  .break { break-before: page; }
  .foot { margin-top: 6mm; font-size: 8.5pt; color: #6b7a72; }
</style></head><body>
  <h1>${esc(m.title)}</h1>
  <div class="facts"><span>🛒 ${esc(m.store)}</span><span>👥 ${m.people} ${m.people === 1 ? "човек" : "души"}</span>${m.days ? `<span>📅 ${m.days} ${m.days === 1 ? "ден" : "дни"}${m.dateFrom ? ` от ${esc(shortDate(m.dateFrom))}` : ""}</span>` : ""}${m.meals?.length ? `<span>🍽 ${m.meals.map(esc).join(", ")}</span>` : ""}<span>💶 ${eur(total)} промо · −${eur(saved)}</span><span>🍽 ${approx(perMealPerson)} на човек за хранене</span></div>
  ${m.summary ? `<p class="summary">${esc(m.summary)}</p>` : ""}
  ${notes}
  <h2>Меню</h2>
  ${menuTable}
  <h2 class="break">Рецепти</h2>
  ${recipes}
  <h2 class="break">Списък за пазаруване — промоции</h2>
  ${shopping}
  ${pantry}
  <p class="foot">Цените са от брошурите в Листче (${esc(m.dataDate ?? "")}). Отворете връзките, за да добавите продуктите към списъка си в Листче: https://lyuboto.github.io/listche/</p>
</body></html>`;

// ---------- render ----------
const dir = mkdtempSync(join(tmpdir(), "menu-pdf-"));
const htmlPath = htmlOut ? resolve(htmlOut) : join(dir, "menu.html");
writeFileSync(htmlPath, html);

const candidates = [
  process.env.CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const chrome = candidates.find((p) => existsSync(p));
if (!chrome) {
  console.error(`No Chrome/Chromium found. HTML written to ${htmlPath}; set CHROME=/path/to/browser and rerun.`);
  process.exit(3);
}
execFileSync(
  chrome,
  ["--headless=new", "--disable-gpu", "--no-pdf-header-footer", `--user-data-dir=${join(dir, "profile")}`, `--print-to-pdf=${resolve(outPath)}`, pathToFileURL(htmlPath).href],
  { stdio: "ignore", timeout: 60000 },
);
if (!existsSync(resolve(outPath))) {
  console.error("Chrome did not write the PDF.");
  process.exit(4);
}
console.log(JSON.stringify({ pdf: resolve(outPath), html: htmlPath, totalEur: +total.toFixed(2), savedEur: +saved.toFixed(2), mealsEur: +mealsTotal.toFixed(2), perMealPerPersonEur: +perMealPerson.toFixed(2), recipes: m.recipes.length, shoppingItems: m.shopping.length }));
