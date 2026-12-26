import test from "node:test";
import assert from "node:assert/strict";
import {
  JSONRPC_BATCH_MAX,
  validateJsonRpcMessage,
  validateJsonRpcPayload,
  validateToolArguments
} from "../watch-validate.js";

test("JSON-RPC 2.0 version and method are required", () => {
  assert.equal(validateJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "ping" }).ok, true);
  const badVersion = validateJsonRpcMessage({ jsonrpc: "1.0", id: 1, method: "ping" });
  assert.equal(badVersion.ok, false);
  assert.equal(badVersion.error.code, -32600);
  const badMethod = validateJsonRpcMessage({ jsonrpc: "2.0", id: 1 });
  assert.equal(badMethod.ok, false);
});

test("JSON-RPC batches are capped", () => {
  const ok = validateJsonRpcPayload([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
  assert.equal(ok.ok, true);
  assert.equal(ok.batch, true);
  const empty = validateJsonRpcPayload([]);
  assert.equal(empty.ok, false);
  const tooBig = validateJsonRpcPayload(Array.from({ length: JSONRPC_BATCH_MAX + 1 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" })));
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.body.error.message, /batch exceeds/);
});

test("schema-required fields and length bounds are enforced at runtime", () => {
  const missingNote = validateToolArguments("release_baton", { branch: "research" });
  assert.equal(missingNote.ok, false);
  assert.match(missingNote.error, /note is required/);
  const tooLong = validateToolArguments("release_baton", { branch: "research", note: "x".repeat(801) });
  assert.equal(tooLong.ok, false);
  const ok = validateToolArguments("release_baton", { branch: "research", note: "done" });
  assert.equal(ok.ok, true);
  const badType = validateToolArguments("claim_baton", { branch: { nested: true } });
  assert.equal(badType.ok, false);
  const log = validateToolArguments("log_update", { site: "research", summary: "updated copy" });
  assert.equal(log.ok, true);
});
