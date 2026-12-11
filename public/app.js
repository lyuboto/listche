// Brochures: browse supermarket leaflets, tap a product to add it to the shopping list.
import { follow, followFavorites, favKey, createList, newListId, isListId, FIELDS } from "./sync.js";

const STORES = { lidl: "Lidl", kaufland: "Kaufland", billa: "Billa" };
const LIST_KEY = "brochure.list.v1";
const PREFS_KEY = "brochure.prefs.v1";
const SHARED_KEY = "brochure.shared.v1"; // { id, favs } of the shared list this phone follows; favs: its favorites are synced too
const FAV_KEY = "brochure.favorites.v1"; // search phrases the user watches, e.g. "кафе lavazza"

const $view = document.getElementById("view");
const $top = document.getElementById("topbar");
const $badge = document.getElementById("badge");
const $toast = document.getElementById("toast");

// ---------- tiny DOM helper (always textContent, never innerHTML for data) ----------
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const svg = (d, extra = "") => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = `<path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
  return s;
};
const ICON = {
  back: "M15 18l-6-6 6-6",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  check: "M5 12l5 5L20 7",
  share: "M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7M16 6l-4-4-4 4M12 2v13",
  star: "M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z",
};

// ---------- storage (safe if blocked) ----------
function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: keep working in memory */
  }
}
let list = load(LIST_KEY, []);
// Items saved before `box` was stored: it is the end of their uid.
for (const i of list) {
  const m = !i.box && /^.+\|\d+\|(-?[\d.]+(?:,-?[\d.]+){3})$/.exec(i.uid);
  if (m) i.box = m[1].split(",").map(Number);
}
const prefs = load(PREFS_KEY, { store: "all", showHot: false });

// Favorites are search phrases, not single offers: leaflets change every week, so "сирене"
// or "кафе lavazza" keeps finding the product in whichever store has it next.
// A shared list shares its favorites too.
let favorites = load(FAV_KEY, []);
const isFavorite = (q) => favorites.some((f) => favKey(f) === favKey(q));
const saveFavorites = () => {
  save(FAV_KEY, favorites);
  favSync?.push(favorites);
};
function addFavorite(q) {
  q = q.trim().replace(/\s+/g, " ").slice(0, 100);
  if (q.length < 2 || isFavorite(q)) return false;
  favorites.push(q);
  saveFavorites();
  return true;
}
function removeFavorite(q) {
  favorites = favorites.filter((f) => favKey(f) !== favKey(q));
  saveFavorites();
}
const saveList = () => {
  save(LIST_KEY, list);
  updateBadge();
  sync?.push(list);
};
function updateBadge() {
  const open = list.filter((i) => !i.done).length;
  $badge.hidden = !open;
  $badge.textContent = open;
}

// ---------- formatting ----------
const eur = (n) => (n == null ? "" : `${n.toFixed(2).replace(".", ",")} €`);
const date = (iso) => (iso ? iso.slice(8, 10) + "." + iso.slice(5, 7) : "");
const isDateTitle = (t) => /^\d{2}\.\d{2}\.\d{4}/.test(t || "");
const todayISO = () => new Date().toLocaleDateString("sv"); // YYYY-MM-DD in local time
const expired = (item) => Boolean(item.until && item.until < todayISO());
const upcoming = (b) => Boolean(b.start && b.start > todayISO());
function validity(b) {
  if (!b.start && !b.end) return "";
  return `${date(b.start)} – ${date(b.end)}`;
}

// ---------- data ----------
let indexCache = null;
const docCache = new Map();
async function getIndex() {
  if (!indexCache) {
    const res = await fetch("data/index.json", { cache: "no-cache" });
    indexCache = res.ok ? await res.json() : [];
  }
  return indexCache;
}
async function getBrochure(id) {
  if (!docCache.has(id)) {
    const res = await fetch(`data/b/${encodeURIComponent(id)}.json`, { cache: "no-cache" });
    if (!res.ok) throw new Error("not found");
    docCache.set(id, await res.json());
  }
  return docCache.get(id);
}

// ---------- toast ----------
let toastTimer;
function toast(message, action) {
  $toast.replaceChildren(h("span", { class: "msg" }, message));
  if (action) {
    $toast.append(
      h("button", {
        onclick: () => {
          action.run();
          $toast.classList.remove("show");
        },
      }, action.label),
    );
  }
  $toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove("show"), 3500);
}

// ---------- routing ----------
function route() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const tab = parts[0] === "list" || parts[0] === "fav" ? parts[0] : "home";
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("active", a.dataset.tab === tab));
  window.scrollTo(0, 0);
  $toast.classList.remove("show");
  if (parts[0] === "b" && parts[1]) return renderViewer(parts[1], Number(parts[2]) || null);
  if (parts[0] === "list") return renderList();
  if (parts[0] === "fav") return renderFavorites();
  if (parts[0] === "s") return renderJoin(parts[1]);
  return renderHome();
}
window.addEventListener("hashchange", route);

// ---------- home ----------
async function renderHome() {
  $top.replaceChildren(h("h1", {}, "Листче", h("small", {}, "Докосни продукт, за да го добавиш в списъка")));
  const all = await getIndex();
  if (!all.length) {
    $view.replaceChildren(h("div", { class: "empty" }, "Няма заредени брошури. Пусни ", h("code", {}, "npm run update"), "."));
    return;
  }
  const stores = [...new Set(all.map((b) => b.store))];
  const chips = h("div", { class: "chips" });
  const grid = h("div", { class: "grid" });
  const draw = () => {
    chips.replaceChildren(
      ...["all", ...stores].map((s) =>
        h("button", {
          class: "chip",
          "aria-pressed": String(prefs.store === s),
          onclick: () => {
            prefs.store = s;
            save(PREFS_KEY, prefs);
            draw();
          },
        }, s === "all" ? "Всички" : STORES[s] || s),
      ),
    );
    // Current leaflets first, then the ones that start later (e.g. next week's Billa).
    const shown = all
      .filter((b) => prefs.store === "all" || b.store === prefs.store)
      .sort((a, b) => upcoming(a) - upcoming(b));
    grid.replaceChildren(
      ...shown.map((b) =>
        h("a", { class: "card", href: `#/b/${encodeURIComponent(b.id)}` },
          h("img", { src: b.cover, alt: "", loading: "lazy" }),
          h("div", { class: "meta" },
            h("span", { class: `store ${b.store}` }, STORES[b.store] || b.store),
            isDateTitle(b.title) ? null : h("span", { class: "title" }, b.title),
            h("span", { class: "sub" }, upcoming(b) ? h("b", { class: "soon" }, "Предстояща · ") : null, `${validity(b)} · ${b.pageCount} стр.`),
          ),
        ),
      ),
    );
  };
  if (!stores.includes(prefs.store)) prefs.store = "all";
  draw();

  // Search across every current offer; while a query is typed, results replace the leaflet grid.
  const results = h("div", { class: "results", hidden: true });
  const input = h("input", {
    type: "search",
    placeholder: "Търси във всички брошури, напр. мляко",
    "aria-label": "Търси продукт",
    enterkeyhint: "search",
    autocomplete: "off",
  });
  let timer;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value.trim();
      prefs.query = q;
      save(PREFS_KEY, prefs);
      const searching = q.length >= 2;
      chips.hidden = grid.hidden = searching;
      results.hidden = !searching;
      if (!searching) return;
      const found = await searchOffers(q);
      // A slower, older search must not replace the results of what is typed now.
      if (input.value.trim() === q) renderResults(results, found, q);
    }, 150);
  });
  input.addEventListener("keydown", (e) => e.key === "Enter" && input.blur()); // closes the phone keyboard
  $view.replaceChildren(h("div", { class: "search" }, input), chips, grid, results);
  if (prefs.query) {
    input.value = prefs.query;
    input.dispatchEvent(new Event("input"));
  }
}

// ---------- search ----------
// One shared load: searches typed while the leaflets are still downloading wait for the same one.
let offersCache = null;
function allOffers() {
  offersCache ??= (async () => {
    const docs = await Promise.all((await getIndex()).map((b) => getBrochure(b.id).catch(() => null)));
    return docs.filter(Boolean).flatMap((doc) =>
      doc.pages.flatMap((page) =>
        // `more`: offers known to be in the leaflet but not found on the page, so they have no
        // tap area; they show the whole page.
        [...(page.products || []), ...(page.more || []).map((p) => ({ ...p, box: [0, 0, 100, 100], loose: true }))].map((p) => {
          const text = [p.brand, p.name, p.quantity].filter(Boolean).join(" ").toLowerCase();
          return { doc, page, p, text, fold: fold(text) };
        }),
      ),
    );
  })().catch((err) => {
    offersCache = null; // try again on the next search
    throw err;
  });
  return offersCache;
}

// Brands are printed in Latin in one leaflet and in Cyrillic in another ("Activia", "Активиа",
// "Активия"), so text is also compared in one script-neutral Latin spelling: Cyrillic is
// transliterated, and letters that the two spellings swap are made the same (c/k, y/i/j, w/v,
// doubled letters). All three examples become "aktivia".
const CYR2LAT = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sht", ъ: "a", ь: "i", ю: "iu", я: "ia", ё: "io", ѝ: "i" };
function fold(text) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // é → e, й → и (both become "i" below anyway)
    .replace(/[а-яё]/g, (c) => CYR2LAT[c] ?? c)
    .replace(/ph/g, "f")
    .replace(/t?zz|tz/g, "ts") // Lavazza → Лаваца, pizza → пица
    .replace(/sch/g, "sh")
    .replace(/ck/g, "k")
    .replace(/c(?!h)/g, "k")
    .replace(/q/g, "k")
    .replace(/x/g, "ks")
    .replace(/w/g, "v")
    .replace(/[yj]/g, "i")
    .replace(/([a-z])\1+/g, "$1");
}

// Every word must appear, as written or in the folded spelling; longer words lose their last
// letter so endings don't matter ("домати" finds "домат", "ябълки" finds "ябълка").
// Cheapest first, offers without a price last.
async function searchOffers(query) {
  const stem = (w) => (w.length >= 5 ? w.slice(0, -1) : w);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean).map((w) => [stem(w), stem(fold(w))]);
  return (await allOffers())
    .filter((o) => words.every(([w, f]) => o.text.includes(w) || o.fold.includes(f)))
    .sort((a, b) => (a.p.price ?? Infinity) - (b.p.price ?? Infinity));
}

function renderResults(el, found, query) {
  const star = favButton(query);
  if (!found.length) {
    el.replaceChildren(
      h("div", { class: "result-bar" }, h("span", { class: "result-count" }, `Няма оферти за „${query}“ тази седмица.`), star),
      h("p", { class: "empty" }, "Добави го в любими и ще го видиш там, щом се появи в брошура."),
    );
    return;
  }
  const shown = found.slice(0, 60);
  el.replaceChildren(
    h("div", { class: "result-bar" },
      h("span", { class: "result-count" }, found.length > shown.length ? `${found.length} оферти, първите ${shown.length}` : offerCount(found.length)),
      star,
    ),
    h("section", { class: "group" }, ...shown.map(resultRow)),
  );
}
const offerCount = (n) => `${n} ${n === 1 ? "оферта" : "оферти"}`;

// "Save this search as a favorite" toggle shown above search results.
function favButton(query) {
  const btn = h("button", { class: "fav-btn" });
  const draw = () => {
    const on = isFavorite(query);
    btn.setAttribute("aria-pressed", String(on));
    btn.replaceChildren(svg(ICON.star), on ? "В любими" : "Добави в любими");
  };
  btn.addEventListener("click", () => {
    if (isFavorite(query)) {
      removeFavorite(query);
      toast(`Премахнато от любими: ${query}`);
    } else {
      addFavorite(query);
      toast(`В любими: ${query}`, { label: "Виж", run: () => (location.hash = "#/fav") });
    }
    draw();
  });
  draw();
  return btn;
}

function resultRow({ doc, page, p }) {
  const img = h("img", { src: page.img, alt: "", loading: "lazy", decoding: "async" });
  // Show the product's box from the page image, scaled to fit the square.
  img.addEventListener("load", () => {
    const [x0, y0, x1, y1] = p.box;
    const w = ((x1 - x0) / 100) * img.naturalWidth;
    const hh = ((y1 - y0) / 100) * img.naturalHeight;
    const size = img.parentElement.clientWidth || 56;
    const scale = Math.min(size / w, size / hh);
    Object.assign(img.style, {
      width: `${img.naturalWidth * scale}px`,
      left: `${(size - w * scale) / 2 - (x0 / 100) * img.naturalWidth * scale}px`,
      top: `${(size - hh * scale) / 2 - (y0 / 100) * img.naturalHeight * scale}px`,
      opacity: 1,
    });
  }, { once: true });
  const added = () => list.some((i) => i.uid === uid(doc, page, p));
  const btn = h("button", { class: "add", "aria-label": `Добави ${p.name}` }, added() ? "✓" : "+");
  const row = h("div", { class: "result" },
    h("a", { class: "sthumb", href: `#/b/${encodeURIComponent(doc.id)}/${page.n}`, "aria-label": "Виж в брошурата" }, img),
    h("div", { class: "info" },
      h("div", { class: "name" }, p.name),
      h("div", { class: "detail" },
        p.price != null ? h("span", { class: "price" }, eur(p.price)) : null,
        p.oldPrice != null ? h("span", { class: "old" }, eur(p.oldPrice)) : null,
        [p.brand, p.quantity].filter(Boolean).length ? ` ${p.price != null ? "· " : ""}${[p.brand, p.quantity].filter(Boolean).join(" · ")}` : "",
      ),
      h("div", { class: "detail" }, h("span", { class: `store ${doc.store}` }, STORES[doc.store] || doc.store), upcoming(doc) ? ` от ${date(doc.start)} до ${date(doc.end)}` : ` до ${date(doc.end)}`, p.loose ? ` · ${p.pages ? `стр. ${p.pages[0]}–${p.pages[1]}` : `стр. ${page.n}`}` : null, p.note ? h("span", { class: "note" }, ` · ${p.note}`) : null),
    ),
    btn,
  );
  btn.addEventListener("click", () => {
    addFromPage(doc, page, p, img, null);
    btn.textContent = "✓";
  });
  return row;
}

// ---------- favorites ----------
// One page with every favorite that is in a current or upcoming leaflet, so there's no need to
// search for each one or scroll through the leaflets.
async function renderFavorites() {
  $top.replaceChildren(h("h1", {}, "Любими", h("small", {}, "Кои от любимите ти продукти са в брошурите")));
  const input = h("input", { placeholder: "Добави продукт, напр. кафе lavazza", enterkeyhint: "done", "aria-label": "Нов любим продукт", autocomplete: "off" });
  const form = h("form", {
    class: "add-form",
    onsubmit: (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (q.length < 2) return toast("Напиши поне 2 букви");
      if (!addFavorite(q)) return toast("Вече е в любими");
      renderFavorites().then(() => document.querySelector(".add-form input")?.focus());
    },
  }, input, h("button", { class: "btn", type: "submit" }, "Добави"));

  if (!favorites.length) {
    $view.replaceChildren(
      form,
      h("div", { class: "empty" },
        "Още нямаш любими.", h("br"),
        "Добави продукти, които купуваш често (напр. „сирене“, „кафе lavazza“), и тук ще виждаш кога и къде са в промоция.",
      ),
    );
    return;
  }
  $view.replaceChildren(form, h("div", { class: "empty" }, "Търся в брошурите…"));

  const found = await Promise.all(favorites.map(async (q) => [q, await searchOffers(q)]));
  if (!location.hash.startsWith("#/fav")) return; // left the page while loading
  const onOffer = found.filter(([, offers]) => offers.length);
  const missing = found.filter(([, offers]) => !offers.length);
  const remove = (q) => {
    removeFavorite(q);
    renderFavorites();
    toast(`Премахнато от любими: ${q}`, {
      label: "Отмени",
      run: () => {
        addFavorite(q);
        renderFavorites();
      },
    });
  };
  const removeBtn = (q) => h("button", { class: "fav-remove", "aria-label": `Премахни ${q} от любими`, title: "Премахни от любими", onclick: () => remove(q) }, "×");

  // Each favorite folds to one line with its number of offers; which ones are open is remembered.
  // A single favorite on offer is always open: there is nothing to scan past.
  const open = new Set(prefs.favOpen || []);
  const saveOpen = () => {
    prefs.favOpen = [...open].filter((q) => favorites.includes(q));
    save(PREFS_KEY, prefs);
  };
  const groups = onOffer.map(([q, offers]) => {
    const removeInSummary = removeBtn(q);
    removeInSummary.addEventListener("click", (e) => e.preventDefault()); // don't fold/unfold
    const section = h("details", { class: "group fav-group" },
      h("summary", {},
        h("span", { class: "fav-term" }, q),
        h("span", { class: "fav-count", "aria-label": offerCount(offers.length) }, String(offers.length)),
        removeInSummary,
      ),
    );
    // Rows are built the first time the group opens, so a long list of folded favorites stays light.
    const fill = () => {
      if (section.dataset.filled) return;
      section.dataset.filled = "1";
      const shown = offers.slice(0, 8);
      section.append(...shown.map(resultRow));
      if (offers.length > shown.length) {
        const more = h("button", { class: "more" }, `Покажи всички ${offers.length}`);
        more.addEventListener("click", () => more.replaceWith(...offers.slice(shown.length).map(resultRow)));
        section.append(more);
      }
    };
    if (onOffer.length === 1 || open.has(q)) {
      fill();
      section.open = true;
    }
    section.addEventListener("toggle", () => {
      if (section.open) fill();
      if (onOffer.length === 1) return;
      section.open ? open.add(q) : open.delete(q);
      saveOpen();
      allBtn && (allBtn.textContent = groups.every((g) => g.open) ? "Сгъни всички" : "Разгъни всички");
    });
    return section;
  });
  const allBtn = onOffer.length > 1
    ? h("button", {
        class: "link-btn",
        onclick: () => {
          const openAll = !groups.every((g) => g.open);
          groups.forEach((g) => (g.open = openAll));
        },
      }, groups.every((g) => g.open) ? "Сгъни всички" : "Разгъни всички")
    : null;

  const summary = h("p", { class: "result-count fav-summary" },
    h("span", {}, onOffer.length ? `${onOffer.length} от ${favorites.length} любими са в брошурите` : "Нито един от любимите ти продукти не е в брошурите тази седмица."),
    allBtn ?? "");
  const rest = missing.length
    ? h("section", { class: "fav-missing" },
        h("h3", {}, "Не са в брошурите сега"),
        h("div", { class: "chips wrap" }, ...missing.map(([q]) => h("span", { class: "chip static" }, q, removeBtn(q)))),
      )
    : null;
  $view.replaceChildren(form, summary, ...groups, rest ?? "");
}

// ---------- viewer ----------
async function renderViewer(id, startPage) {
  let doc;
  try {
    doc = await getBrochure(id);
  } catch {
    $view.replaceChildren(h("div", { class: "empty" }, "Брошурата не е намерена.", h("p", {}, h("a", { href: "#/" }, "Назад"))));
    return;
  }
  const pagesEl = h("div", { class: `pages${prefs.showHot ? " show-hot" : ""}` });
  const hotBtn = h("button", {
    class: "icon-btn",
    title: "Покажи продуктите",
    "aria-label": "Покажи продуктите",
    "aria-pressed": String(prefs.showHot),
    onclick: () => {
      prefs.showHot = !prefs.showHot;
      save(PREFS_KEY, prefs);
      hotBtn.setAttribute("aria-pressed", String(prefs.showHot));
      pagesEl.classList.toggle("show-hot", prefs.showHot);
    },
  }, svg(ICON.eye));
  const sub = isDateTitle(doc.title) ? validity(doc) : `${doc.title} · ${validity(doc)}`;
  $top.replaceChildren(
    h("a", { class: "icon-btn", href: "#/", "aria-label": "Назад" }, svg(ICON.back)),
    h("h1", {}, STORES[doc.store] || doc.store, h("small", {}, sub)),
    hotBtn,
  );

  const cropMode = doc.pages.every((pg) => !pg.products);
  if (cropMode) {
    pagesEl.append(h("p", { class: "hint" }, "Докосни продукт – ще запазим снимка му в списъка. Името можеш да го смениш после."));
  } else if (doc.ocr) {
    const exact = doc.pages.some((pg) => pg.products?.some((p) => p.price != null));
    pagesEl.append(
      h("p", { class: "hint" },
        exact
          ? "Продуктите без цена са разчетени автоматично и може да има грешки – докосни името в списъка, за да го поправиш."
          : "Имената са разчетени автоматично и може да има грешки – докосни името в списъка, за да го поправиш. Без цени.",
      ),
    );
  }
  for (const page of doc.pages) {
    const img = h("img", {
      src: page.img,
      alt: `Страница ${page.n}`,
      loading: page.n <= 2 || page.n === startPage ? "eager" : "lazy",
      decoding: "async",
      width: page.width || 1352,
      height: page.height || 1893,
    });
    const el = h("section", { class: "page", id: `p${page.n}` }, img, h("span", { class: "num" }, page.n));
    // Taps outside a product's text area (e.g. on its photo) go to the nearest product;
    // pages without product data save a picture of the tapped spot.
    el.addEventListener("click", (e) => {
      if (e.target.closest(".hot") && e.detail === 0) return; // keyboard: the button adds its own product
      const r = el.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * 100;
      const y = ((e.clientY - r.top) / r.height) * 100;
      if (!page.products) return addCrop(doc, page, img, x, y);
      // OCR misses some offers, so on those leaflets a tap outside every box saves a picture
      // rather than guessing the neighbouring product.
      const p = pickProduct(page.products, x, y, doc.ocr ? 0 : 14);
      if (p) addFromPage(doc, page, p, img, el.querySelector(`.hot[data-i="${page.products.indexOf(p)}"]`));
      else if (doc.ocr) addCrop(doc, page, img, x, y); // OCR misses some offers: keep a picture instead
      else toast("Няма продукт тук");
    });
    // Larger boxes first so smaller (more specific) ones sit on top.
    const products = [...(page.products || [])].sort((a, b) => area(b.box) - area(a.box));
    for (const p of products) {
      const [x0, y0, x1, y1] = p.box;
      const btn = h("button", {
        class: "hot",
        style: `left:${x0}%;top:${y0}%;width:${x1 - x0}%;height:${y1 - y0}%`,
        "aria-label": `Добави ${p.name}`,
        "data-i": page.products.indexOf(p),
        // Pointer taps are resolved by the page (overlapping boxes); keyboard Enter/Space adds this one.
        onclick: (e) => e.detail === 0 && addFromPage(doc, page, p, img, btn),
      });
      if (list.some((i) => i.uid === uid(doc, page, p))) btn.classList.add("added");
      el.append(btn);
    }
    pagesEl.append(el);
  }
  $view.replaceChildren(pagesEl);
  if (startPage) requestAnimationFrame(() => document.getElementById(`p${startPage}`)?.scrollIntoView());
}
const area = ([x0, y0, x1, y1]) => (x1 - x0) * (y1 - y0);

// Which product a tap at (x, y) in page % means. Each product has an exact core (its name and
// price) and a wider box that also guesses where its photo is; guessed boxes can overlap.
//  1. A tap on a product's core is that product.
//  2. Otherwise, among the products whose box contains the tap (or, if none, those within `reach`
//     page-%), the one whose core is closest wins. Photos sit left of or above their text and almost never
//     below it, so distance left/above counts less and distance below counts much more.
function pickProduct(products, x, y, reach = 14) {
  const core = (p) => p.core || p.box;
  const inside = (b) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
  const onCore = products.filter((p) => inside(core(p))).sort((a, b) => area(core(a)) - area(core(b)));
  if (onCore.length) return onCore[0];
  const dist = ([x0, y0, x1, y1]) =>
    Math.hypot(x < x0 ? (x0 - x) * 0.6 : Math.max(0, x - x1), y < y0 ? (y0 - y) * 0.6 : Math.max(0, y - y1) * 2.5);
  let candidates = products.filter((p) => inside(p.box));
  if (!candidates.length) candidates = products.filter((p) => dist(p.box) < reach);
  let best = null;
  for (const p of candidates) if (!best || dist(core(p)) < dist(core(best))) best = p;
  return best;
}

function addCrop(doc, page, img, x, y) {
  // A square about a third of the page wide, centred on the tap.
  const w = 34;
  const h = (w * (img.naturalWidth || 1)) / (img.naturalHeight || 1);
  const x0 = Math.min(Math.max(0, x - w / 2), 100 - w);
  const y0 = Math.min(Math.max(0, y - h / 2), 100 - h);
  const box = [x0, y0, x0 + w, y0 + h];
  navigator.vibrate?.(15);
  const item = {
    uid: `${doc.id}|${page.n}|crop|${Date.now()}`,
    name: `${STORES[doc.store] || doc.store}, стр. ${page.n}`,
    unnamed: true,
    store: doc.store,
    brochure: doc.id,
    page: page.n,
    until: doc.end,
    box,
    thumb: cropThumb(img, box, 320),
    qty: 1,
    done: false,
    added: Date.now(),
  };
  list.push(item);
  saveList();
  if (!item.thumb) whenLoaded(img, () => (item.thumb = cropThumb(img, box, 320)));
  toast("Добавено в списъка (снимка)", {
    label: "Отмени",
    run: () => {
      list = list.filter((i) => i !== item);
      saveList();
    },
  });
}
// Products are told apart by their tap area; offers without one (`loose`) by their name.
const uid = (doc, page, p) => `${doc.id}|${page.n}|${p.loose ? `~${p.name.slice(0, 120)}` : p.box.join(",")}`;

// The tapped page image may still be loading (lazy): make the picture once it arrives.
function whenLoaded(img, make) {
  img.addEventListener(
    "load",
    () => {
      make();
      saveList();
    },
    { once: true },
  );
}

function cropThumb(img, box, max = 200) {
  try {
    if (!img.complete || !img.naturalWidth) return null;
    const [x0, y0, x1, y1] = box;
    const sx = (x0 / 100) * img.naturalWidth;
    const sy = (y0 / 100) * img.naturalHeight;
    const sw = ((x1 - x0) / 100) * img.naturalWidth;
    const sh = ((y1 - y0) / 100) * img.naturalHeight;
    const scale = Math.min(1, max / Math.max(sw, sh));
    const c = document.createElement("canvas");
    c.width = Math.round(sw * scale);
    c.height = Math.round(sh * scale);
    c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.72);
  } catch {
    return null;
  }
}

function addFromPage(doc, page, p, img, btn) {
  const id = uid(doc, page, p);
  if (btn) {
    btn.classList.remove("pulse");
    void btn.offsetWidth; // restart animation
    btn.classList.add("pulse");
  }
  navigator.vibrate?.(15);
  const existing = list.find((i) => i.uid === id);
  if (existing) {
    existing.qty += 1;
    existing.done = false;
    saveList();
    toast(`${p.name} ×${existing.qty}`, {
      label: "Отмени",
      run: () => {
        existing.qty -= 1;
        saveList();
      },
    });
    return;
  }
  const item = {
    uid: id,
    name: p.name,
    brand: p.brand,
    quantity: p.quantity,
    price: p.price,
    oldPrice: p.oldPrice,
    discount: p.discount,
    note: p.note,
    store: doc.store,
    brochure: doc.id,
    page: page.n,
    until: doc.end,
    box: p.box,
    thumb: cropThumb(img, p.box),
    qty: 1,
    done: false,
    added: Date.now(),
  };
  list.push(item);
  saveList();
  if (!item.thumb) whenLoaded(img, () => (item.thumb = cropThumb(img, p.box)));
  btn?.classList.add("added");
  toast(`Добавено: ${p.name}${p.price != null ? ` · ${eur(p.price)}` : ""}`, {
    label: "Отмени",
    run: () => {
      list = list.filter((i) => i !== item);
      saveList();
      btn?.classList.remove("added");
    },
  });
}

// ---------- shopping list ----------
function renderList() {
  $top.replaceChildren(
    h("h1", {}, "Списък за пазаруване", shared ? h("small", {}, "Споделен · промените се виждат от всички") : null),
    h("button", {
      class: "icon-btn",
      "aria-label": "Сподели",
      title: "Сподели",
      "aria-pressed": String(sharePanel),
      onclick: () => {
        sharePanel = !sharePanel;
        renderList();
      },
    }, svg(ICON.share)),
  );
  const panel = sharePanel ? sharePanelEl() : null;
  const open = list.filter((i) => !i.done);
  // Prices of offers whose leaflet has ended no longer apply, so they stay out of the total.
  const current = open.filter((i) => !expired(i));
  const total = current.reduce((s, i) => s + (i.price ?? 0) * i.qty, 0);
  const unknown = current.filter((i) => i.price == null).length;
  const ended = open.length - current.length;

  const input = h("input", { placeholder: "Добави нещо друго…", enterkeyhint: "done", "aria-label": "Нов продукт" });
  const form = h("form", {
    class: "add-form",
    onsubmit: (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      list.push({ uid: `manual|${Date.now()}`, name, store: "other", qty: 1, done: false, added: Date.now() });
      saveList();
      renderList();
      document.querySelector(".add-form input")?.focus();
    },
  }, input, h("button", { class: "btn", type: "submit" }, "Добави"));

  if (!list.length) {
    $view.replaceChildren(
      panel ?? "",
      form,
      h("div", { class: "empty" }, "Списъкът е празен.", h("br"), "Отвори брошура и докосни продукт, за да го добавиш."),
    );
    return;
  }

  const head = h("div", { class: "list-head" },
    h("span", { class: "total" }, "Общо ", h("b", {}, eur(total)),
      [unknown && `${unknown} без цена`, ended && `${ended} с изтекла оферта`].filter(Boolean).map((t) => ` + ${t}`).join("")),
    h("span", { class: "total" }, `${open.length} от ${list.length}`),
  );

  const order = [...Object.keys(STORES), "other"];
  const groups = order
    .map((store) => [store, list.filter((i) => i.store === store)])
    .filter(([, items]) => items.length)
    .map(([store, items]) => {
      items.sort((a, b) => a.done - b.done || a.added - b.added);
      return h("section", { class: "group" },
        h("h2", {},
          store === "other" ? h("span", {}, "Друго") : h("span", { class: `store ${store}` }, STORES[store]),
          h("span", { class: "count" }, `${items.filter((i) => !i.done).length} за купуване`),
        ),
        ...items.map(itemRow),
      );
    });

  const actions = h("div", { class: "actions" },
    list.some((i) => i.done) &&
      h("button", {
        class: "btn ghost",
        onclick: () => {
          const removed = list.filter((i) => i.done);
          list = list.filter((i) => !i.done);
          saveList();
          renderList();
          toast(`Премахнати ${removed.length}`, {
            label: "Отмени",
            run: () => {
              list.push(...removed);
              saveList();
              renderList();
            },
          });
        },
      }, "Изчисти купените"),
  );

  $view.replaceChildren(panel ?? "", form, head, ...groups, actions);
}

function itemRow(item) {
  const manual = item.store === "other";
  const details = [item.brand, item.quantity].filter(Boolean).join(" · ");
  const nameEl = h("button", { class: "name", title: "Смени името", onclick: () => rename(item, nameEl) }, item.name);
  if (item.unnamed) nameEl.classList.add("unnamed");
  const old = !manual && expired(item);
  const thumb = item.thumb ? h("img", { class: "thumb", src: item.thumb, alt: "" }) : h("div", { class: "thumb" });
  if (!item.thumb && item.box && item.brochure && !manual && !old) fillThumb(item, thumb);
  const row = h("div", { class: `item${item.done ? " done" : ""}${manual ? " manual" : ""}${item.unnamed ? " photo" : ""}${old ? " expired" : ""}` },
    h("button", {
      class: "check",
      "aria-label": item.done ? "Отбележи като некупено" : "Отбележи като купено",
      onclick: () => {
        item.done = !item.done;
        saveList();
        renderList();
      },
    }, svg(ICON.check, 'stroke-width="3"')),
    manual
      ? null
      : old
        ? thumb // the leaflet is gone from the site, so there is nothing to link to
        : h("a", { href: `#/b/${encodeURIComponent(item.brochure)}/${item.page}`, "aria-label": "Виж в брошурата" }, thumb),
    h("div", { class: "info" },
      nameEl,
      (details || item.price != null) &&
        h("div", { class: "detail" },
          item.price != null ? h("span", { class: "price" }, eur(item.price)) : null,
          item.oldPrice != null ? h("span", { class: "old" }, eur(item.oldPrice)) : null,
          details ? ` ${item.price != null ? "· " : ""}${details}` : "",
        ),
      old
        ? h("div", { class: "detail" }, h("span", { class: "ended" }, `Офертата изтече на ${date(item.until)}`))
        : (item.note || item.until) &&
          h("div", { class: "detail" },
            item.note ? h("span", { class: "note" }, item.note) : null,
            item.note && item.until ? " · " : "",
            item.until ? `до ${date(item.until)}` : "",
          ),
    ),
    h("div", { class: "qty" },
      h("button", {
        "aria-label": item.qty > 1 ? "По-малко" : "Премахни",
        onclick: () => {
          if (item.qty > 1) item.qty -= 1;
          else {
            list = list.filter((i) => i !== item);
            toast(`Премахнато: ${item.name}`, {
              label: "Отмени",
              run: () => {
                list.push(item);
                saveList();
                renderList();
              },
            });
          }
          saveList();
          renderList();
        },
      }, item.qty > 1 ? "−" : "×"),
      h("span", {}, item.qty),
      h("button", {
        "aria-label": "Повече",
        onclick: () => {
          item.qty += 1;
          saveList();
          renderList();
        },
      }, "+"),
    ),
  );
  return row;
}

function rename(item, el) {
  const input = h("input", { class: "rename", value: item.unnamed ? "" : item.name, placeholder: "Какво е това?", enterkeyhint: "done" });
  const commit = () => {
    const v = input.value.trim();
    if (v) {
      item.name = v;
      item.unnamed = false;
      saveList();
    }
    renderList();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
    if (e.key === "Escape") renderList();
  });
  input.addEventListener("blur", commit, { once: true });
  el.replaceWith(input);
  input.focus();
}

// Pictures of items added on another phone: cut again from the leaflet page.
const thumbJobs = new Map();
function fillThumb(item, el) {
  if (!thumbJobs.has(item.uid)) {
    thumbJobs.set(item.uid, (async () => {
      const doc = await getBrochure(item.brochure);
      const page = doc.pages.find((pg) => pg.n === item.page);
      if (!page) return null;
      const img = new Image();
      img.src = page.img;
      await img.decode();
      return cropThumb(img, item.box, item.unnamed ? 320 : 200);
    })().catch(() => null));
  }
  thumbJobs.get(item.uid).then((src) => {
    if (!src) return;
    item.thumb = src;
    save(LIST_KEY, list);
    el.replaceWith(h("img", { class: "thumb", src, alt: "" }));
  });
}

// ---------- shared list ----------
let shared = load(SHARED_KEY, null);
let sync = null;
let favSync = null;
let sharePanel = false;
let creating = false;
let staleView = false;
let lastSyncWarning = 0;

function startSync(id, known, knownFavorites) {
  sync = follow(id, { known, onItems: applyRemote, onError: syncError });
  sync.push(list); // uploads whatever `known` doesn't have
  favSync = followFavorites(id, { known: knownFavorites, onFavorites: applyRemoteFavorites, onError: syncError });
  favSync.push(favorites);
  if (!shared.favs) save(SHARED_KEY, (shared = { ...shared, favs: true }));
}

function stopSync() {
  sync?.stop();
  favSync?.stop();
  sync = favSync = null;
}

function applyRemoteFavorites(remote) {
  if (JSON.stringify(remote) === JSON.stringify(favorites)) return; // our own change coming back
  favorites = remote;
  save(FAV_KEY, favorites);
  refreshView();
}

// Another phone (or our own queued change) changed the list. Items keep their objects, so open
// undo toasts still act on the right item, and keep their local pictures.
function applyRemote(items) {
  const mine = new Map(list.map((i) => [i.uid, i]));
  list = items.map((remote) => {
    const item = mine.get(remote.uid);
    if (!item) return remote;
    for (const k of FIELDS) {
      if (k in remote) item[k] = remote[k];
      else delete item[k];
    }
    return item;
  });
  save(LIST_KEY, list);
  updateBadge();
  refreshView();
}

// Redraws the list or favorites page after a change from another phone.
const syncedView = () => (location.hash.startsWith("#/list") ? renderList : location.hash.startsWith("#/fav") ? renderFavorites : null);
const typing = () => document.activeElement?.tagName === "INPUT" && $view.contains(document.activeElement);
function refreshView() {
  const render = syncedView();
  if (!render) return;
  if (typing()) staleView = true; // don't wipe what is being typed; redraw when it loses focus
  else render();
}
$view.addEventListener("focusout", () =>
  setTimeout(() => {
    const render = syncedView();
    if (staleView && render && !typing()) {
      staleView = false;
      render();
    }
  }),
);

function syncError(err) {
  console.warn("Shared list:", err);
  if (Date.now() - lastSyncWarning < 30000) return;
  lastSyncWarning = Date.now();
  toast(err?.code === "permission-denied" ? "Споделеният списък не прие промяната" : "Няма връзка със споделения списък – ще опитам пак");
}

const listLink = (id) => `${location.origin}${location.pathname}#/s/${id}`;

async function startSharing() {
  if (creating) return;
  creating = true;
  renderList();
  const id = newListId();
  try {
    await createList(id, list, favorites);
  } catch (err) {
    console.warn("Share:", err);
    creating = false;
    renderList();
    toast("Не успях да споделя списъка. Провери връзката.");
    return;
  }
  creating = false;
  shared = { id };
  save(SHARED_KEY, shared);
  startSync(id, list, favorites);
  renderList();
  toast("Списъкът е споделен – изпрати връзката");
}

function stopSharing() {
  stopSync(); // this phone keeps its copy of the list and favorites
  shared = null;
  save(SHARED_KEY, null);
  sharePanel = false;
  renderList();
  toast("Списъкът вече е само на този телефон");
}

function sharePanelEl() {
  if (shared) {
    return h("div", { class: "share-panel" },
      h("p", {}, h("b", {}, "Споделен списък. "), "Всеки с връзката вижда и променя същия списък и любими."),
      h("input", { class: "share-link", readonly: true, value: listLink(shared.id), "aria-label": "Връзка към списъка", onfocus: (e) => e.target.select() }),
      h("div", { class: "actions" },
        h("button", { class: "btn", onclick: sendLink }, "Изпрати връзката"),
        h("button", { class: "btn ghost", onclick: sendText }, "Като текст"),
        h("button", { class: "btn ghost", onclick: stopSharing }, "Спри на този телефон"),
      ),
    );
  }
  return h("div", { class: "share-panel" },
    h("p", {}, "Пазарувайте заедно: всеки с връзката вижда и променя същия списък и любими, а промените идват веднага."),
    h("div", { class: "actions" },
      h("button", { class: "btn", disabled: creating, onclick: startSharing }, creating ? "Споделям…" : "Сподели списъка"),
      h("button", { class: "btn ghost", onclick: sendText }, "Изпрати като текст"),
    ),
  );
}

function listText() {
  const open = list.filter((i) => !i.done);
  const lines = [];
  for (const store of [...Object.keys(STORES), "other"]) {
    const items = open.filter((i) => i.store === store);
    if (!items.length) continue;
    lines.push(`${STORES[store] || "Друго"}:`);
    for (const i of items) lines.push(`• ${i.qty > 1 ? `${i.qty}× ` : ""}${i.name}${i.price != null ? ` – ${eur(i.price)}` : ""}`);
    lines.push("");
  }
  return lines.join("\n").trim();
}

async function sendText() {
  const text = listText();
  if (!text) return toast("Няма продукти за споделяне");
  await shareOrCopy({ title: "Списък за пазаруване", text }, "Списъкът е копиран");
}

async function sendLink() {
  await shareOrCopy({ title: "Списък за пазаруване", text: "Нашият списък за пазаруване в Листче", url: listLink(shared.id) }, "Връзката е копирана");
}

async function shareOrCopy(data, copied) {
  try {
    if (navigator.share) return await navigator.share(data);
    await navigator.clipboard.writeText([data.text, data.url].filter(Boolean).join("\n"));
    toast(copied);
  } catch (err) {
    if (err?.name !== "AbortError") toast("Копирай го ръчно"); // e.g. no clipboard over plain http
  }
}

function renderJoin(id) {
  $top.replaceChildren(h("h1", {}, "Споделен списък"));
  if (!isListId(id)) {
    $view.replaceChildren(h("div", { class: "empty" }, "Връзката не е пълна или е грешна."));
    return;
  }
  if (shared?.id === id) return location.replace("#/list");
  const mine = [
    list.length && `${list.length} ${list.length === 1 ? "продукт" : "продукта"} от твоя списък`,
    favorites.length && `${favorites.length} от твоите любими`,
  ].filter(Boolean);
  const note = shared
    ? "Този телефон ще спре да следи другия споделен списък. Той остава за останалите."
    : mine.length
      ? `${mine.join(" и ")} ще бъдат добавени в него.`
      : null;
  $view.replaceChildren(
    h("div", { class: "share-panel" },
      h("p", {}, "Някой сподели с теб списък за пазаруване. Всеки с връзката вижда и променя същия списък и любими."),
      note && h("p", { class: "muted" }, note),
      h("div", { class: "actions" },
        h("button", { class: "btn", onclick: () => join(id) }, "Присъедини се"),
        h("a", { class: "btn ghost", href: "#/list" }, "Не сега"),
      ),
    ),
  );
}

function join(id) {
  if (shared) list = favorites = []; // switching lists: the old one stays on the server for the others
  stopSync();
  shared = { id };
  save(SHARED_KEY, shared);
  save(LIST_KEY, list);
  save(FAV_KEY, favorites);
  updateBadge();
  startSync(id, [], []); // [] = upload this phone's own items and favorites into the shared list
  location.replace("#/list");
}

// ---------- boot ----------
// A list shared before favorites were shared: upload this phone's favorites into it once.
if (shared?.id) startSync(shared.id, list, shared.favs ? favorites : []);
updateBadge();
route();
if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
