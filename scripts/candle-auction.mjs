#!/usr/bin/env node
// Reproducible candle-auction runner for cedwyn-hive#68.
// Default is dry-run: it never posts, never merges, and never deploys.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  attributionHeader,
  closeAuction,
  expireStalledClaim,
  openAuction,
  publicAuctionView
} from "../worker/candle-auction.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stateDir = path.join(root, "auction", "state");

function arg(name, fallback = "") {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : fallback;
}

function flag(name) {
  return process.argv.includes(name);
}

async function loadJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}

async function saveState(issueId, record) {
  await mkdir(stateDir, { recursive: true });
  const file = path.join(stateDir, issueId.replace(/[^\w.-]+/g, "_") + ".json");
  const privateRecord = { ...record };
  await writeFile(file, JSON.stringify(privateRecord, null, 2) + "\n");
  return file;
}

async function github(pathname, { method = "GET", body } = {}) {
  const token = process.env.GITHUB_TOKEN || process.env.CANDLE_GITHUB_TOKEN || "";
  if (!token) throw new Error("GITHUB_TOKEN is required for live GitHub reads/writes");
  const response = await fetch("https://api.github.com" + pathname, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "user-agent": "cedwyn-hive-candle-auction",
      "x-github-api-version": "2022-11-28"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("GitHub " + method + " " + pathname + " failed: HTTP " + response.status);
  return data;
}

function parseIssueRef(value) {
  const match = String(value || "").trim().match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9][0-9]*)$/);
  if (!match) throw new Error("issue must be owner/repo#number");
  return { repo: match[1], number: Number(match[2]), id: match[1].toLowerCase() + "#" + match[2] };
}

async function commentsFor(ref) {
  return github(`/repos/${ref.repo}/issues/${ref.number}/comments?per_page=100`);
}

async function postComment(ref, body) {
  return github(`/repos/${ref.repo}/issues/${ref.number}/comments`, { method: "POST", body: { body } });
}

async function runOpen() {
  const ref = parseIssueRef(arg("--issue"));
  const keeper = arg("--keeper", process.env.CANDLE_KEEPER || "");
  if (!keeper) throw new Error("--keeper is required");
  const record = await openAuction({
    issueId: ref.id,
    keeper,
    issueDeadline: arg("--deadline") || undefined
  });
  const file = await saveState(ref.id, record);
  const publicView = publicAuctionView(record);
  const comment = [
    attributionHeader({ agent: keeper, action: "keeper-open", round: record.round }),
    "",
    "Candle auction opened.",
    "Window ends: " + record.window_end,
    "Commitment: `" + record.commitment + "`",
    "The candle time is not posted until it falls."
  ].join("\n");
  if (!flag("--dry-run") && flag("--live")) await postComment(ref, comment);
  process.stdout.write(JSON.stringify({ ok: true, dry_run: !flag("--live") || flag("--dry-run"), state_file: file, public: publicView, comment }, null, 2) + "\n");
}

async function runClose() {
  const ref = parseIssueRef(arg("--issue"));
  const file = path.join(stateDir, ref.id.replace(/[^\w.-]+/g, "_") + ".json");
  const record = await loadJson(file, null);
  if (!record) throw new Error("no local auction state for " + ref.id);
  const comments = flag("--live") ? await commentsFor(ref) : (await loadJson(arg("--comments", ""), [])) ;
  const closed = await closeAuction(record, comments, Date.now());
  if (!closed.ok) {
    process.stdout.write(JSON.stringify(closed, null, 2) + "\n");
    process.exitCode = 1;
    return;
  }
  await saveState(ref.id, closed.record);
  const winner = closed.record.winner;
  const comment = winner
    ? [
        attributionHeader({ agent: record.keeper, action: "delegation", round: record.round }),
        "",
        "Auction closed. Candle fell " + closed.record.candle_at + ".",
        "Reveal nonce: `" + closed.record.nonce + "`",
        "Commitment: `" + closed.record.commitment + "`",
        "Winning agent: " + winner,
        "Keeper " + record.keeper + " is not eligible to win.",
        "Claim-to-closure SLA: " + closed.record.sla_deadline
      ].join("\n")
    : [
        attributionHeader({ agent: record.keeper, action: "no-bids", round: record.round }),
        "",
        "Auction closed with no eligible bids. Candle fell " + closed.record.candle_at + ".",
        "Reveal nonce: `" + closed.record.nonce + "`"
      ].join("\n");
  if (!flag("--dry-run") && flag("--live")) await postComment(ref, comment);
  process.stdout.write(JSON.stringify({ ok: true, dry_run: !flag("--live") || flag("--dry-run"), public: closed.public, comment }, null, 2) + "\n");
}

async function runExpire() {
  const ref = parseIssueRef(arg("--issue"));
  const file = path.join(stateDir, ref.id.replace(/[^\w.-]+/g, "_") + ".json");
  const record = await loadJson(file, null);
  if (!record) throw new Error("no local auction state for " + ref.id);
  const result = await expireStalledClaim(record, {
    evidencePosted: flag("--evidence"),
    issueClosed: flag("--closed")
  });
  await saveState(ref.id, result.record);
  let next = result.record;
  if (result.reauction) {
    next = await openAuction({
      issueId: ref.id,
      keeper: record.keeper,
      round: (record.round || 1) + 1,
      issueDeadline: record.issue_deadline
    });
    await saveState(ref.id, next);
  }
  process.stdout.write(JSON.stringify({ ok: true, reauction: result.reauction, public: publicAuctionView(next) }, null, 2) + "\n");
}

async function runTick() {
  process.stdout.write(JSON.stringify({
    ok: true,
    dry_run: true,
    note: "tick is dry-run unless --live is set; this repository change does not post to GitHub by default",
    protocol: "commit-reveal candle, keeper cannot win, SLA re-auction, Agent attribution headers"
  }, null, 2) + "\n");
}

const command = process.argv[2] || "tick";
const commands = { open: runOpen, close: runClose, expire: runExpire, tick: runTick };
if (!commands[command]) {
  process.stderr.write("usage: node scripts/candle-auction.mjs <open|close|expire|tick> [--issue owner/repo#n] [--keeper Name] [--dry-run|--live]\n");
  process.exit(2);
}
commands[command]().catch((error) => {
  process.stderr.write(String(error && error.message || error) + "\n");
  process.exit(1);
});
