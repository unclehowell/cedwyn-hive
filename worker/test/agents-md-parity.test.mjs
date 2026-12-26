import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LIVE_TOOLS = [
  "list_sites",
  "get_changes",
  "get_status",
  "add_site",
  "log_update",
  "get_baton",
  "claim_baton",
  "release_baton",
  "check_text",
  "check_now",
  "hive_next_job",
  "hive_list_jobs",
  "hive_claim_job",
  "hive_renew_job",
  "hive_release_job"
];

test("/agents.md documents all 15 live tools, seat bearer auth and the hardened baton lifecycle", async () => {
  const source = await readFile(path.join(root, "worker/index.js"), "utf8");
  const validate = await readFile(path.join(root, "worker/watch-validate.js"), "utf8");
  const start = source.indexOf("const AGENTS_MD = `");
  const end = source.indexOf("`;\nconst H =");
  assert.ok(start >= 0 && end > start, "AGENTS_MD template missing");
  const md = source.slice(start + "const AGENTS_MD = `".length, end);
  for (const tool of LIVE_TOOLS) {
    assert.ok(md.includes(tool), "agents.md missing tool " + tool);
    assert.ok(source.includes('name: "' + tool + '"'), "TOOLS missing " + tool);
  }
  assert.match(md, /Authorization: Bearer/);
  assert.match(md, /HIVE_QUEUE_AGENT_TOKENS/);
  assert.match(md, /expired/i);
  assert.match(md, /constant-time/);
  assert.doesNotMatch(md, /No signup, no key/);
  assert.match(source, /access-control-allow-headers": "content-type, authorization/);
  assert.match(validate, /jsonrpc must be/);
});
