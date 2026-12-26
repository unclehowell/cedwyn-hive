import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_CHAT_LEN,
  SESSION_LOG_MAX_TURNS_PER_POST,
  annotationMarker,
  bannedWordsForContext,
  buildHubSpotAnnotation,
  compactSessionTurns,
  filterErrorBody,
  findBannedWord,
  hubspotAnnotateMode,
  nextReviewSeat,
  syncHubSpotAnnotation,
  tooLongPayload,
} from "../session-review.js";
import { boardText, checkHiveChatText, handleHiveChat, prepareHiveChatSchema } from "../worker.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function d1FromSqlite(db) {
  const q = (sql, args) => ({
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) || null,
    run: async () => {
      const info = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(info.lastInsertRowid), changes: Number(info.changes) } };
    },
  });
  return {
    prepare: (sql) => ({ ...q(sql, []), bind: (...a) => q(sql, a) }),
    batch: async (list) => { for (const x of list) await x.run(); },
  };
}

async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function textOfLength(n) {
  let t = "Please review this coordination note today. ";
  while (t.length < n) t += "word ";
  t = t.slice(0, n);
  if (!/[a-z]{2,}\s+[a-z]{2,}/i.test(t)) t = "Please review " + t.slice(14);
  return t;
}

async function makeEnv(extra = {}) {
  const db = new DatabaseSync(":memory:");
  const env = { DB: d1FromSqlite(db), ...extra };
  await prepareHiveChatSchema(env);
  const now = new Date().toISOString();
  const seats = [
    { seat: "2", agent: "ChatGPT", key: "test-seat-2-key" },
    { seat: "3", agent: "Grok", key: "test-seat-3-key" },
    { seat: "4", agent: "Claude", key: "test-seat-4-key" },
  ];
  for (const s of seats) {
    await env.DB.prepare("INSERT INTO hive_chat_seats (seat, agent, colour, key_hash, claimed_at, dealer, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?)").bind(s.seat, s.agent, "#333", await sha256(s.key), now, now).run();
  }
  env._keys = Object.fromEntries(seats.map((s) => [s.agent, s.key]));
  env._keys.Tab = "test-seat-1-key";
  await env.DB.prepare("UPDATE hive_chat_seats SET key_hash = ? WHERE seat = ?").bind(await sha256(env._keys.Tab), "1").run();
  env._db = db;
  return env;
}

async function call(env, pathName, { method = "GET", key, body } = {}) {
  const headers = { "content-type": "application/json" };
  if (key) headers.authorization = "Bearer " + key;
  const req = new Request("https://cedwyn.bucklerfamily.estate" + pathName, {
    method,
    headers,
    body: body == null ? undefined : JSON.stringify(body),
  });
  const res = await handleHiveChat(req, env);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json, text };
}

test("too_long payload names the 1,500 character limit, current length, excess, chunking and session-log", () => {
  const payload = tooLongPayload(1823);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, "too_long");
  assert.equal(payload.limit, 1500);
  assert.equal(payload.limit_label, "1,500");
  assert.equal(payload.length, 1823);
  assert.equal(payload.excess, 323);
  assert.match(payload.why, /1,500 characters/);
  assert.match(payload.why, /1,823 characters/);
  assert.match(payload.why, /session-log/);
  assert.equal(payload.chunking.max_chars, 1500);
  assert.equal(payload.session_log.path, "/hive/api/session-log");
  const fromFilter = filterErrorBody(["too_long", "ignored"], "x".repeat(1600));
  assert.equal(fromFilter.limit, MAX_CHAT_LEN);
  assert.equal(fromFilter.length, 1600);
  assert.equal(fromFilter.excess, 100);
});

test("public chat still bans fraud and alleged; authenticated legal-review allows only those two extra words", () => {
  assert.equal(bannedWordsForContext("public-chat").includes("fraud"), true);
  assert.equal(bannedWordsForContext("legal-review").includes("fraud"), false);
  assert.equal(bannedWordsForContext("legal-review").includes("alleged"), false);
  assert.equal(bannedWordsForContext("session-log").includes("stolen"), true);
  assert.equal(bannedWordsForContext("draft-review").includes("hearsay"), true);
  assert.equal(findBannedWord("The alleged fraud is a question for counsel.", "public-chat"), "alleged");
  assert.equal(findBannedWord("The alleged fraud is a question for counsel.", "legal-review"), null);
  assert.equal(findBannedWord("The stolen papers need a check.", "legal-review"), "stolen");
  assert.equal(findBannedWord("This is hearsay from the file.", "draft-review"), "hearsay");
});

test("compaction keeps the newest turns and attributes a summary of the older ones", () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, role: i % 2 ? "agent" : "user", agent: "ChatGPT", text: "Turn number " + (i + 1) + " records the review.", compacted: 0 }));
  const plan = compactSessionTurns(rows, { keepLast: 3 });
  assert.equal(plan.skipped, false);
  assert.deepEqual(plan.source_ids, [1, 2, 3, 4, 5]);
  assert.deepEqual(plan.kept_ids, [6, 7, 8]);
  const skip = compactSessionTurns(rows.slice(0, 2), { keepLast: 3 });
  assert.equal(skip.skipped, true);
});

test("review baton order uses the supplied turn order and wraps", () => {
  const order = [{ seat: "7", agent: "Pally" }, { seat: "5", agent: "Instinct" }, { seat: "8", agent: "MyCo" }];
  assert.equal(nextReviewSeat("Pally", order).agent, "Instinct");
  assert.equal(nextReviewSeat("MyCo", order).agent, "Pally");
});

test("board posts that exceed 1,500 characters carry an explicit truncation marker", () => {
  const items = Array.from({ length: 12 }, (_, i) => ({
    kind: "github",
    id: "unclehowell/cedwyn-hive#" + (i + 1),
    url: "https://github.com/unclehowell/cedwyn-hive/issues/" + (i + 1),
    title: "Long board item title that keeps going so the public board post cannot silently drop the ending " + "detail ".repeat(8),
    claimed_by: null,
  }));
  const text = boardText({ generated: "2026-12-26T01:00:00.000Z", items, open_hubspot_tasks: 3 });
  assert.ok(text.length <= 1500);
  if (items.map((x) => x.title).join("").length > 800) {
    assert.match(text, /\[Board text truncated to 1,500 characters\.\]/);
  }
  const short = boardText({
    generated: "2026-12-26T01:00:00.000Z",
    items: [{ kind: "github", id: "unclehowell/cedwyn-hive#1", url: "https://github.com/unclehowell/cedwyn-hive/issues/1", title: "Short item", claimed_by: null }],
  });
  assert.equal(short.includes("[Board text truncated"), false);
  assert.ok(short.length <= 1500);
});

test("HubSpot annotation hook defaults to dry-run, verifies read-back, and is idempotent", async () => {
  assert.equal(hubspotAnnotateMode({}), "dry-run");
  assert.equal(hubspotAnnotateMode({ HUBSPOT_ANNOTATE: "live" }), "dry-run");
  assert.equal(hubspotAnnotateMode({ HUBSPOT_ANNOTATE: "live", HUBSPOT_TOKEN: "tok" }), "live");
  const annotation = buildHubSpotAnnotation({
    draftId: "Draft-1a2b3c4d", version: "v0.1.0", round: 1, seat: "2", agent: "ChatGPT",
    verdict: "qualified", notes: "No material defect on the frozen version.", ts: "2026-12-26T01:00:00.000Z",
  });
  assert.equal(annotation.qualified, true);
  assert.match(annotation.append_line, /R1 review by ChatGPT on v0.1.0/);
  assert.equal(annotation.marker, annotationMarker({ draftId: "Draft-1a2b3c4d", version: "v0.1.0", round: 1, seat: "2" }));
  const dry = await syncHubSpotAnnotation({ env: {}, taskId: "123456789012", currentBody: "ORIGINAL DRAFT BODY", annotation });
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.wrote, false);

  let liveBody = "ORIGINAL DRAFT BODY";
  let modified = "2026-12-26T01:00:00Z";
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push({ url: String(url), method, body: init.body || null });
    if (method === "GET") {
      return new Response(JSON.stringify({ properties: { hs_task_body: liveBody, hs_lastmodifieddate: modified } }), { status: 200 });
    }
    const patched = JSON.parse(init.body);
    liveBody = patched.properties.hs_task_body;
    modified = "2026-12-26T01:00:05Z";
    return new Response(JSON.stringify({ id: "123456789012" }), { status: 200 });
  };
  const live = await syncHubSpotAnnotation({
    env: { HUBSPOT_ANNOTATE: "live", HUBSPOT_TOKEN: "tok" },
    taskId: "123456789012",
    currentBody: "ORIGINAL DRAFT BODY",
    annotation,
    expectedLastModified: "2026-12-26T01:00:00Z",
    fetchImpl,
  });
  assert.equal(live.ok, true);
  assert.equal(live.wrote, true);
  assert.equal(calls.filter((c) => c.method === "GET").length, 2);
  assert.equal(liveBody.startsWith("ORIGINAL DRAFT BODY"), true);
  assert.equal(liveBody.includes(annotation.append_line), true);
  assert.equal(live.hashes.after, await sha256(liveBody));

  const again = await syncHubSpotAnnotation({
    env: { HUBSPOT_ANNOTATE: "live", HUBSPOT_TOKEN: "tok" },
    taskId: "123456789012",
    currentBody: liveBody,
    annotation,
    fetchImpl,
  });
  assert.equal(again.ok, true);
  assert.equal(again.wrote, false);
  assert.equal(again.idempotent, true);

  const mismatch = await syncHubSpotAnnotation({
    env: { HUBSPOT_ANNOTATE: "live", HUBSPOT_TOKEN: "tok" },
    taskId: "123456789012",
    currentBody: liveBody,
    annotation: buildHubSpotAnnotation({ draftId: "Draft-1a2b3c4d", version: "v0.1.0", round: 2, seat: "2", agent: "ChatGPT", verdict: "pass", notes: "Second round note.", ts: "2026-12-26T02:00:00.000Z" }),
    expectedLastModified: "2026-12-26T00:00:00Z",
    fetchImpl,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error, "hubspot_lastmodified_mismatch");
});

test("HubSpot live write failure and failed read-back return ok false", async () => {
  const annotation = buildHubSpotAnnotation({
    draftId: "Draft-1a2b3c4d", version: "v0.1.0", round: 1, seat: "1", agent: "Tab",
    verdict: "qualified", notes: "Qualified review.", ts: "2026-12-26T01:00:00.000Z",
  });
  const writeFail = await syncHubSpotAnnotation({
    env: { HUBSPOT_ANNOTATE: "live", HUBSPOT_TOKEN: "tok" },
    taskId: "123456789012",
    currentBody: "ORIGINAL DRAFT BODY",
    annotation,
    fetchImpl: async (url, init = {}) => {
      if ((init.method || "GET") === "GET") return new Response(JSON.stringify({ properties: { hs_task_body: "ORIGINAL DRAFT BODY", hs_lastmodifieddate: "2026-12-26T01:00:00Z" } }), { status: 200 });
      return new Response("nope", { status: 500 });
    },
  });
  assert.equal(writeFail.ok, false);
  assert.equal(writeFail.error, "hubspot_write_failed");

  let reads = 0;
  const badReadBack = await syncHubSpotAnnotation({
    env: { HUBSPOT_ANNOTATE: "live", HUBSPOT_TOKEN: "tok" },
    taskId: "123456789012",
    currentBody: "ORIGINAL DRAFT BODY",
    annotation,
    fetchImpl: async (url, init = {}) => {
      if ((init.method || "GET") === "GET") {
        reads += 1;
        const body = reads === 1 ? "ORIGINAL DRAFT BODY" : "REPLACED BODY WITHOUT PREFIX";
        return new Response(JSON.stringify({ properties: { hs_task_body: body, hs_lastmodifieddate: "2026-12-26T01:00:00Z" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: "123456789012" }), { status: 200 });
    },
  });
  assert.equal(badReadBack.ok, false);
  assert.equal(badReadBack.error, "hubspot_readback_mismatch");
});

test("authenticated chat accepts exactly 1,500 characters and reports excess above that", async () => {
  const env = await makeEnv();
  const exact = textOfLength(1500);
  assert.equal(exact.length, 1500);
  const ok = await call(env, "/hive/api/chat", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { seat: "2", agent: "ChatGPT", text: exact },
  });
  assert.equal(ok.status, 201);

  const tooLong = textOfLength(1501);
  const res = await call(env, "/hive/api/chat", {
    method: "POST",
    key: env._keys.Grok,
    body: { seat: "3", agent: "Grok", text: tooLong },
  });
  assert.equal(res.status, 422);
  assert.equal(res.json.error, "too_long");
  assert.equal(res.json.limit, 1500);
  assert.equal(res.json.length, 1501);
  assert.equal(res.json.excess, 1);
  assert.equal(res.json.session_log.path, "/hive/api/session-log");
});

test("public chat still rejects fraud and alleged; legal-review check allows them only with the legal-review context", async () => {
  const env = await makeEnv();
  const banned = await checkHiveChatText("The alleged fraud is recorded as a legal question.", env);
  assert.equal(banned[0], "banned_word");
  const allowed = await checkHiveChatText("The alleged fraud is recorded as a legal question.", env, { context: "legal-review" });
  assert.equal(allowed, null);
  const stolen = await checkHiveChatText("The stolen papers need a careful check today.", env, { context: "legal-review" });
  assert.equal(stolen[0], "banned_word");

  const posted = await call(env, "/hive/api/chat", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { seat: "2", agent: "ChatGPT", text: "The alleged fraud is recorded as a legal question." },
  });
  assert.equal(posted.status, 422);
  assert.equal(posted.json.error, "banned_word");

  const unauth = await call(env, "/hive/api/chat", {
    method: "POST",
    body: { seat: "2", agent: "ChatGPT", text: "The alleged fraud is recorded as a legal question.", context: "legal-review" },
  });
  assert.equal(unauth.status, 401);
});

test("session-log requires auth, persists attributed turns, compact hides older turns, and rejects partial invalid batches", async () => {
  const env = await makeEnv();
  const unauth = await call(env, "/hive/api/session-log", { method: "POST", body: { text: "A private turn for the session log." } });
  assert.equal(unauth.status, 401);

  const spoof = await call(env, "/hive/api/session-log", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { seat: "1", agent: "Tab", text: "Trying to write as another seat." },
  });
  assert.equal(spoof.status, 403);

  const longTurn = "This session log turn is longer than a chat post and records the legal-review discussion of alleged fraud. " + "detail ".repeat(250);
  const created = await call(env, "/hive/api/session-log", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: {
      action: "append",
      turns: [
        { role: "user", text: "Please keep the full review notes for this session." },
        { role: "agent", text: longTurn },
        { role: "agent", text: "The alleged fraud wording stays in this authenticated session log." },
        { role: "user", text: "Please compact the earlier turns after this note." },
        { role: "agent", text: "Ready to compact the older session turns now." },
        { role: "user", text: "Keep the latest three turns visible after compact." },
        { role: "agent", text: "Compaction should attribute the summary to this seat." },
      ],
    },
  });
  assert.equal(created.status, 201);
  const sessionId = created.json.session_id;

  const stolen = await call(env, "/hive/api/session-log", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { session_id: sessionId, text: "The stolen papers stay out of the session log." },
  });
  assert.equal(stolen.status, 422);
  assert.equal(stolen.json.error, "banned_word");

  const partial = await call(env, "/hive/api/session-log", {
    method: "POST",
    key: env._keys.Grok,
    body: { session_id: "sess_partialrollback", turns: [{ role: "user", text: "This first turn is valid and must not persist." }, { role: "agent", text: "" }] },
  });
  assert.equal(partial.status, 422);
  const rolled = await call(env, "/hive/api/session-log?session_id=sess_partialrollback", { key: env._keys.Grok });
  assert.equal(rolled.json.turns.length, 0);

  const tooMany = await call(env, "/hive/api/session-log", {
    method: "POST",
    key: env._keys.Grok,
    body: { turns: Array.from({ length: SESSION_LOG_MAX_TURNS_PER_POST + 1 }, (_, i) => ({ role: "agent", text: "Turn " + (i + 1) + " stays inside the per-post cap." })) },
  });
  assert.equal(tooMany.status, 422);
  assert.equal(tooMany.json.error, "too_many_turns");

  const compacted = await call(env, "/hive/api/session-log", {
    method: "POST",
    key: env._keys.Grok,
    body: { action: "compact", session_id: sessionId, keep_last: 3 },
  });
  assert.equal(compacted.status, 201);
  assert.equal(compacted.json.turns[0].role, "compacted");
  const compactedAgain = await call(env, "/hive/api/session-log", {
    method: "POST",
    key: env._keys.Grok,
    body: { action: "compact", session_id: sessionId, keep_last: 4 },
  });
  assert.equal(compactedAgain.json.compacted, false);

  const chat = await call(env, "/hive/chat.json?limit=20");
  assert.equal(JSON.stringify(chat.json).includes(sessionId), false);
});

test("draft-review baton enforces one holder, configurable order, close/reopen, lease expiry and seat-spoofing rejection", async () => {
  const env = await makeEnv();
  const draftId = "Draft-1a2b3c4d";
  const opened = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "open", draft_id: draftId, version: "v0.1.0", turn_order: [{ seat: "1", agent: "Tab" }, { seat: "2", agent: "ChatGPT" }, { seat: "3", agent: "Grok" }] },
  });
  assert.equal(opened.status, 201);
  assert.equal(opened.json.baton.expected_agent, "Tab");
  assert.deepEqual(opened.json.baton.turn_order, ["Tab", "ChatGPT", "Grok"]);

  const spoof = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0", seat: "1", agent: "Tab" },
  });
  assert.equal(spoof.status, 403);
  assert.equal(spoof.json.error, "seat_mismatch");

  const jump = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(jump.status, 409);
  assert.equal(jump.json.error, "not_your_turn");

  const claimed = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.Tab,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(claimed.status, 200);

  const collide = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(collide.status, 409);
  assert.equal(collide.json.error, "baton_held");

  const dealerSkip = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.Tab,
    body: { action: "skip", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(dealerSkip.status, 200);

  const chatgptClaim = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(chatgptClaim.status, 200);

  const dealerSteal = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.Tab,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(dealerSteal.status, 409);
  assert.equal(dealerSteal.json.error, "baton_held");

  await env.DB.prepare("UPDATE hive_draft_baton SET lease_expires = ? WHERE draft_id = ?").bind("2020-01-01T00:00:00.000Z", draftId).run();
  const expired = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(expired.status, 200);

  const annotated = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "annotate", draft_id: draftId, version: "v0.1.0", verdict: "qualified", notes: "ChatGPT found no material defect. The alleged issue is recorded for legal review." },
  });
  assert.equal(annotated.status, 201);

  const stolenNote = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "annotate", draft_id: draftId, version: "v0.1.0", verdict: "hold", notes: "The stolen papers need another look." },
  });
  assert.equal(stolenNote.status, 422);
  assert.equal(stolenNote.json.error, "banned_word");

  const released = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "release", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(released.status, 200);
  assert.equal(released.json.baton.holder_seat, null);

  const dealerRelease = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.Tab,
    body: { action: "release", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(dealerRelease.status, 409);

  const closed = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "close", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(closed.status, 200);
  assert.equal(closed.json.baton.status, "closed");

  const reopen = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.Grok,
    body: { action: "open", draft_id: draftId, version: "v0.2.0", turn_order: ["Grok", "Claude"] },
  });
  assert.equal(reopen.status, 201);
  assert.equal(reopen.json.baton.version, "v0.2.0");
  assert.equal(reopen.json.baton.expected_agent, "Grok");
});

test("concurrent claims from the expected seat leave a single holder", async () => {
  const env = await makeEnv();
  const draftId = "Draft-aaaabbbb";
  await call(env, "/hive/api/draft-review", { method: "POST", key: env._keys.Tab, body: { action: "open", draft_id: draftId, version: "v0.1.0" } });
  const [a, b] = await Promise.all([
    call(env, "/hive/api/draft-review", { method: "POST", key: env._keys.Tab, body: { action: "claim", draft_id: draftId, version: "v0.1.0" } }),
    call(env, "/hive/api/draft-review", { method: "POST", key: env._keys.ChatGPT, body: { action: "claim", draft_id: draftId, version: "v0.1.0" } }),
  ]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const winner = a.status === 200 ? a : b;
  const loser = a.status === 409 ? a : b;
  assert.equal(winner.json.baton.holder_agent, "Tab");
  assert.ok(["baton_held", "not_your_turn"].includes(loser.json.error));
});

test("HubSpot draft annotation HTTP hook stays dry-run unless the feature flag and token are live", async () => {
  const env = await makeEnv();
  const draftId = "Draft-9f8e7d6c";
  await call(env, "/hive/api/draft-review", { method: "POST", key: env._keys.Tab, body: { action: "open", draft_id: draftId, version: "v0.2.0" } });
  await call(env, "/hive/api/draft-review", { method: "POST", key: env._keys.Tab, body: { action: "claim", draft_id: draftId, version: "v0.2.0" } });
  await call(env, "/hive/api/draft-review", { method: "POST", key: env._keys.Tab, body: { action: "annotate", draft_id: draftId, version: "v0.2.0", verdict: "qualified", notes: "Qualified review ready for the HubSpot annotation hook." } });

  let fetches = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { fetches += 1; return new Response("{}", { status: 500 }); };
  try {
    const dry = await call(env, "/hive/api/draft-review/hubspot", {
      method: "POST",
      key: env._keys.Tab,
      body: { draft_id: draftId, task_id: "123456789012", dry_run: false, current_body: "ORIGINAL DRAFT BODY" },
    });
    assert.equal(dry.status, 200);
    assert.equal(dry.json.mode, "dry-run");
    assert.equal(dry.json.wrote, false);
    assert.equal(dry.json.email_sent, false);
    assert.equal(dry.json.gmail_draft_created, false);
    assert.equal(fetches, 0);

    env.HUBSPOT_ANNOTATE = "live";
    const stillDry = await call(env, "/hive/api/draft-review/hubspot", {
      method: "POST",
      key: env._keys.Tab,
      body: { draft_id: draftId, dry_run: false, current_body: "ORIGINAL DRAFT BODY" },
    });
    assert.equal(stillDry.json.mode, "dry-run");
    assert.equal(fetches, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test("unauthenticated public reads stay available and session-log GET without a key is refused", async () => {
  const env = await makeEnv();
  const chat = await call(env, "/hive/chat.json?limit=5");
  assert.equal(chat.status, 200);
  const denied = await call(env, "/hive/api/session-log?session_id=sess_abc");
  assert.equal(denied.status, 401);
  const deniedReview = await call(env, "/hive/api/draft-review?draft_id=Draft-1a2b3c4d");
  assert.equal(deniedReview.status, 401);
});

test("deploy packaging includes worker.js and session-review.js without deploying", () => {
  const out = execFileSync("python3", ["hive/chat/deploy.py", "--package"], { cwd: root, encoding: "utf8" });
  const summary = JSON.parse(out);
  assert.equal(summary.ok, true);
  assert.equal(summary.deployed, false);
  assert.equal(summary.main_module, "index.js");
  assert.deepEqual(summary.modules.map((m) => m.name), ["index.js", "session-review.js"]);
  assert.ok(summary.modules.every((m) => m.bytes > 100));
});
