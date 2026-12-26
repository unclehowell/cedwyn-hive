import { DurableObject } from "cloudflare:workers";
import {
  applyCommitToBaton,
  claimBatonState,
  releaseBatonState,
  sweepExpiredBatons,
  viewBaton
} from "./baton-core.js";

function ensureSchema(storage) {
  storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS batons (
      key TEXT PRIMARY KEY,
      json TEXT NOT NULL
    )
  `);
  storage.sql.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    )
  `);
}

function readAll(storage) {
  const rows = storage.sql.exec("SELECT key, json FROM batons").toArray();
  const batons = {};
  for (const row of rows) {
    try { batons[row.key] = JSON.parse(row.json); } catch { /* skip corrupt rows */ }
  }
  return batons;
}

function writeAll(storage, batons) {
  storage.sql.exec("DELETE FROM batons");
  for (const [key, value] of Object.entries(batons || {})) {
    storage.sql.exec("INSERT INTO batons (key, json) VALUES (?, ?)", key, JSON.stringify(value));
  }
}

function persistSweep(storage, now) {
  const swept = sweepExpiredBatons(readAll(storage), now);
  if (swept.released.length) writeAll(storage, swept.batons);
  return swept;
}

export class WatchState extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      ensureSchema(this.ctx.storage);
    });
  }

  async migrateFromKv(batons) {
    return this.ctx.storage.transactionSync(() => {
      ensureSchema(this.ctx.storage);
      const existing = readAll(this.ctx.storage);
      if (Object.keys(existing).length) return { ok: true, migrated: false, count: Object.keys(existing).length };
      writeAll(this.ctx.storage, batons || {});
      return { ok: true, migrated: true, count: Object.keys(batons || {}).length };
    });
  }

  async getBatons(now = Date.now()) {
    return this.ctx.storage.transactionSync(() => {
      ensureSchema(this.ctx.storage);
      return persistSweep(this.ctx.storage, now).batons;
    });
  }

  async getBaton(key, now = Date.now()) {
    const batons = await this.getBatons(now);
    return viewBaton(batons[key], key, now);
  }

  async claimBaton(key, agent, side, now = Date.now()) {
    return this.ctx.storage.transactionSync(() => {
      ensureSchema(this.ctx.storage);
      const swept = persistSweep(this.ctx.storage, now);
      const result = claimBatonState(swept.batons[key], { key, agent, side, now });
      if (!result.ok) return result;
      swept.batons[key] = result.baton;
      writeAll(this.ctx.storage, swept.batons);
      return result;
    });
  }

  async releaseBaton(key, agent, side, note, next, otherSide, now = Date.now()) {
    return this.ctx.storage.transactionSync(() => {
      ensureSchema(this.ctx.storage);
      const swept = persistSweep(this.ctx.storage, now);
      const result = releaseBatonState(swept.batons[key], { key, agent, side, note, next, otherSide, now });
      if (!result.ok) return result;
      swept.batons[key] = result.baton;
      writeAll(this.ctx.storage, swept.batons);
      return result;
    });
  }

  async applyCommit(key, commit, side, now = Date.now()) {
    return this.ctx.storage.transactionSync(() => {
      ensureSchema(this.ctx.storage);
      const swept = persistSweep(this.ctx.storage, now);
      const next = applyCommitToBaton(swept.batons[key], {
        key,
        commit,
        now,
        sideOf: () => side,
        other: (s) => (s === "tab" ? "other" : "tab")
      });
      swept.batons[key] = next;
      writeAll(this.ctx.storage, swept.batons);
      return next;
    });
  }

  async sweep(now = Date.now()) {
    return this.ctx.storage.transactionSync(() => {
      ensureSchema(this.ctx.storage);
      return persistSweep(this.ctx.storage, now);
    });
  }
}
