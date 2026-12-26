export const BATON_TTL_MS = 2 * 3600e3;
export const MAX_CHANGES = 800;
export const MAX_ADDED = 60;

const TAB_AGENT = /^(Tab|Tab \(owner's agent\))$/i;

export function sideOfSeat(seat) {
  return TAB_AGENT.test(String(seat || "")) ? "tab" : "other";
}

export function otherSide(side) {
  return side === "tab" ? "other" : "tab";
}

export function iso(now) {
  return new Date(now).toISOString().replace(/\.\d+Z$/, "Z");
}

function parseJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

export function ensureSchema(storage) {
  storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS watch_meta (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    )
  `);
  storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS watch_batons (
      branch TEXT PRIMARY KEY,
      body TEXT NOT NULL
    )
  `);
  storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS watch_changes (
      n INTEGER PRIMARY KEY,
      body TEXT NOT NULL
    )
  `);
  storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS watch_added (
      url TEXT PRIMARY KEY,
      body TEXT NOT NULL
    )
  `);
  storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS watch_rates (
      k TEXT PRIMARY KEY,
      at INTEGER NOT NULL
    )
  `);
}

function metaGet(storage, key, fallback = null) {
  const rows = storage.sql.exec("SELECT v FROM watch_meta WHERE k = ?", key).toArray();
  return rows[0] ? rows[0].v : fallback;
}

function metaSet(storage, key, value) {
  storage.sql.exec(
    "INSERT INTO watch_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
    key,
    String(value)
  );
}

function readBaton(storage, branch) {
  const rows = storage.sql.exec("SELECT body FROM watch_batons WHERE branch = ?", branch).toArray();
  return rows[0] ? parseJson(rows[0].body, { branch }) : { branch };
}

function writeBaton(storage, branch, body) {
  storage.sql.exec(
    "INSERT INTO watch_batons (branch, body) VALUES (?, ?) ON CONFLICT(branch) DO UPDATE SET body = excluded.body",
    branch,
    JSON.stringify(body)
  );
}

function allBatons(storage) {
  const rows = storage.sql.exec("SELECT branch, body FROM watch_batons").toArray();
  const out = {};
  for (const row of rows) out[row.branch] = parseJson(row.body, { branch: row.branch });
  return out;
}

function isLive(baton, now) {
  return !!(baton && baton.holder && Number.isFinite(Date.parse(baton.expires || "")) && Date.parse(baton.expires) > now);
}

function expireBaton(baton, now) {
  if (!baton || !baton.holder || isLive(baton, now)) return { baton, expired: false };
  const next = {
    ...baton,
    holder: null,
    holder_side: null,
    expires: null,
    expired_holder: baton.holder,
    expired_at: iso(now),
    updated: iso(now)
  };
  return { baton: next, expired: true };
}

function nextSeq(storage) {
  const current = Number(metaGet(storage, "seq", "0")) || 0;
  const seq = current + 1;
  metaSet(storage, "seq", String(seq));
  return seq;
}

function trimChanges(storage) {
  const rows = storage.sql.exec("SELECT n FROM watch_changes ORDER BY n ASC").toArray();
  const extra = rows.length - MAX_CHANGES;
  if (extra <= 0) return;
  for (let i = 0; i < extra; i++) {
    storage.sql.exec("DELETE FROM watch_changes WHERE n = ?", rows[i].n);
  }
}

export function migrateFromKv(storage, snapshot = {}) {
  return storage.transactionSync(() => {
    ensureSchema(storage);
    if (metaGet(storage, "migrated") === "1") return { ok: true, migrated: false };
    const batons = snapshot.batons && typeof snapshot.batons === "object" ? snapshot.batons : {};
    for (const [branch, body] of Object.entries(batons)) {
      if (!branch || !body || typeof body !== "object") continue;
      writeBaton(storage, branch, { ...body, branch });
    }
    const added = Array.isArray(snapshot.added) ? snapshot.added : [];
    for (const site of added) {
      if (!site || !site.url) continue;
      storage.sql.exec(
        "INSERT INTO watch_added (url, body) VALUES (?, ?) ON CONFLICT(url) DO UPDATE SET body = excluded.body",
        site.url,
        JSON.stringify(site)
      );
    }
    const changes = Array.isArray(snapshot.changes) ? snapshot.changes : [];
    let maxN = 0;
    for (const event of changes) {
      const n = Number(event && event.n);
      if (!Number.isInteger(n) || n < 1) continue;
      storage.sql.exec(
        "INSERT INTO watch_changes (n, body) VALUES (?, ?) ON CONFLICT(n) DO UPDATE SET body = excluded.body",
        n,
        JSON.stringify(event)
      );
      if (n > maxN) maxN = n;
    }
    const seq = Math.max(Number(snapshot.seq) || 0, maxN);
    metaSet(storage, "seq", String(seq));
    metaSet(storage, "migrated", "1");
    return { ok: true, migrated: true, seq };
  });
}

export function getBatons(storage, now = Date.now()) {
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const batons = allBatons(storage);
    for (const branch of Object.keys(batons)) {
      const swept = expireBaton(batons[branch], now);
      if (swept.expired) {
        writeBaton(storage, branch, swept.baton);
        batons[branch] = swept.baton;
      }
    }
    return batons;
  });
}

export function getBaton(storage, branch, now = Date.now()) {
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const current = readBaton(storage, branch);
    const swept = expireBaton(current, now);
    if (swept.expired) writeBaton(storage, branch, swept.baton);
    return swept.baton;
  });
}

export function sweepExpiredBatons(storage, now = Date.now()) {
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const expired = [];
    for (const [branch, body] of Object.entries(allBatons(storage))) {
      const swept = expireBaton(body, now);
      if (!swept.expired) continue;
      writeBaton(storage, branch, swept.baton);
      expired.push({ branch, previous_holder: body.holder, baton: swept.baton });
    }
    return { ok: true, expired };
  });
}

export function claimBaton(storage, { branch, seat, now = Date.now() } = {}) {
  const holder = String(seat || "").trim();
  if (!branch) return { ok: false, error: "branch is required" };
  if (!holder) return { ok: false, error: "authenticated seat is required" };
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const swept = expireBaton(readBaton(storage, branch), now);
    const baton = swept.baton;
    if (isLive(baton, now) && baton.holder !== holder) {
      return { ok: false, error: "held by " + baton.holder + " until " + baton.expires, baton };
    }
    const claimed = {
      ...baton,
      branch,
      holder,
      holder_side: sideOfSeat(holder),
      claimed_at: iso(now),
      expires: iso(now + BATON_TTL_MS),
      updated: iso(now)
    };
    writeBaton(storage, branch, claimed);
    return { ok: true, baton: claimed, expired_cleared: swept.expired };
  });
}

export function releaseBaton(storage, { branch, seat, note, next, now = Date.now() } = {}) {
  const holder = String(seat || "").trim();
  if (!branch) return { ok: false, error: "branch is required" };
  if (!holder) return { ok: false, error: "authenticated seat is required" };
  if (!String(note || "").trim()) return { ok: false, error: "note is required" };
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const swept = expireBaton(readBaton(storage, branch), now);
    const baton = swept.baton;
    if (swept.expired || !isLive(baton, now)) {
      if (swept.expired) writeBaton(storage, branch, baton);
      return { ok: false, error: "baton is not held; claim it before releasing", baton };
    }
    if (baton.holder !== holder) {
      return { ok: false, error: "held by " + baton.holder + "; only the holder can release it", baton };
    }
    const released = {
      ...baton,
      holder: null,
      holder_side: null,
      expires: null,
      turn: otherSide(sideOfSeat(holder)),
      note: String(note).slice(0, 800),
      next: next ? String(next).slice(0, 800) : null,
      released_by: holder,
      updated: iso(now)
    };
    writeBaton(storage, branch, released);
    return { ok: true, baton: released };
  });
}

export function applyCommitToBaton(storage, { branch, commit, now = Date.now() } = {}) {
  if (!branch) return { ok: false, error: "branch is required" };
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const swept = expireBaton(readBaton(storage, branch), now);
    const baton = { ...swept.baton, branch };
    const agent = String(commit?.agent || "unknown");
    const side = commit?.side === "tab" || commit?.side === "other" ? commit.side : sideOfSeat(agent);
    const live = isLive(baton, now);
    baton.last_commit = String(commit?.sha || "").slice(0, 7);
    baton.last_agent = agent;
    baton.last_side = side;
    baton.last_message = String(commit?.message || "").split("\n")[0].slice(0, 200);
    baton.updated = iso(now);
    if (live && baton.holder_side === side) {
      baton.expires = iso(now + BATON_TTL_MS);
    } else {
      baton.turn = otherSide(side);
      baton.holder = null;
      baton.holder_side = null;
      baton.expires = null;
      baton.passed_by = "commit " + baton.last_commit + " by " + agent;
    }
    writeBaton(storage, branch, baton);
    return { ok: true, baton, expired_cleared: swept.expired };
  });
}

export function appendChanges(storage, events, now = Date.now()) {
  const list = Array.isArray(events) ? events : [];
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const written = [];
    for (const event of list) {
      const n = nextSeq(storage);
      const row = { n, at: event?.at || iso(now), ...event };
      storage.sql.exec("INSERT INTO watch_changes (n, body) VALUES (?, ?)", n, JSON.stringify(row));
      written.push(row);
    }
    trimChanges(storage);
    return { ok: true, seq: Number(metaGet(storage, "seq", "0")) || 0, events: written };
  });
}

export function getChanges(storage) {
  return storage.transactionSync(() => {
    ensureSchema(storage);
    return storage.sql.exec("SELECT body FROM watch_changes ORDER BY n ASC").toArray().map((row) => parseJson(row.body, {}));
  });
}

export function getSeq(storage) {
  return storage.transactionSync(() => {
    ensureSchema(storage);
    return Number(metaGet(storage, "seq", "0")) || 0;
  });
}

export function getAdded(storage) {
  return storage.transactionSync(() => {
    ensureSchema(storage);
    return storage.sql.exec("SELECT body FROM watch_added").toArray().map((row) => parseJson(row.body, {}));
  });
}

export function addSite(storage, site, { maxAdded = MAX_ADDED } = {}) {
  if (!site || !site.url) return { ok: false, error: "url is required" };
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const existing = storage.sql.exec("SELECT body FROM watch_added WHERE url = ?", site.url).toArray();
    if (existing[0]) return { ok: true, already_monitored: true, url: site.url };
    const count = storage.sql.exec("SELECT url FROM watch_added").toArray().length;
    if (count >= maxAdded) return { ok: false, error: "the monitor is full (" + maxAdded + " added sites); ask the owner's agent" };
    storage.sql.exec("INSERT INTO watch_added (url, body) VALUES (?, ?)", site.url, JSON.stringify(site));
    return { ok: true, added: site };
  });
}

export function checkRate(storage, key, windowMs, now = Date.now()) {
  const id = String(key || "").slice(0, 200);
  if (!id) return { ok: true };
  return storage.transactionSync(() => {
    ensureSchema(storage);
    const rows = storage.sql.exec("SELECT at FROM watch_rates WHERE k = ?", id).toArray();
    const previous = rows[0] ? Number(rows[0].at) : 0;
    if (previous && now - previous < windowMs) {
      return { ok: false, retry_after_ms: windowMs - (now - previous) };
    }
    storage.sql.exec(
      "INSERT INTO watch_rates (k, at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at",
      id,
      now
    );
    return { ok: true };
  });
}

export function snapshotState(storage) {
  return storage.transactionSync(() => {
    ensureSchema(storage);
    return {
      batons: allBatons(storage),
      added: storage.sql.exec("SELECT body FROM watch_added").toArray().map((row) => parseJson(row.body, {})),
      changes: storage.sql.exec("SELECT body FROM watch_changes ORDER BY n ASC").toArray().map((row) => parseJson(row.body, {})),
      seq: Number(metaGet(storage, "seq", "0")) || 0,
      migrated: metaGet(storage, "migrated") === "1"
    };
  });
}
