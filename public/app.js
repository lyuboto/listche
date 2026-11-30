// Brochures: browse supermarket leaflets, tap a product to add it to the shopping list.
const STORES = { lidl: "Lidl", kaufland: "Kaufland", billa: "Billa" };
const LIST_KEY = "brochure.list.v1";
const PREFS_KEY = "brochure.prefs.v1";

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
const prefs = load(PREFS_KEY, { store: "all", showHot: false });
const saveList = () => {
  save(LIST_KEY, list);
  updateBadge();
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
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("active", a.dataset.tab === (parts[0] === "list" ? "list" : "home")));
  window.scrollTo(0, 0);
  $toast.classList.remove("show");
  if (parts[0] === "b" && parts[1]) return renderViewer(parts[1], Number(parts[2]) || null);
  if (parts[0] === "list") return renderList();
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
    const shown = all.filter((b) => prefs.store === "all" || b.store === prefs.store);
    grid.replaceChildren(
      ...shown.map((b) =>
        h("a", { class: "card", href: `#/b/${encodeURIComponent(b.id)}` },
          h("img", { src: b.cover, alt: "", loading: "lazy" }),
          h("div", { class: "meta" },
            h("span", { class: `store ${b.store}` }, STORES[b.store] || b.store),
            isDateTitle(b.title) ? null : h("span", { class: "title" }, b.title),
            h("span", { class: "sub" }, `${validity(b)} · ${b.pageCount} стр.`),
          ),
        ),
      ),
    );
  };
  if (!stores.includes(prefs.store)) prefs.store = "all";
  draw();
  $view.replaceChildren(chips, grid);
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
const uid = (doc, page, p) => `${doc.id}|${page.n}|${p.box.join(",")}`;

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
    h("h1", {}, "Списък за пазаруване"),
    h("button", { class: "icon-btn", "aria-label": "Сподели", title: "Сподели", onclick: shareList }, svg(ICON.share)),
  );
  const open = list.filter((i) => !i.done);
  const total = open.reduce((s, i) => s + (i.price ?? 0) * i.qty, 0);
  const unknown = open.filter((i) => i.price == null).length;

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
      form,
      h("div", { class: "empty" }, "Списъкът е празен.", h("br"), "Отвори брошура и докосни продукт, за да го добавиш."),
    );
    return;
  }

  const head = h("div", { class: "list-head" },
    h("span", { class: "total" }, "Общо ", h("b", {}, eur(total)), unknown ? ` + ${unknown} без цена` : ""),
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

  $view.replaceChildren(form, head, ...groups, actions);
}

function itemRow(item) {
  const manual = item.store === "other";
  const details = [item.brand, item.quantity].filter(Boolean).join(" · ");
  const nameEl = h("button", { class: "name", title: "Смени името", onclick: () => rename(item, nameEl) }, item.name);
  if (item.unnamed) nameEl.classList.add("unnamed");
  const row = h("div", { class: `item${item.done ? " done" : ""}${manual ? " manual" : ""}${item.unnamed ? " photo" : ""}` },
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
      : h("a", { href: `#/b/${encodeURIComponent(item.brochure)}/${item.page}`, "aria-label": "Виж в брошурата" },
          item.thumb ? h("img", { class: "thumb", src: item.thumb, alt: "" }) : h("div", { class: "thumb" }),
        ),
    h("div", { class: "info" },
      nameEl,
      (details || item.price != null) &&
        h("div", { class: "detail" },
          item.price != null ? h("span", { class: "price" }, eur(item.price)) : null,
          item.oldPrice != null ? h("span", { class: "old" }, eur(item.oldPrice)) : null,
          details ? ` ${item.price != null ? "· " : ""}${details}` : "",
        ),
      (item.note || item.until) &&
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

async function shareList() {
  const open = list.filter((i) => !i.done);
  if (!open.length) return toast("Няма продукти за споделяне");
  const lines = [];
  for (const store of [...Object.keys(STORES), "other"]) {
    const items = open.filter((i) => i.store === store);
    if (!items.length) continue;
    lines.push(`${STORES[store] || "Друго"}:`);
    for (const i of items) lines.push(`• ${i.qty > 1 ? `${i.qty}× ` : ""}${i.name}${i.price != null ? ` – ${eur(i.price)}` : ""}`);
    lines.push("");
  }
  const text = lines.join("\n").trim();
  try {
    if (navigator.share) await navigator.share({ title: "Списък за пазаруване", text });
    else {
      await navigator.clipboard.writeText(text);
      toast("Списъкът е копиран");
    }
  } catch {
    /* user cancelled */
  }
}

// ---------- boot ----------
updateBadge();
route();
if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("sw.js").catch(() => {});
