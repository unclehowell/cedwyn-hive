import { DurableObject } from "cloudflare:workers";
import {
  addSite,
  appendChanges,
  applyCommitToBaton,
  checkRate,
  claimBaton,
  ensureSchema,
  getAdded,
  getBaton,
  getBatons,
  getChanges,
  getSeq,
  migrateFromKv,
  releaseBaton,
  snapshotState,
  sweepExpiredBatons
} from "./watch-state-core.js";

export class WatchState extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      ensureSchema(this.ctx.storage);
    });
  }

  migrateFromKv(snapshot) {
    return migrateFromKv(this.ctx.storage, snapshot);
  }

  getBatons(now) {
    return getBatons(this.ctx.storage, now);
  }

  getBaton(branch, now) {
    return getBaton(this.ctx.storage, branch, now);
  }

  sweepExpiredBatons(now) {
    return sweepExpiredBatons(this.ctx.storage, now);
  }

  claimBaton(args) {
    return claimBaton(this.ctx.storage, args);
  }

  releaseBaton(args) {
    return releaseBaton(this.ctx.storage, args);
  }

  applyCommitToBaton(args) {
    return applyCommitToBaton(this.ctx.storage, args);
  }

  appendChanges(events, now) {
    return appendChanges(this.ctx.storage, events, now);
  }

  getChanges() {
    return getChanges(this.ctx.storage);
  }

  getSeq() {
    return getSeq(this.ctx.storage);
  }

  getAdded() {
    return getAdded(this.ctx.storage);
  }

  addSite(site) {
    return addSite(this.ctx.storage, site);
  }

  checkRate(key, windowMs, now) {
    return checkRate(this.ctx.storage, key, windowMs, now);
  }

  snapshotState() {
    return snapshotState(this.ctx.storage);
  }
}
