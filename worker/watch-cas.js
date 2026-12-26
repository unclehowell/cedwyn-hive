// CAS-guarded JSON documents. Used when the WatchState Durable Object is not bound,
// and as the in-memory store for tests. A version mismatch is retried, then failed
// explicitly rather than last-write-wins.

export function createMemoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : null;
    },
    async cas(key, expectedVersion, value) {
      const current = map.get(key);
      const version = current && Number.isFinite(current.__cas_version) ? current.__cas_version : 0;
      if (version !== expectedVersion) return { ok: false, conflict: true, version };
      const next = { ...value, __cas_version: version + 1 };
      map.set(key, structuredClone(next));
      return { ok: true, version: next.__cas_version, value: structuredClone(next) };
    }
  };
}

export function createKvCasStore(kv) {
  return {
    async get(key) {
      const value = await kv.get(key, "json");
      return value && typeof value === "object" ? value : null;
    },
    async cas(key, expectedVersion, value) {
      const current = await kv.get(key, "json");
      const version = current && Number.isFinite(current.__cas_version) ? current.__cas_version : 0;
      if (version !== expectedVersion) return { ok: false, conflict: true, version };
      const next = { ...value, __cas_version: version + 1 };
      await kv.put(key, JSON.stringify(next));
      const check = await kv.get(key, "json");
      if (!check || check.__cas_version !== next.__cas_version) return { ok: false, conflict: true, version: check && check.__cas_version };
      return { ok: true, version: next.__cas_version, value: check };
    }
  };
}

export async function casUpdate(store, key, mutator, { retries = 5 } = {}) {
  for (let attempt = 0; attempt < retries; attempt++) {
    const current = (await store.get(key)) || { __cas_version: 0 };
    const expected = Number.isFinite(current.__cas_version) ? current.__cas_version : 0;
    const draft = structuredClone(current);
    const result = await mutator(draft);
    if (result && result.abort) return result;
    const written = await store.cas(key, expected, draft);
    if (written.ok) return { ok: true, value: written.value, result };
    if (result && result.ok === false) return result;
  }
  return { ok: false, error: "compare-and-swap conflict; retry the write", http_status: 409 };
}
