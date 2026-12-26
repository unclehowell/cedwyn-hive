import {
  applyCommitToBaton,
  claimBatonState,
  releaseBatonState,
  sweepExpiredBatons,
  viewBaton
} from "./baton-core.js";
import { casUpdate, createKvCasStore, createMemoryStore } from "./watch-cas.js";

function stubOf(env) {
  if (!env || !env.WATCH_STATE || typeof env.WATCH_STATE.getByName !== "function") return null;
  return env.WATCH_STATE.getByName("watch-baton");
}

async function kvStore(env) {
  if (env && env.__WATCH_MEMORY_STORE) return env.__WATCH_MEMORY_STORE;
  if (env && env.WATCH) return createKvCasStore(env.WATCH);
  return createMemoryStore();
}

function batonsFromDoc(doc) {
  if (!doc || typeof doc !== "object") return {};
  if (doc.batons && typeof doc.batons === "object") return doc.batons;
  const out = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key === "__cas_version") continue;
    if (value && typeof value === "object") out[key] = value;
  }
  return out;
}

async function loadKvBatons(env) {
  const store = await kvStore(env);
  const doc = (await store.get("baton")) || { batons: {}, __cas_version: 0 };
  return { store, doc, batons: batonsFromDoc(doc) };
}

export async function readBatons(env, now = Date.now()) {
  const stub = stubOf(env);
  if (stub) {
    if (env.WATCH) {
      try {
        const kv = (await env.WATCH.get("baton", "json")) || {};
        const legacy = kv.batons && typeof kv.batons === "object" ? kv.batons : kv;
        if (legacy && typeof legacy === "object") await stub.migrateFromKv(legacy);
      } catch { /* first read still proceeds from DO state */ }
    }
    return stub.getBatons(now);
  }
  const { batons } = await loadKvBatons(env);
  return sweepExpiredBatons(batons, now).batons;
}

export async function readBaton(env, key, now = Date.now()) {
  const stub = stubOf(env);
  if (stub) return stub.getBaton(key, now);
  const batons = await readBatons(env, now);
  return viewBaton(batons[key], key, now);
}

async function casMutate(env, mutator) {
  const store = await kvStore(env);
  return casUpdate(store, "baton", async (doc) => {
    doc.batons = batonsFromDoc(doc);
    for (const key of Object.keys(doc)) {
      if (key !== "batons" && key !== "__cas_version") delete doc[key];
    }
    return mutator(doc);
  });
}

export async function claimStoredBaton(env, key, agent, side, now = Date.now()) {
  const stub = stubOf(env);
  if (stub) return stub.claimBaton(key, agent, side, now);
  const updated = await casMutate(env, (doc) => {
    const swept = sweepExpiredBatons(doc.batons, now);
    doc.batons = swept.batons;
    const result = claimBatonState(doc.batons[key], { key, agent, side, now });
    if (!result.ok) return { abort: true, ...result };
    doc.batons[key] = result.baton;
    return result;
  });
  if (updated.abort || updated.ok === false) return updated.result || updated;
  return updated.result;
}

export async function releaseStoredBaton(env, key, agent, side, note, next, otherSide, now = Date.now()) {
  const stub = stubOf(env);
  if (stub) return stub.releaseBaton(key, agent, side, note, next, otherSide, now);
  const updated = await casMutate(env, (doc) => {
    const swept = sweepExpiredBatons(doc.batons, now);
    doc.batons = swept.batons;
    const result = releaseBatonState(doc.batons[key], { key, agent, side, note, next, otherSide, now });
    if (!result.ok) return { abort: true, ...result };
    doc.batons[key] = result.baton;
    return result;
  });
  if (updated.abort || updated.ok === false) return updated.result || updated;
  return updated.result;
}

export async function commitStoredBaton(env, key, commit, helpers, now = Date.now()) {
  const stub = stubOf(env);
  if (stub) return stub.applyCommit(key, commit, helpers.sideOf(commit.agent), now);
  const updated = await casMutate(env, (doc) => {
    const swept = sweepExpiredBatons(doc.batons, now);
    doc.batons = swept.batons;
    doc.batons[key] = applyCommitToBaton(doc.batons[key], { key, commit, now, ...helpers });
    return { ok: true, baton: doc.batons[key] };
  });
  return (updated.result && updated.result.baton) || (updated.value && updated.value.batons && updated.value.batons[key]);
}

export async function sweepStoredBatons(env, now = Date.now()) {
  const stub = stubOf(env);
  if (stub) return stub.sweep(now);
  const updated = await casMutate(env, (doc) => {
    const swept = sweepExpiredBatons(doc.batons, now);
    doc.batons = swept.batons;
    return swept;
  });
  return updated.result || { batons: {}, released: [] };
}
