// Explicit KV write-budget accounting. Hitting the daily cap is an error, never a silent drop.

export const KV_WRITE_CAP = 850;

export function utcDay(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function ensureBudget(st, now = new Date()) {
  const day = utcDay(now);
  if (!st.kvw || st.kvw.day !== day) st.kvw = { day, n: 0 };
  return st.kvw;
}

export function capacityError(st, { reserve = 0, now = new Date() } = {}) {
  const budget = ensureBudget(st, now);
  if (budget.n + reserve >= KV_WRITE_CAP) {
    return {
      ok: false,
      error: "daily write budget reached (" + KV_WRITE_CAP + "/day); try again after 00:00 UTC",
      kv_writes_today: budget.n,
      kv_write_cap: KV_WRITE_CAP,
      http_status: 429
    };
  }
  return null;
}

export async function countedPut(env, st, key, val, opts) {
  const blocked = capacityError(st);
  if (blocked && key !== "state") return blocked;
  const budget = ensureBudget(st);
  budget.n += 1;
  await env.WATCH.put(key, typeof val === "string" ? val : JSON.stringify(val), opts);
  return { ok: true, kv_writes_today: budget.n };
}
