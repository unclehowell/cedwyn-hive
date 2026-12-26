import test from "node:test";
import assert from "node:assert/strict";
import { corsHeaders, corsPreflight, isAllowedOrigin, withCors } from "../watch-cors.js";
import { readJsonBody } from "../watch-json.js";
import { authenticateAgent, authorizeWrite, parseTokenMap } from "../watch-auth.js";
import { AGENTS_MD, LIVE_MCP_TOOLS } from "../agents-md.js";
import { capacityError, countedPut, KV_WRITE_CAP } from "../watch-capacity.js";
import { casUpdate, createMemoryStore } from "../watch-cas.js";
import {
  claimBatonState,
  releaseExpiredBaton,
  sweepExpiredBatons,
  viewBaton
} from "../baton-core.js";
import { claimStoredBaton, readBaton, releaseStoredBaton } from "../watch-baton-store.js";

function req(body, headers = {}) {
  return new Request("https://watch.bucklerfamily.estate/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body
  });
}

test("CORS allows estate HTTPS origins and rejects others", () => {
  assert.equal(isAllowedOrigin("https://bucklerfamily.estate"), true);
  assert.equal(isAllowedOrigin("https://watch.bucklerfamily.estate"), true);
  assert.equal(isAllowedOrigin("https://evil.example"), false);
  const allowed = corsHeaders(req("{}", { origin: "https://hive.bucklerfamily.estate" }));
  assert.equal(allowed["access-control-allow-origin"], "https://hive.bucklerfamily.estate");
  assert.match(allowed["access-control-allow-headers"], /Authorization/);
  assert.match(allowed["access-control-allow-headers"], /X-Watch-Token/);
  const denied = corsPreflight(req("{}", { origin: "https://evil.example" }));
  assert.equal(denied.status, 403);
});

test("withCors strips wildcard origins from upstream responses", async () => {
  const upstream = new Response("ok", { headers: { "access-control-allow-origin": "*" } });
  const wrapped = withCors(req("{}", { origin: "https://bucklerfamily.estate" }), upstream);
  assert.equal(wrapped.headers.get("access-control-allow-origin"), "https://bucklerfamily.estate");
});

test("POST null and malformed JSON are HTTP 400 validation errors", async () => {
  const nil = await readJsonBody(req("null"));
  assert.equal(nil.ok, false);
  assert.equal(nil.status, 400);
  const bad = await readJsonBody(req("{"));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /malformed JSON/);
  const primitive = await readJsonBody(req("\"nope\""));
  assert.equal(primitive.ok, false);
  const object = await readJsonBody(req("{\"jsonrpc\":\"2.0\"}"));
  assert.equal(object.ok, true);
  const batch = await readJsonBody(req("[{\"id\":1}]"), { allowArray: true });
  assert.equal(batch.ok, true);
  const badBatch = await readJsonBody(req("[null]"), { allowArray: true });
  assert.equal(badBatch.ok, false);
});

test("agent tokens bind identity and reject impersonation", () => {
  const env = { WATCH_AGENT_TOKENS: JSON.stringify({ Tab: "tab-token", Grok: "grok-token" }) };
  assert.equal(authenticateAgent(env, "Tab", "tab-token").ok, true);
  assert.equal(authenticateAgent(env, "Tab", "grok-token").ok, false);
  assert.equal(authenticateAgent(env, "Grok", "tab-token").ok, false);
  assert.equal(authenticateAgent({}, "Tab", "tab-token").status, 503);
  const args = { agent: "Tab", token: "grok-token" };
  const denied = authorizeWrite(env, "claim_baton", args, req("{}", { authorization: "Bearer grok-token" }));
  assert.equal(denied.ok, false);
  const allowed = authorizeWrite(env, "claim_baton", { agent: "Tab" }, req("{}", { authorization: "Bearer tab-token" }));
  assert.equal(allowed.ok, true);
  assert.equal(authorizeWrite(env, "get_baton", { branch: "research" }, req("{}")).ok, true);
  assert.deepEqual(Object.keys(parseTokenMap(env)).sort(), ["Grok", "Tab"]);
});

test("agents.md lists all 15 live MCP tools", () => {
  assert.equal(LIVE_MCP_TOOLS.length, 15);
  for (const name of LIVE_MCP_TOOLS) assert.match(AGENTS_MD, new RegExp("\\b" + name + "\\b"));
  assert.match(AGENTS_MD, /agent token/);
});

test("KV capacity exhaustion is an explicit error, not a silent drop", async () => {
  const st = { kvw: { day: new Date().toISOString().slice(0, 10), n: KV_WRITE_CAP } };
  const blocked = capacityError(st);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.http_status, 429);
  const env = { WATCH: { put: async () => { throw new Error("must not write"); } } };
  const written = await countedPut(env, st, "changes", []);
  assert.equal(written.ok, false);
});

test("CAS rejects a stale version instead of last-write-wins", async () => {
  const store = createMemoryStore({ baton: { batons: {}, __cas_version: 1 } });
  const first = await store.cas("baton", 1, { batons: { a: 1 } });
  assert.equal(first.ok, true);
  const stale = await store.cas("baton", 1, { batons: { a: 2 } });
  assert.equal(stale.ok, false);
  assert.equal(stale.conflict, true);
  const updated = await casUpdate(store, "baton", (doc) => {
    doc.batons.ok = true;
    return { ok: true };
  });
  assert.equal(updated.ok, true);
});

test("expired batons are released and cannot block a later claim", async () => {
  const now = Date.parse("2026-12-26T02:00:00Z");
  const expired = {
    branch: "unclehowell/datro@research",
    holder: "StaleAgent",
    holder_side: "other",
    expires: "2026-12-26T01:00:00Z"
  };
  const cleaned = releaseExpiredBaton(expired, now);
  assert.equal(cleaned.holder, null);
  assert.equal(cleaned.released_by, "expiry");
  const view = viewBaton(expired, expired.branch, now);
  assert.equal(view.live, false);
  const claimed = claimBatonState(expired, { key: expired.branch, agent: "Grok", side: "other", now });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.baton.holder, "Grok");
  const swept = sweepExpiredBatons({ [expired.branch]: expired }, now);
  assert.equal(swept.released.length, 1);
});

test("CAS baton store lets a second agent claim after expiry", async () => {
  const env = { __WATCH_MEMORY_STORE: createMemoryStore() };
  const key = "unclehowell/datro@research";
  const first = await claimStoredBaton(env, key, "Tab", "tab", Date.parse("2026-12-26T00:00:00Z"));
  assert.equal(first.ok, true);
  const blocked = await claimStoredBaton(env, key, "Grok", "other", Date.parse("2026-12-26T00:30:00Z"));
  assert.equal(blocked.ok, false);
  const later = await claimStoredBaton(env, key, "Grok", "other", Date.parse("2026-12-26T03:00:00Z"));
  assert.equal(later.ok, true);
  assert.equal(later.baton.holder, "Grok");
  const view = await readBaton(env, key, Date.parse("2026-12-26T03:00:00Z"));
  assert.equal(view.holder, "Grok");
  const released = await releaseStoredBaton(env, key, "Grok", "other", "done", "next", "tab", Date.parse("2026-12-26T03:10:00Z"));
  assert.equal(released.ok, true);
  assert.equal(released.baton.holder, null);
});
