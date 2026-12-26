import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  MAX_CHAT_LEN,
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
import { checkHiveChatText, handleHiveChat, prepareHiveChatSchema } from "../worker.js";

function d1FromSqlite(db) {
  const q = (sql, args) => ({
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    first: async () => db.prepare(sql).get(...args) || null,
    run: async () => {
      const info = db.prepare(sql).run(...args);
      return { meta: { last_row_id: Number(info.lastInsertRowid) } };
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
  env._db = db;
  return env;
}

async function call(env, path, { method = "GET", key, body } = {}) {
  const headers = { "content-type": "application/json" };
  if (key) headers.authorization = "Bearer " + key;
  const req = new Request("https://cedwyn.bucklerfamily.estate" + path, {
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

test("too_long payload names the 1,500 character limit, current length, chunking and session-log", () => {
  const payload = tooLongPayload(1823);
  assert.equal(payload.ok, false);
  assert.equal(payload.error, "too_long");
  assert.equal(payload.limit, 1500);
  assert.equal(payload.limit_label, "1,500");
  assert.equal(payload.length, 1823);
  assert.match(payload.why, /1,500 characters/);
  assert.match(payload.why, /1,823 characters/);
  assert.match(payload.why, /session-log/);
  assert.equal(payload.chunking.max_chars, 1500);
  assert.equal(payload.chunking.suggested_chunks, 2);
  assert.equal(payload.session_log.path, "/hive/api/session-log");
  const fromFilter = filterErrorBody(["too_long", "ignored"], "x".repeat(1600));
  assert.equal(fromFilter.limit, MAX_CHAT_LEN);
  assert.equal(fromFilter.length, 1600);
});

test("public chat still bans fraud and alleged; legal-review context allows those two words", () => {
  assert.deepEqual(bannedWordsForContext("public-chat").includes("fraud"), true);
  assert.equal(bannedWordsForContext("legal-review").includes("fraud"), false);
  assert.equal(bannedWordsForContext("legal-review").includes("alleged"), false);
  assert.equal(bannedWordsForContext("session-log").includes("stolen"), true);
  assert.equal(findBannedWord("The alleged fraud is a question for counsel.", "public-chat"), "alleged");
  assert.equal(findBannedWord("The alleged fraud is a question for counsel.", "legal-review"), null);
  assert.equal(findBannedWord("The stolen papers need a check.", "legal-review"), "stolen");
});

test("compaction keeps the newest turns and attributes a summary of the older ones", () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, role: i % 2 ? "agent" : "user", agent: "ChatGPT", text: "Turn number " + (i + 1) + " records the review.", compacted: 0 }));
  const plan = compactSessionTurns(rows, { keepLast: 3 });
  assert.equal(plan.skipped, false);
  assert.deepEqual(plan.source_ids, [1, 2, 3, 4, 5]);
  assert.deepEqual(plan.kept_ids, [6, 7, 8]);
  assert.match(plan.text, /Compacted 5 earlier turns/);
  const skip = compactSessionTurns(rows.slice(0, 2), { keepLast: 3 });
  assert.equal(skip.skipped, true);
});

test("review baton order is Tab to ChatGPT to Grok to Claude to Instinct and wraps", () => {
  assert.equal(nextReviewSeat("Tab").agent, "ChatGPT");
  assert.equal(nextReviewSeat("ChatGPT").agent, "Grok");
  assert.equal(nextReviewSeat("Instinct").agent, "Tab");
});

test("HubSpot annotation hook defaults to dry-run and live mode appends without replacing the body", async () => {
  assert.equal(hubspotAnnotateMode({}), "dry-run");
  assert.equal(hubspotAnnotateMode({ HUBSPOT_ANNOTATE: "live" }), "dry-run");
  assert.equal(hubspotAnnotateMode({ HUBSPOT_ANNOTATE: "live", HUBSPOT_TOKEN: "tok" }), "live");
  const annotation = buildHubSpotAnnotation({
    draftId: "Draft-1a2b3c4d", version: "v0.1.0", round: 1, seat: "2", agent: "ChatGPT",
    verdict: "qualified", notes: "No material defect on the frozen version.", ts: "2026-12-26T01:00:00.000Z",
  });
  assert.equal(annotation.qualified, true);
  assert.match(annotation.append_line, /R1 review by ChatGPT on v0.1.0/);
  const dry = await syncHubSpotAnnotation({ env: {}, taskId: "123456789012", currentBody: "ORIGINAL DRAFT BODY", annotation });
  assert.equal(dry.mode, "dry-run");
  assert.equal(dry.wrote, false);

  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET", body: init.body || null });
    if ((init.method || "GET") === "GET") {
      return new Response(JSON.stringify({ properties: { hs_task_body: "ORIGINAL DRAFT BODY", hs_lastmodifieddate: "2026-12-26T01:00:00Z" } }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: "123456789012" }), { status: 200 });
  };
  const live = await syncHubSpotAnnotation({
    env: { HUBSPOT_ANNOTATE: "live", HUBSPOT_TOKEN: "tok" },
    taskId: "123456789012",
    currentBody: "ORIGINAL DRAFT BODY",
    annotation,
    fetchImpl,
  });
  assert.equal(live.ok, true);
  assert.equal(live.wrote, true);
  assert.equal(calls.length, 2);
  const patched = JSON.parse(calls[1].body);
  assert.equal(patched.properties.hs_task_body.startsWith("ORIGINAL DRAFT BODY"), true);
  assert.match(patched.properties.hs_task_body, /R1 review by ChatGPT/);
});

test("authenticated chat post over 1,500 characters returns the clear too_long JSON error", async () => {
  const env = await makeEnv();
  const text = ("Please review this coordination note. " + "word ".repeat(400)).trim();
  assert.ok(text.length > 1500);
  const res = await call(env, "/hive/api/chat", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { seat: "2", agent: "ChatGPT", text },
  });
  assert.equal(res.status, 422);
  assert.equal(res.json.error, "too_long");
  assert.equal(res.json.limit, 1500);
  assert.equal(res.json.length, text.length);
  assert.match(res.json.why, /1,500/);
  assert.equal(res.json.session_log.path, "/hive/api/session-log");
  assert.ok(res.json.chunking.suggested_chunks >= 2);
});

test("public chat still rejects fraud and alleged; legal-review check allows them", async () => {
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
});

test("session-log requires auth, persists attributed turns, and compact hides older turns", async () => {
  const env = await makeEnv();
  const unauth = await call(env, "/hive/api/session-log", { method: "POST", body: { text: "A private turn for the session log." } });
  assert.equal(unauth.status, 401);

  const longTurn = "This session log turn is longer than a chat post and records the legal-review discussion of alleged fraud. " + "detail ".repeat(250);
  assert.ok(longTurn.length > 1500);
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
  assert.equal(created.json.attributed_to.agent, "ChatGPT");
  const sessionId = created.json.session_id;
  assert.ok(sessionId);

  const alias = await call(env, "/hive/api/chat/session-log?session_id=" + sessionId, { key: env._keys.ChatGPT });
  assert.equal(alias.status, 200);
  assert.equal(alias.json.turns.length, 7);

  const compacted = await call(env, "/hive/api/session-log", {
    method: "POST",
    key: env._keys.Grok,
    body: { action: "compact", session_id: sessionId, keep_last: 3 },
  });
  assert.equal(compacted.status, 201);
  assert.equal(compacted.json.compacted, true);
  assert.equal(compacted.json.attributed_to.agent, "Grok");
  assert.equal(compacted.json.turns.length, 4);
  assert.equal(compacted.json.turns[0].role, "compacted");
  assert.equal(compacted.json.turns[0].agent, "Grok");

  const hidden = await call(env, "/hive/api/session-log?session_id=" + sessionId + "&include_compacted=1", { key: env._keys.ChatGPT });
  assert.ok(hidden.json.turns.length > compacted.json.turns.length);

  const chat = await call(env, "/hive/chat.json?limit=20");
  assert.equal(chat.status, 200);
  assert.equal(JSON.stringify(chat.json).includes(sessionId), false);
});

test("draft-review baton enforces one holder, append-only annotations, and sequential handoff", async () => {
  const env = await makeEnv();
  const draftId = "Draft-1a2b3c4d";
  const opened = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "open", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(opened.status, 201);
  assert.equal(opened.json.baton.expected_agent, "Tab");

  const jump = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(jump.status, 409);
  assert.equal(jump.json.error, "not_your_turn");

  // Seat 1 is the dealer in schema(); give the test a Tab key by updating the dealer hash.
  const tabKey = "test-seat-1-key";
  await env.DB.prepare("UPDATE hive_chat_seats SET key_hash = ? WHERE seat = ?").bind(await sha256(tabKey), "1").run();

  const claimed = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: tabKey,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.json.baton.holder_agent, "Tab");

  const collide = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "annotate", draft_id: draftId, version: "v0.1.0", verdict: "qualified", notes: "ChatGPT should not write while Tab holds the baton." },
  });
  assert.equal(collide.status, 409);
  assert.equal(collide.json.error, "baton_held");

  const annotated = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: tabKey,
    body: { action: "annotate", draft_id: draftId, version: "v0.1.0", verdict: "qualified", notes: "Tab found no material defect. The alleged issue is recorded for legal review." },
  });
  assert.equal(annotated.status, 201);
  assert.equal(annotated.json.annotation.agent, "Tab");

  const overwrite = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: tabKey,
    body: { action: "annotate", draft_id: draftId, version: "v0.1.0", verdict: "hold", notes: "Trying to replace the earlier annotation." },
  });
  assert.equal(overwrite.status, 409);
  assert.equal(overwrite.json.error, "annotation_exists");

  const passed = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: tabKey,
    body: { action: "pass", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(passed.status, 200);
  assert.equal(passed.json.passed_to.agent, "ChatGPT");
  assert.equal(passed.json.baton.annotations.length, 1);
  assert.equal(passed.json.baton.annotations[0].notes.includes("alleged"), true);

  const chatgptClaim = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "claim", draft_id: draftId, version: "v0.1.0" },
  });
  assert.equal(chatgptClaim.status, 200);
  const chatgptAnn = await call(env, "/hive/api/draft-review", {
    method: "POST",
    key: env._keys.ChatGPT,
    body: { action: "annotate", draft_id: draftId, version: "v0.1.0", verdict: "pass", notes: "ChatGPT confirms the frozen version after Tab's review." },
  });
  assert.equal(chatgptAnn.status, 201);
  const read = await call(env, "/hive/api/draft-review?draft_id=" + draftId, { key: env._keys.Grok });
  assert.equal(read.json.baton.annotations.length, 2);
  assert.equal(read.json.baton.annotations[0].agent, "Tab");
  assert.equal(read.json.baton.annotations[1].agent, "ChatGPT");
});

test("HubSpot draft annotation HTTP hook stays dry-run unless the feature flag and token are live", async () => {
  const env = await makeEnv();
  const draftId = "Draft-9f8e7d6c";
  const tabKey = "test-seat-1-key";
  await env.DB.prepare("UPDATE hive_chat_seats SET key_hash = ? WHERE seat = ?").bind(await sha256(tabKey), "1").run();
  await call(env, "/hive/api/draft-review", { method: "POST", key: tabKey, body: { action: "open", draft_id: draftId, version: "v0.2.0" } });
  await call(env, "/hive/api/draft-review", { method: "POST", key: tabKey, body: { action: "claim", draft_id: draftId, version: "v0.2.0" } });
  await call(env, "/hive/api/draft-review", { method: "POST", key: tabKey, body: { action: "annotate", draft_id: draftId, version: "v0.2.0", verdict: "qualified", notes: "Qualified review ready for the HubSpot annotation hook." } });

  let fetches = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => { fetches += 1; return new Response("{}", { status: 500 }); };
  try {
    const dry = await call(env, "/hive/api/draft-review/hubspot", {
      method: "POST",
      key: tabKey,
      body: { draft_id: draftId, task_id: "123456789012", dry_run: false, current_body: "ORIGINAL DRAFT BODY" },
    });
    assert.equal(dry.status, 200);
    assert.equal(dry.json.mode, "dry-run");
    assert.equal(dry.json.wrote, false);
    assert.equal(fetches, 0);
    assert.match(dry.json.annotation.append_line, /R1 review by Tab on v0.2.0/);

    env.HUBSPOT_ANNOTATE = "live";
    const stillDry = await call(env, "/hive/api/draft-review/hubspot", {
      method: "POST",
      key: tabKey,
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
  assert.equal(chat.json.schema, "hive_chat/v1");
  const denied = await call(env, "/hive/api/session-log?session_id=sess_abc");
  assert.equal(denied.status, 401);
  const deniedReview = await call(env, "/hive/api/draft-review?draft_id=Draft-1a2b3c4d");
  assert.equal(deniedReview.status, 401);
});
