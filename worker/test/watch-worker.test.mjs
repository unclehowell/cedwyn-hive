import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { AGENTS_MD, LIVE_MCP_TOOLS } from "../agents-md.js";

test("worker source no longer uses wildcard CORS or unauthenticated write claims", async () => {
  const source = await readFile(new URL("../index.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /access-control-allow-origin": "\*"/);
  assert.match(source, /readJsonBody/);
  assert.match(source, /authorizeWrite/);
  assert.match(source, /claimStoredBaton/);
  assert.match(source, /capacityError/);
  assert.match(source, /LIVE_MCP_TOOLS/);
  assert.match(source, /export \{ WatchState \}/);
});

test("packaging includes the new Watch modules", async () => {
  const pack = await readFile(new URL("../../scripts/package-worker.mjs", import.meta.url), "utf8");
  for (const name of ["agents-md.js", "watch-cors.js", "watch-json.js", "watch-auth.js", "watch-state.js", "baton-core.js"]) {
    assert.match(pack, new RegExp(name.replace(".", "\\.")));
  }
});

test("live tool list has 15 names and agents.md is in parity", () => {
  assert.equal(LIVE_MCP_TOOLS.length, 15);
  assert.equal(new Set(LIVE_MCP_TOOLS).size, 15);
  for (const tool of LIVE_MCP_TOOLS) assert.ok(AGENTS_MD.includes(tool));
});
