import test from "node:test";
import assert from "node:assert/strict";
import {
  addSite,
  appendChanges,
  checkRate,
  claimBaton,
  getBaton,
  getChanges,
  migrateFromKv,
  releaseBaton,
  sweepExpiredBatons
} from "../watch-state-core.js";
import { fakeWatchStorage } from "./watch-sql-fake.mjs";

const BRANCH = "unclehowell/datro@research";

test("two competing claims produce exactly one live holder", () => {
  const db = fakeWatchStorage();
  const first = claimBaton(db, { branch: BRANCH, seat: "Tab", now: 1_000 });
  const second = claimBaton(db, { branch: BRANCH, seat: "ChatGPT", now: 1_001 });
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(getBaton(db, BRANCH, 1_002).holder, "Tab");
});

test("expired batons are swept and cannot be released by a caller-supplied name", () => {
  const db = fakeWatchStorage();
  claimBaton(db, { branch: BRANCH, seat: "Tab", now: 1_000 });
  const later = 1_000 + 2 * 3600e3 + 1;
  const swept = sweepExpiredBatons(db, later);
  assert.equal(swept.expired.length, 1);
  const baton = getBaton(db, BRANCH, later);
  assert.equal(baton.holder, null);
  assert.equal(baton.expired_holder, "Tab");
  const stolen = releaseBaton(db, { branch: BRANCH, seat: "ChatGPT", note: "taking over", now: later });
  assert.equal(stolen.ok, false);
  assert.match(stolen.error, /not held/);
  const reclaim = claimBaton(db, { branch: BRANCH, seat: "ChatGPT", now: later + 1 });
  assert.equal(reclaim.ok, true);
  assert.equal(reclaim.baton.holder, "ChatGPT");
});

test("only the live holder can release, and note is required", () => {
  const db = fakeWatchStorage();
  claimBaton(db, { branch: BRANCH, seat: "Tab", now: 5_000 });
  const other = releaseBaton(db, { branch: BRANCH, seat: "Claude", note: "nope", now: 6_000 });
  assert.equal(other.ok, false);
  const missing = releaseBaton(db, { branch: BRANCH, seat: "Tab", note: "", now: 6_000 });
  assert.equal(missing.ok, false);
  const released = releaseBaton(db, { branch: BRANCH, seat: "Tab", note: "finished the copy edit", next: "check the footer", now: 6_000 });
  assert.equal(released.ok, true);
  assert.equal(released.baton.holder, null);
  assert.equal(released.baton.turn, "other");
});

test("change-log appends and added sites stay atomic and bounded", () => {
  const db = fakeWatchStorage();
  const first = appendChanges(db, [{ kind: "note", summary: "one" }], 10);
  const second = appendChanges(db, [{ kind: "note", summary: "two" }], 11);
  assert.equal(first.seq, 1);
  assert.equal(second.seq, 2);
  assert.deepEqual(getChanges(db).map((e) => e.n), [1, 2]);
  const site = addSite(db, { id: "research", url: "https://research.bucklerfamily.estate/" });
  const again = addSite(db, { id: "research", url: "https://research.bucklerfamily.estate/" });
  assert.equal(site.ok, true);
  assert.equal(again.already_monitored, true);
});

test("rate limits are stored durably rather than in isolate memory", () => {
  const db = fakeWatchStorage();
  assert.equal(checkRate(db, "lu:Tab", 10_000, 1_000).ok, true);
  assert.equal(checkRate(db, "lu:Tab", 10_000, 2_000).ok, false);
  assert.equal(checkRate(db, "lu:Tab", 10_000, 12_000).ok, true);
});

test("KV snapshots migrate once into Durable Object storage", () => {
  const db = fakeWatchStorage();
  const first = migrateFromKv(db, {
    batons: { [BRANCH]: { branch: BRANCH, holder: "Tab", expires: new Date(Date.now() + 60_000).toISOString() } },
    added: [{ id: "x", url: "https://x.bucklerfamily.estate/" }],
    changes: [{ n: 4, kind: "note", summary: "legacy" }],
    seq: 4
  });
  const second = migrateFromKv(db, { changes: [{ n: 9, kind: "note" }] });
  assert.equal(first.migrated, true);
  assert.equal(second.migrated, false);
  assert.equal(getChanges(db)[0].n, 4);
});
