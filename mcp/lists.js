// Adds items to a shared Листче shopping list (Firestore lists/{id}/items, see public/sync.js and firestore.rules).
// Items are written in the same shape as the app writes them, so the app shows them as if tapped on the leaflet
// page: same uid (leaflet|page|tap area), so adding the same offer again raises its quantity instead of duplicating.
// Uses the Firestore REST API with the app's public web config; knowing the list's id is what gives access.
const PROJECT = "listche";
const API_KEY = "AIzaSyB5HJ9deC0EJR2nfSv23bgMMsIPO1-01PU"; // public, same as public/sync.js
// LISTCHE_FIRESTORE_EMULATOR=127.0.0.1:8080 talks to `firebase emulators:start` instead (testing).
const EMULATOR = process.env.LISTCHE_FIRESTORE_EMULATOR;
const BASE = EMULATOR ? `http://${EMULATOR}/v1` : "https://firestore.googleapis.com/v1";
const DB = `projects/${PROJECT}/databases/(default)/documents`; // document names start with this; :batchGet / :commit hang off it
const keyParam = EMULATOR ? "" : `?key=${API_KEY}`;

export const isListId = (id) => /^[A-Za-z0-9_-]{22}$/.test(id || "");

/** A list id from a share link ("…/listche/#/s/<id>") or the bare id; null if neither. */
export function parseListId(s) {
  const str = String(s || "").trim();
  const m = str.match(/#\/s\/([A-Za-z0-9_-]{22})(?:[/?#]|$)/);
  if (m) return m[1];
  return isListId(str) ? str : null;
}

const docId = (uid) => encodeURIComponent(uid); // as in public/sync.js

/** The list item the app would make for this offer (public/app.js addFromPage). */
export function offerItem(offer, qty, note) {
  const loose = /~m\d+$/.test(offer.id); // Billa offers not placed on the page: told apart by name
  const uid = `${offer.brochureId}|${offer.page}|${loose || !offer._box ? `~${offer.name.slice(0, 120)}` : offer._box.join(",")}`;
  return {
    uid,
    name: offer.name.slice(0, 200),
    brand: offer.brand?.slice(0, 200) ?? undefined,
    quantity: offer.quantity?.slice(0, 100) ?? undefined,
    price: offer.price ?? undefined,
    oldPrice: offer.oldPrice ?? undefined,
    discount: offer.discountPercent ? `-${offer.discountPercent}%` : undefined,
    note: note?.slice(0, 200) || undefined,
    store: offer.store,
    brochure: offer.brochureId,
    page: offer.page,
    until: offer.validTo ?? undefined,
    box: !loose && offer._box?.length === 4 ? offer._box : undefined,
    unnamed: undefined,
    qty,
    done: false,
    added: Date.now(),
  };
}

/** A product with no leaflet offer (bought at regular price), under "Друго" in the app. */
export function manualItem(name, qty, note) {
  const key = name.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 120);
  return { uid: `manual|${key}`, name: name.trim().slice(0, 200), note: note?.slice(0, 200) || undefined, store: "other", qty, done: false, added: Date.now() };
}

// ---------- Firestore REST ----------

function value(v) {
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (Number.isInteger(v)) return { integerValue: String(v) };
  if (typeof v === "number") return { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(value) } };
  throw new Error(`unsupported value ${v}`);
}
const fields = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, value(v)]));

async function call(path, body) {
  const res = await fetch(`${BASE}/${path}${keyParam}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) {
    let msg = text;
    try {
      msg = JSON.parse(text).error?.message || text;
    } catch {}
    throw new Error(`Firestore ${res.status}: ${msg}`.slice(0, 300));
  }
  return text ? JSON.parse(text) : {};
}

/**
 * Adds items to list `id`: new ones are created, ones already on the list get their quantity raised by `qty`
 * and are un-ticked. Returns { created: [...names], increased: [...names] }.
 */
export async function addItems(id, items) {
  if (!isListId(id)) throw new Error("Not a list id");
  // Same offer twice in one call: one write with the summed quantity.
  const byUid = new Map();
  for (const it of items) {
    const prev = byUid.get(it.uid);
    if (prev) prev.qty = Math.min(999, prev.qty + it.qty);
    else byUid.set(it.uid, { ...it });
  }
  const list = [...byUid.values()];
  const name = (it) => `${DB}/lists/${id}/items/${docId(it.uid)}`;

  // Which are already on the list?
  const got = await call(`${DB}:batchGet`, { documents: list.map(name) });
  const existing = new Set((Array.isArray(got) ? got : []).filter((r) => r.found).map((r) => r.found.name));

  const writes = list.map((it) => {
    const transforms = [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }];
    if (existing.has(name(it))) {
      return {
        update: { name: name(it), fields: { done: { booleanValue: false } } },
        updateMask: { fieldPaths: ["done"] },
        updateTransforms: [...transforms, { fieldPath: "qty", increment: { integerValue: String(it.qty) } }],
        currentDocument: { exists: true },
      };
    }
    return { update: { name: name(it), fields: fields(it) }, updateTransforms: transforms, currentDocument: { exists: false } };
  });
  for (let i = 0; i < writes.length; i += 400) await call(`${DB}:commit`, { writes: writes.slice(i, i + 400) });
  return {
    created: list.filter((it) => !existing.has(name(it))).map((it) => it.name),
    increased: list.filter((it) => existing.has(name(it))).map((it) => `${it.name} (+${it.qty})`),
  };
}
