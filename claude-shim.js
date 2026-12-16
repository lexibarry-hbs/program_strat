// Stands in for the claude.ai artifact runtime, so the page runs unchanged on its own server.
// It provides window.claude.use("db" | "user" | "downloads") backed by this site's /api routes,
// with live updates pushed over Server-Sent Events.
(function () {
  "use strict";
  const CLIENT = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const META = { fromCache: false, hasPendingWrites: false };
  const err = (code, message) => Object.assign(new Error(message), { code, message });

  async function api(method, url, body) {
    let res;
    try {
      res = await fetch(url, {
        method,
        credentials: "same-origin",
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw err("unavailable", "Can't reach the server. Check your connection.");
    }
    if (res.status === 401) {
      location.href = "/login";
      throw err("permission_denied", "Sign in again.");
    }
    const j = await res.json().catch(() => null);
    if (!res.ok) throw err((j && j.code) || "unavailable", (j && j.message) || "The server refused the change.");
    return j;
  }

  // ---- local cache of collections, kept current by the event stream ----
  const cache = new Map(); // collection -> Map(id -> {data, version})
  const listeners = new Map(); // collection -> Set(fn)
  const docListeners = new Map(); // "col/id" -> Set(fn)
  const loaded = new Map(); // collection -> Promise

  const makeDocSnap = (id, rec) => ({
    id,
    exists: !!rec,
    data: () => (rec ? JSON.parse(JSON.stringify(rec.data)) : undefined),
    metadata: META,
  });
  function makeQuerySnap(col, changes) {
    const m = cache.get(col) || new Map();
    const ids = [...m.keys()].sort();
    const docs = ids.map((id) => makeDocSnap(id, m.get(id)));
    return { docs, size: docs.length, empty: !docs.length, metadata: META, docChanges: () => changes || docs.map((d, i) => ({ type: "added", doc: d, oldIndex: -1, newIndex: i })) };
  }
  function emit(col, id, change) {
    (listeners.get(col) || new Set()).forEach((fn) => { try { fn(makeQuerySnap(col, change ? [change] : null)); } catch (e) { console.error(e); } });
    const key = col + "/" + id;
    const rec = (cache.get(col) || new Map()).get(id);
    (docListeners.get(key) || new Set()).forEach((fn) => { try { fn(makeDocSnap(id, rec)); } catch (e) { console.error(e); } });
  }
  function apply(col, id, data, version) {
    const m = cache.get(col);
    if (!m) return;
    const had = m.has(id);
    if (data === null) m.delete(id);
    else m.set(id, { data, version });
    const type = data === null ? "removed" : had ? "modified" : "added";
    emit(col, id, { type, doc: makeDocSnap(id, data === null ? null : m.get(id)), oldIndex: -1, newIndex: -1 });
  }
  function load(col, force) {
    if (!force && loaded.has(col)) return loaded.get(col);
    const p = api("GET", "/api/collection?path=" + encodeURIComponent(col)).then((rows) => {
      cache.set(col, new Map(rows.map((r) => [r.id, { data: r.data, version: r.version }])));
      (listeners.get(col) || new Set()).forEach((fn) => { try { fn(makeQuerySnap(col)); } catch (e) { console.error(e); } });
      const m = cache.get(col);
      docListeners.forEach((set, key) => {
        if (key.slice(0, key.lastIndexOf("/")) !== col) return;
        const id = key.slice(key.lastIndexOf("/") + 1);
        set.forEach((fn) => fn(makeDocSnap(id, m.get(id))));
      });
    });
    loaded.set(col, p);
    p.catch(() => loaded.delete(col));
    return p;
  }

  // ---- event stream ----
  let es = null;
  function stream() {
    if (es) return;
    es = new EventSource("/api/events");
    let first = true;
    es.onopen = () => {
      if (!first) [...cache.keys()].forEach((c) => load(c, true)); // catch up on anything missed
      first = false;
    };
    es.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (!cache.has(m.collection)) return;
      apply(m.collection, m.id, m.deleted ? null : m.data, m.version);
    };
  }

  const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(15)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("").slice(0, 20);

  function docRef(col, id) {
    const p = col + "/" + id;
    return {
      id,
      path: p,
      async get() {
        const r = await api("GET", "/api/doc?path=" + encodeURIComponent(p));
        return makeDocSnap(id, r);
      },
      async set(data) {
        if (cache.has(col)) apply(col, id, JSON.parse(JSON.stringify(data)), 0);
        const r = await api("PUT", "/api/doc", { path: p, data, client: CLIENT });
        if (cache.has(col)) apply(col, id, r.data, r.version);
      },
      async update(data) {
        const r = await api("PATCH", "/api/doc", { path: p, data, client: CLIENT });
        if (cache.has(col)) apply(col, id, r.data, r.version);
      },
      async delete() {
        if (cache.has(col)) apply(col, id, null);
        await api("DELETE", "/api/doc?path=" + encodeURIComponent(p) + "&client=" + CLIENT);
      },
      async acquire() {
        return { acquired: true }; // single team; leases aren't needed here
      },
      onSnapshot(next, onError) {
        const key = p;
        if (!docListeners.has(key)) docListeners.set(key, new Set());
        docListeners.get(key).add(next);
        stream();
        load(col).then(() => next(makeDocSnap(id, (cache.get(col) || new Map()).get(id)))).catch((e) => onError && onError(e));
        return () => docListeners.get(key).delete(next);
      },
      collection(sub) {
        return colRef(p + "/" + sub);
      },
    };
  }

  function colRef(col) {
    const q = {
      path: col,
      doc(id) { return docRef(col, id || rid()); },
      async add(data) { const r = docRef(col, rid()); await r.set(data); return r; },
      where() { return q; }, // the page filters on the client; queries return the whole collection
      orderBy() { return q; },
      limit() { return q; },
      async get() { await load(col, true); return makeQuerySnap(col); },
      onSnapshot(next, onError) {
        if (!listeners.has(col)) listeners.set(col, new Set());
        listeners.get(col).add(next);
        stream();
        load(col).then(() => next(makeQuerySnap(col))).catch((e) => onError && onError(e));
        return () => listeners.get(col).delete(next);
      },
    };
    return q;
  }

  const db = {
    collection: (p) => colRef(p),
    doc: (p) => { const i = p.lastIndexOf("/"); return docRef(p.slice(0, i), p.slice(i + 1)); },
  };

  // ---- people ----
  let meP = null;
  const me = () => (meP = meP || api("GET", "/api/me"));
  const nameCache = {};
  const user = {
    async id() { return (await me()).id; },
    async me() { const m = await me(); return { id: m.id, name: m.name }; },
    async profiles(ids) {
      const need = (ids || []).filter((i) => i && !(i in nameCache));
      if (need.length) {
        const r = await api("GET", "/api/users?ids=" + encodeURIComponent(need.join(","))).catch(() => ({}));
        need.forEach((i) => (nameCache[i] = (r[i] && r[i].name) || ""));
      }
      return Object.fromEntries((ids || []).map((i) => [i, { id: i, name: nameCache[i] || "" }]));
    },
    async search() { return []; },
    isOwner: () => true,
    canEdit: () => true,
    can: async () => true,
  };

  // ---- downloads: a normal browser download ----
  const downloads = {
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const url = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement("a"), { href: url, download: filename || "download" });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
  };

  const caps = { db, user, downloads };
  window.claude = Object.freeze({ use: async (name) => caps[name] || null });
})();
