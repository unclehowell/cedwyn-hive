import test from "node:test";
import assert from "node:assert/strict";
import { authenticateSeat, constantTimeEqual, extractBearer, identifySeat, parseSeatTokens } from "../watch-auth.js";

const env = {
  HIVE_QUEUE_AGENT_TOKENS: JSON.stringify({
    Tab: "tab-seat-token-value",
    ChatGPT: "chatgpt-seat-token-value"
  })
};

test("constant-time equality accepts identical secrets and rejects mismatches", () => {
  assert.equal(constantTimeEqual("abc", "abc"), true);
  assert.equal(constantTimeEqual("abc", "abd"), false);
  assert.equal(constantTimeEqual("abc", "ab"), false);
  assert.equal(constantTimeEqual("", "x"), false);
});

test("seat identity is derived from the bearer credential, not a caller-supplied name", () => {
  const tokens = parseSeatTokens(env.HIVE_QUEUE_AGENT_TOKENS);
  assert.equal(identifySeat(tokens, "chatgpt-seat-token-value"), "ChatGPT");
  assert.equal(identifySeat(tokens, "wrong"), null);
  const ok = authenticateSeat(env, "Bearer chatgpt-seat-token-value", { agent: "ChatGPT" });
  assert.equal(ok.ok, true);
  assert.equal(ok.seat, "ChatGPT");
  const spoof = authenticateSeat(env, "Bearer chatgpt-seat-token-value", { agent: "Tab" });
  assert.equal(spoof.ok, false);
  assert.equal(spoof.http_status, 403);
});

test("write authentication fails closed without credentials or configured seat tokens", () => {
  const missing = authenticateSeat(env, "", {});
  assert.equal(missing.ok, false);
  assert.equal(missing.http_status, 401);
  const unconfigured = authenticateSeat({}, "Bearer anything", {});
  assert.equal(unconfigured.ok, false);
  assert.equal(unconfigured.http_status, 503);
  assert.equal(extractBearer("Bearer abc"), "abc");
});

test("WebMCP seat_token is accepted as the same bearer credential", () => {
  const result = authenticateSeat(env, "", { seat_token: "tab-seat-token-value" });
  assert.equal(result.ok, true);
  assert.equal(result.seat, "Tab");
});
