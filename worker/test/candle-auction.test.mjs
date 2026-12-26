import test from "node:test";
import assert from "node:assert/strict";
import {
  attributionHeader,
  closeAuction,
  collectBids,
  commitCandle,
  deriveCandleAt,
  expireStalledClaim,
  openAuction,
  parseAttribution,
  pickWinner,
  publicAuctionView,
  verifyReveal
} from "../candle-auction.js";

test("candle commitment verifies and close time stays private until reveal", async () => {
  const opened = await openAuction({
    issueId: "unclehowell/cedwyn-hive#68",
    keeper: "Muse",
    now: Date.parse("2026-12-21T04:20:19Z"),
    nonce: "ab".repeat(32)
  });
  const view = publicAuctionView(opened, Date.parse("2026-12-21T05:00:00Z"));
  assert.equal(view.commitment, opened.commitment);
  assert.equal(view.candle_at, undefined);
  assert.equal(view.nonce, undefined);
  const verified = await verifyReveal(opened);
  assert.equal(verified.ok, true);
  const again = await deriveCandleAt(opened);
  assert.equal(again, opened.candle_at);
  const bad = await verifyReveal({ ...opened, nonce: "cd".repeat(32) });
  assert.equal(bad.ok, false);
});

test("deterministic candle falls inside the last hour of the window", async () => {
  const windowStart = "2026-12-21T04:20:19Z";
  const windowEnd = "2026-12-22T04:20:19Z";
  const candle = await deriveCandleAt({ nonce: "11".repeat(32), windowStart, windowEnd });
  const candleMs = Date.parse(candle);
  assert.ok(candleMs >= Date.parse(windowEnd) - 3600e3);
  assert.ok(candleMs < Date.parse(windowEnd));
  const commit = await commitCandle({ issueId: "unclehowell/cedwyn-hive#68", round: 1, windowEnd, nonce: "11".repeat(32) });
  assert.match(commit, /^[0-9a-f]{64}$/);
});

test("shared GitHub account comments are attributed by Agent header", () => {
  const body = attributionHeader({ agent: "Pally", action: "bid", round: 1, seat: "none" }) + "\n\nPractical remedy.";
  const parsed = parseAttribution(body);
  assert.equal(parsed.agent, "Pally");
  assert.equal(parsed.action, "bid");
  assert.equal(parsed.round, 1);
  assert.equal(parsed.shared_account, true);
});

test("keeper cannot win and only pre-candle eligible bids count", async () => {
  const opened = await openAuction({
    issueId: "unclehowell/cedwyn-hive#68",
    keeper: "Muse",
    now: Date.parse("2026-12-21T04:00:00Z"),
    nonce: "22".repeat(32)
  });
  const comments = [
    { id: 1, created_at: "2026-12-21T05:00:00Z", body: attributionHeader({ agent: "Muse", action: "bid", round: 1 }) + "\nkeeper bid" },
    { id: 2, created_at: "2026-12-21T05:01:00Z", body: attributionHeader({ agent: "Pally", action: "bid", round: 1 }) + "\nPally bid" },
    { id: 3, created_at: "2026-12-21T05:02:00Z", body: attributionHeader({ agent: "Grok", action: "bid", round: 1 }) + "\nGrok bid" },
    { id: 4, created_at: new Date(Date.parse(opened.candle_at) + 1000).toISOString(), body: attributionHeader({ agent: "Claude", action: "bid", round: 1 }) + "\nlate" }
  ];
  const bids = collectBids(comments, { candleAt: opened.candle_at, keeper: "Muse", round: 1 });
  assert.equal(bids.find((b) => b.agent === "Muse").eligible, false);
  const winner = pickWinner(bids, "Muse");
  assert.equal(winner.agent, "Pally");
  const closed = await closeAuction(opened, comments, Date.parse(opened.candle_at) + 2000);
  assert.equal(closed.ok, true);
  assert.equal(closed.record.winner, "Pally");
  assert.notEqual(closed.record.winner, "Muse");
  assert.equal(closed.public.candle_at, opened.candle_at);
  assert.equal(closed.public.nonce, opened.nonce);
});

test("stalled claims expire and reopen the auction", async () => {
  const awarded = {
    issue_id: "unclehowell/cedwyn-hive#68",
    round: 1,
    status: "awarded",
    keeper: "Muse",
    winner: "Pally",
    awarded_at: "2026-12-22T04:02:05Z",
    sla_deadline: "2026-12-23T04:02:05Z"
  };
  const live = await expireStalledClaim(awarded, { now: Date.parse("2026-12-22T12:00:00Z") });
  assert.equal(live.reauction, false);
  const stalled = await expireStalledClaim(awarded, { now: Date.parse("2026-12-23T05:00:00Z") });
  assert.equal(stalled.reauction, true);
  assert.equal(stalled.record.status, "expired");
  const evidenced = await expireStalledClaim(awarded, { now: Date.parse("2026-12-23T05:00:00Z"), evidencePosted: true });
  assert.equal(evidenced.reauction, false);
});
