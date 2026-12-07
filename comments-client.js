/* ==========================================================================
   Shared Comment Store Client (Google Apps Script + Local Fallback)
   Used by both mikegofficial/3d-render and mikegofficial/house-floorplan
   ========================================================================== */
(function () {
  const cfg = window.HOUSE_COMMENTS_CONFIG || { site: "floorplan", endpoint: "", requirePasscode: true };
  const PASS_KEY = "house_comments_pass_v1";
  const AUTHOR_KEY = "house_comments_author_v1";
  const LOCAL_KEY = `house_comments_local_v1_${cfg.site}`;

  // Capture ?pass=... from URL on first load and persist in localStorage
  try {
    const params = new URLSearchParams(window.location.search);
    const urlPass = params.get("pass");
    if (urlPass) {
      localStorage.setItem(PASS_KEY, urlPass.trim());
    }
  } catch (_) {}

  const store = {
    site: cfg.site || "floorplan",
    endpoint: (cfg.endpoint || "").trim(),
    requirePasscode: cfg.requirePasscode !== false,
    comments: [],
    loading: false,
    loaded: false,
    unlocked: false,
    authError: "",
    syncError: "",
    listeners: new Set(),
  };

  function notify() {
    for (const fn of store.listeners) {
      try { fn(store); } catch (err) { console.error(err); }
    }
  }

  function getPasscode() {
    try { return localStorage.getItem(PASS_KEY) || ""; } catch (_) { return ""; }
  }

  function setPasscode(pass) {
    try {
      if (pass) localStorage.setItem(PASS_KEY, pass.trim());
      else localStorage.removeItem(PASS_KEY);
    } catch (_) {}
    store.authError = "";
  }

  function getAuthor() {
    try { return localStorage.getItem(AUTHOR_KEY) || "Kelsey"; } catch (_) { return "Kelsey"; }
  }

  function setAuthor(name) {
    const clean = String(name || "").trim().slice(0, 40) || "Kelsey";
    try { localStorage.setItem(AUTHOR_KEY, clean); } catch (_) {}
    notify();
    return clean;
  }

  function isConfigured() {
    return Boolean(store.endpoint);
  }

  function readLocal() {
    try {
      const raw = localStorage.getItem(LOCAL_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  function writeLocal(list) {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(list)); } catch (_) {}
  }

  async function load() {
    store.syncError = "";
    const pass = getPasscode();

    if (!isConfigured()) {
      if (store.requirePasscode) {
        if (!pass) {
          store.unlocked = false;
          store.loaded = true;
          store.loading = false;
          notify();
          return { ok: false, error: "passcode_required" };
        }
        if (pass !== "jellybones") {
          store.unlocked = false;
          store.authError = "Incorrect passcode. Please try again.";
          store.loaded = true;
          store.loading = false;
          notify();
          return { ok: false, error: "unauthorized" };
        }
      }
      store.comments = readLocal();
      store.unlocked = true;
      store.authError = "";
      store.loaded = true;
      store.loading = false;
      notify();
      return { ok: true, local: true };
    }

    if (store.requirePasscode && !pass) {
      store.unlocked = false;
      store.loaded = true;
      store.loading = false;
      notify();
      return { ok: false, error: "passcode_required" };
    }

    store.loading = true;
    notify();
    try {
      const qs = new URLSearchParams({ site: store.site });
      if (pass) qs.set("pass", pass);
      const res = await fetch(`${store.endpoint}?${qs.toString()}`, { method: "GET" });
      const data = await res.json();
      if (!data.ok) {
        if (data.error === "unauthorized") {
          store.unlocked = false;
          store.authError = "Incorrect passcode. Please try again.";
        } else {
          store.syncError = data.error || "Failed to load comments.";
        }
        store.loading = false;
        store.loaded = true;
        notify();
        return data;
      }
      store.comments = Array.isArray(data.comments) ? data.comments : [];
      store.unlocked = true;
      store.authError = "";
      store.loaded = true;
      store.loading = false;
      notify();
      return { ok: true };
    } catch (err) {
      store.syncError = "Could not reach comments server.";
      store.loading = false;
      store.loaded = true;
      notify();
      return { ok: false, error: String(err) };
    }
  }

  async function postAction(payload) {
    if (!isConfigured()) {
      return { ok: true, local: true };
    }
    const body = Object.assign({}, payload, { pass: getPasscode(), site: store.site });
    const res = await fetch(store.endpoint, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(body),
    });
    return await res.json();
  }

  async function create({ target, targetLabel, x = null, y = null, body }) {
    const cleanBody = String(body || "").trim();
    if (!cleanBody) return { ok: false, error: "empty_body" };

    const comment = {
      id: "c_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      created_at: new Date().toISOString(),
      site: store.site,
      target: String(target || ""),
      x: x === null || x === undefined ? null : Math.round(Number(x) * 100) / 100,
      y: y === null || y === undefined ? null : Math.round(Number(y) * 100) / 100,
      author: getAuthor(),
      body: cleanBody,
      parent_id: "",
      resolved: false,
    };

    store.comments.push(comment);
    if (!isConfigured()) writeLocal(store.comments);
    notify();

    if (isConfigured()) {
      try {
        const resp = await postAction({
          action: "create",
          id: comment.id,
          created_at: comment.created_at,
          target: comment.target,
          target_label: targetLabel || comment.target,
          x: comment.x,
          y: comment.y,
          author: comment.author,
          body: comment.body,
        });
        if (!resp.ok) {
          store.comments = store.comments.filter((c) => c.id !== comment.id);
          store.syncError = resp.error === "unauthorized" ? "Passcode rejected." : (resp.error || "Save failed");
          notify();
          return resp;
        }
      } catch (err) {
        store.comments = store.comments.filter((c) => c.id !== comment.id);
        store.syncError = "Network error while saving comment.";
        notify();
        return { ok: false, error: String(err) };
      }
    }
    return { ok: true, comment };
  }

  async function reply({ parentId, target, targetLabel, body }) {
    const cleanBody = String(body || "").trim();
    if (!cleanBody || !parentId) return { ok: false, error: "empty_body" };

    const comment = {
      id: "r_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      created_at: new Date().toISOString(),
      site: store.site,
      target: String(target || ""),
      x: null,
      y: null,
      author: getAuthor(),
      body: cleanBody,
      parent_id: String(parentId),
      resolved: false,
    };

    store.comments.push(comment);
    if (!isConfigured()) writeLocal(store.comments);
    notify();

    if (isConfigured()) {
      try {
        const resp = await postAction({
          action: "reply",
          id: comment.id,
          created_at: comment.created_at,
          target: comment.target,
          target_label: targetLabel || comment.target,
          parent_id: comment.parent_id,
          author: comment.author,
          body: comment.body,
        });
        if (!resp.ok) {
          store.comments = store.comments.filter((c) => c.id !== comment.id);
          store.syncError = resp.error || "Reply failed";
          notify();
          return resp;
        }
      } catch (err) {
        store.comments = store.comments.filter((c) => c.id !== comment.id);
        store.syncError = "Network error while saving reply.";
        notify();
        return { ok: false, error: String(err) };
      }
    }
    return { ok: true, comment };
  }

  async function setResolved(id, resolved) {
    const item = store.comments.find((c) => c.id === id);
    if (!item) return { ok: false, error: "not_found" };
    const prev = item.resolved;
    item.resolved = Boolean(resolved);
    if (!isConfigured()) writeLocal(store.comments);
    notify();

    if (isConfigured()) {
      try {
        const resp = await postAction({ action: "resolve", id, resolved: item.resolved });
        if (!resp.ok) {
          item.resolved = prev;
          notify();
          return resp;
        }
      } catch (err) {
        item.resolved = prev;
        notify();
        return { ok: false, error: String(err) };
      }
    }
    return { ok: true };
  }

  async function remove(id) {
    const backup = store.comments.slice();
    store.comments = store.comments.filter((c) => c.id !== id && c.parent_id !== id);
    if (!isConfigured()) writeLocal(store.comments);
    notify();

    if (isConfigured()) {
      try {
        const resp = await postAction({ action: "delete", id });
        if (!resp.ok) {
          store.comments = backup;
          notify();
          return resp;
        }
      } catch (err) {
        store.comments = backup;
        notify();
        return { ok: false, error: String(err) };
      }
    }
    return { ok: true };
  }

  function getThreads(targetFilter = null) {
    const repliesByParent = new Map();
    const roots = [];
    for (const c of store.comments) {
      if (targetFilter && c.target !== targetFilter) continue;
      if (c.parent_id) {
        if (!repliesByParent.has(c.parent_id)) repliesByParent.set(c.parent_id, []);
        repliesByParent.get(c.parent_id).push(c);
      } else {
        roots.push(c);
      }
    }
    const perTargetNum = new Map();
    return roots.map((r) => {
      const n = (perTargetNum.get(r.target) || 0) + 1;
      perTargetNum.set(r.target, n);
      return Object.assign({}, r, {
        pinNumber: n,
        replies: repliesByParent.get(r.id) || [],
      });
    });
  }

  function getCountsByTarget() {
    const map = {};
    for (const c of store.comments) {
      if (c.parent_id) continue;
      if (!map[c.target]) map[c.target] = { open: 0, total: 0 };
      map[c.target].total++;
      if (!c.resolved) map[c.target].open++;
    }
    return map;
  }

  function getTotalOpen() {
    let n = 0;
    for (const c of store.comments) {
      if (!c.parent_id && !c.resolved) n++;
    }
    return n;
  }

  function formatTime(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " · " +
        d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    } catch (_) {
      return "";
    }
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  window.HouseComments = {
    store,
    load,
    create,
    reply,
    setResolved,
    remove,
    getThreads,
    getCountsByTarget,
    getTotalOpen,
    getPasscode,
    setPasscode,
    getAuthor,
    setAuthor,
    isConfigured,
    formatTime,
    escapeHtml,
    subscribe(fn) {
      store.listeners.add(fn);
      return () => store.listeners.delete(fn);
    },
  };
})();
