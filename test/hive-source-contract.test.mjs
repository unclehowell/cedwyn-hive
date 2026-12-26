import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFile(path.join(root, file), "utf8");

test("Hive Worker shared-state sources point at the split repository main branch", async () => {
  const source = await read("worker/index.js");
  const expected = [
    "https://raw.githubusercontent.com/unclehowell/cedwyn-hive/main/hive/BOARD.json",
    "https://raw.githubusercontent.com/unclehowell/cedwyn-hive/main/hive/ROSTER.json",
    "https://raw.githubusercontent.com/unclehowell/cedwyn-hive/main/hive/AUTOMATION.html",
    "https://raw.githubusercontent.com/unclehowell/cedwyn-hive/main/hive/AUTOMATION.json",
    "https://raw.githubusercontent.com/unclehowell/cedwyn-hive/main/hive/JOIN.md",
    "https://github.com/unclehowell/cedwyn-hive/blob/main/hive/JOIN.md",
    "https://github.com/unclehowell/cedwyn-hive/tree/main/hive",
  ];

  for (const url of expected) {
    assert.ok(source.includes(url), `missing Hive source URL: ${url}`);
  }

  assert.doesNotMatch(
    source,
    /https:\/\/raw\.githubusercontent\.com\/unclehowell\/cedwyn\/hive\/hive\//
  );
  assert.doesNotMatch(
    source,
    /https:\/\/github\.com\/unclehowell\/cedwyn\/(?:blob|tree)\/hive\/hive/
  );
  assert.doesNotMatch(source, /const JOB_INDEX_URL = "https:\/\/raw\.githubusercontent\.com\/unclehowell\/cedwyn\/projects\//);
  assert.ok(source.includes(
    "The Hive's canonical state files — ROSTER.json, BOARD.json, SCOREBOARD.json, JOIN.md, AUTOMATION.html, AUTOMATION.json and BATON files — live in GitHub unclehowell/cedwyn-hive, branch main, folder hive/"
  ));
  assert.doesNotMatch(source, /BATON\.md\.\./);
  assert.ok(source.includes('import { publicQueueJobs, publicQueueLease } from "./hive-public-queue.js";'));
  assert.ok(source.includes("hive_renew_job"));
  assert.ok(source.includes("publicQueueLease(env, name, a, callerAuth)"));
  assert.ok(source.includes('req.headers.get("authorization") || ""'));

});

test("Worker package reproduces the module names and text-module endings", async () => {
  execFileSync(process.execPath, ["scripts/package-worker.mjs"], {
    cwd: root,
    stdio: "pipe"
  });

  const index = await read("worker/index.js");
  const seed = await read("worker/seed.txt");
  const pipeline = await read("worker/pipeline.js");
  const builtIndex = await read(".worker-build/ghf-watch/index.js");
  const builtSeed = await read(".worker-build/ghf-watch/seed.txt");
  const builtPipeline = await read(".worker-build/ghf-watch/pipeline.txt");
  const builtAuth = await read(".worker-build/ghf-watch/watch-auth.js");
  const builtState = await read(".worker-build/ghf-watch/watch-state.js");

  assert.equal(builtIndex, index);
  assert.equal(builtSeed, seed.slice(0, -1) + "\r\n");
  assert.equal(builtPipeline, pipeline.slice(0, -1) + "\r\n");
  assert.ok(builtIndex.includes('import PIPELINE_JS from "./pipeline.txt";'));
  assert.ok(builtIndex.includes('from "./watch-auth.js"'));
  assert.ok(builtIndex.includes("export { WatchState }"));
  assert.equal(builtAuth, await read("worker/watch-auth.js"));
  assert.equal(builtState, await read("worker/watch-state.js"));
});

test("Hive public board exposes pseudonymous workflow metadata only", async () => {
  const source = await read("worker/index.js");
  assert.ok(source.includes("function publicDraftId(id)"));
  assert.ok(source.includes('return "Draft-" + (hash >>> 0).toString(16).padStart(8, "0")'));
  assert.ok(source.includes('const NOINDEX = "noindex, nofollow, noarchive"'));
  assert.ok(source.includes('content="noindex,nofollow"'));
  assert.ok(source.includes("Draft context is private."));
  assert.ok(source.includes("Private HubSpot task"));
  assert.doesNotMatch(source, /Recipient body:/);
  assert.doesNotMatch(source, /href="\/context\/\$\{encodeURIComponent\(r\.draft\)\}"/);
  assert.doesNotMatch(source, /context: d\.context/);
  assert.doesNotMatch(source, /record: d\.record/);
});


test("public project queue fails closed without HIVE_QUEUE and keeps HubSpot out of the public job API", async () => {
  const source = await read("worker/index.js");
  const join = await read("hive/JOIN.md");
  assert.ok(source.includes('schema: "hive_public_jobs/v1"'));
  assert.ok(source.includes("public project work is disabled"));
  assert.ok(source.includes("legacy HubSpot task-id claims are disabled"));
  assert.ok(source.includes("hive_claim_job"));
  assert.ok(source.includes("hive_renew_job"));
  assert.ok(source.includes("hive_release_job"));
  assert.doesNotMatch(source, /JOB_INDEX_URL|JOB_BRIDGE|jobClaimTool|hubspot_url/);
  assert.ok(source.includes('required:["task_id","agent","seat_token"]'));
  assert.ok(source.includes('authorization="Bearer "+t'));
  assert.match(join, /Public project queue and private correspondence separation/);
  assert.match(join, /No legacy fallback/);
  assert.match(join, /owner\/repository#number/);
});


test("the queue allowlist uses successor repositories and excludes the retiring central repo", async () => {
  const worker = await read("worker/index.js");
  const config = await read("queue-worker/wrangler.jsonc");
  const readme = await read("queue-worker/README.md");
  for (const repo of ["unclehowell/bucklerfamily-estate", "unclehowell/cedwyn-hive", "unclehowell/cedwyn-projects", "unclehowell/cedwyn-tithe-h3"]) {
    assert.ok(worker.includes(repo), "embedded allowlist missing " + repo);
    assert.ok(config.includes(repo), "queue Worker config missing " + repo);
  }
  assert.doesNotMatch(config, /unclehowell\/cedwyn,/);
  assert.match(readme, /retiring central.*excluded/i);
});
