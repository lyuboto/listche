// Shared shopping lists on Firebase Firestore. Each item is its own document, so people editing
// at the same time only conflict when they change the same field of the same item, and quantity
// changes are sent as increments so two taps on two phones both count.
// Anyone with the list's link can read and change it; firestore.rules keeps lists unlistable.
// The SDK loads only when a list is shared, so the app works without it.
const SDK = "https://www.gstatic.com/firebasejs/13.3.0/";
// Public by design: it names the project, it does not grant access. firestore.rules does that.
const CONFIG = {
  apiKey: "AIzaSyB5HJ9deC0EJR2nfSv23bgMMsIPO1-01PU",
  authDomain: "listche.firebaseapp.com",
  projectId: "listche",
  storageBucket: "listche.firebasestorage.app",
  messagingSenderId: "543853756023",
  appId: "1:543853756023:web:120d87848499d774521072",
};

// What is shared. Pictures (`thumb`) stay on each phone: they are rebuilt from the leaflet page and `box`.
export const FIELDS = ["uid", "name", "brand", "quantity", "price", "oldPrice", "discount", "note", "store", "brochure", "page", "until", "box", "unnamed", "qty", "done", "added"];
export const isListId = (id) => /^[A-Za-z0-9_-]{22}$/.test(id || "");

export function newListId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16)); // 128 bits: not guessable
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function pick(item) {
  const out = {};
  for (const k of FIELDS) if (item[k] !== undefined) out[k] = item[k];
  return out;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const docId = (uid) => encodeURIComponent(uid); // uids contain "|" and "," but never need "/"

let sdk = null;
function firebase() {
  sdk ??= (async () => {
    const [{ initializeApp }, fs] = await Promise.all([import(`${SDK}firebase-app.js`), import(`${SDK}firebase-firestore.js`)]);
    const db = fs.initializeFirestore(initializeApp(CONFIG), {
      // Keeps the list and queued changes on the phone, so the shop's bad signal doesn't matter.
      localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
      ignoreUndefinedProperties: true,
    });
    // `?emulator` in the page URL talks to `firebase emulators:start` instead (local testing).
    if (new URLSearchParams(location.search).has("emulator")) fs.connectFirestoreEmulator(db, location.hostname, 8080);
    return { fs, db };
  })().catch((err) => {
    sdk = null; // offline before the SDK was ever cached: try again later
    throw err;
  });
  return sdk;
}

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);

// Creates the list on the server with these items. Waits for the server, so the link works for
// whoever opens it next.
export async function createList(id, items) {
  const { fs, db } = await withTimeout(firebase(), 15000);
  const batch = fs.writeBatch(db);
  batch.set(fs.doc(db, "lists", id), { created: fs.serverTimestamp() });
  for (const item of items.slice(0, 450)) batch.set(fs.doc(db, "lists", id, "items", docId(item.uid)), { ...pick(item), updatedAt: fs.serverTimestamp() });
  await withTimeout(batch.commit(), 15000);
}

// Follows list `id`: `onItems(items)` gets the whole list on every change (local ones included).
// `push(list)` sends what changed since the last call or snapshot. `known` is the list as last
// synced (the phone's saved copy), so items deleted elsewhere aren't uploaded again; pass [] to
// upload everything in the first push (joining a list with items of your own).
export function follow(id, { known, onItems, onError }) {
  const baseline = new Map(known.map((i) => [i.uid, pick(i)]));
  let api = null;
  let pending = null;
  let unsubscribe = null;
  let stopped = false;

  const fail = (err) => onError?.(err);
  const ref = (uid) => api.fs.doc(api.db, "lists", id, "items", docId(uid));

  function flush(list) {
    const { fs } = api;
    const seen = new Set();
    for (const item of list) {
      const cur = pick(item);
      const prev = baseline.get(item.uid);
      seen.add(item.uid);
      baseline.set(item.uid, cur);
      if (!prev) {
        fs.setDoc(ref(item.uid), { ...cur, updatedAt: fs.serverTimestamp() }).catch(fail);
        continue;
      }
      const changes = {};
      for (const k of FIELDS) {
        if (same(cur[k], prev[k])) continue;
        if (k === "qty" && Number.isInteger(cur.qty) && Number.isInteger(prev.qty)) changes.qty = fs.increment(cur.qty - prev.qty);
        else changes[k] = cur[k] === undefined ? fs.deleteField() : cur[k];
      }
      if (Object.keys(changes).length) fs.setDoc(ref(item.uid), { ...changes, updatedAt: fs.serverTimestamp() }, { merge: true }).catch(fail);
    }
    for (const uid of [...baseline.keys()]) {
      if (seen.has(uid)) continue;
      baseline.delete(uid);
      fs.deleteDoc(ref(uid)).catch(fail);
    }
  }

  function connect() {
    firebase().then(
      (loaded) => {
        if (stopped) return;
        api = loaded;
        const { fs, db } = api;
        if (pending) flush(pending); // before the first snapshot, so our own items are in it
        pending = null;
        unsubscribe = fs.onSnapshot(
          fs.collection(db, "lists", id, "items"),
          (snap) => {
            const items = snap.docs.map((d) => {
              const { updatedAt, ...data } = d.data();
              return data;
            }).filter((i) => typeof i.uid === "string" && typeof i.name === "string");
            baseline.clear();
            for (const i of items) baseline.set(i.uid, pick(i));
            onItems(items);
          },
          fail,
        );
      },
      (err) => {
        if (stopped) return;
        fail(err);
        window.addEventListener("online", connect, { once: true });
      },
    );
  }
  connect();

  return {
    push(list) {
      if (api) flush(list);
      else pending = list;
    },
    stop() {
      stopped = true;
      unsubscribe?.();
    },
  };
}
