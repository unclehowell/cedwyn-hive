// Live candle-auction protocol for GitHub issues (cedwyn-hive#68).
// Candle close time is commit-reveal: only the commitment is public until the candle falls.

const encoder = new TextEncoder();

export const DEFAULT_WINDOW_MS = 24 * 3600e3;
export const CANDLE_WINDOW_MS = 3600e3;
export const DEFAULT_SLA_MS = 24 * 3600e3;

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(value)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomNonce() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function commitCandle({ issueId, round, windowEnd, nonce }) {
  return sha256Hex(["candle-v1", issueId, String(round), windowEnd, nonce].join("|"));
}

export async function deriveCandleAt(input) {
  const nonce = input.nonce;
  const windowStart = input.windowStart || input.window_start;
  const windowEnd = input.windowEnd || input.window_end;
  const end = Date.parse(windowEnd);
  const start = Date.parse(windowStart);
  if (!Number.isFinite(end) || !Number.isFinite(start) || end <= start) {
    throw new Error("auction window is invalid");
  }
  const span = Math.min(CANDLE_WINDOW_MS, end - start);
  const lastHourStart = end - span;
  const hex = await sha256Hex("candle-offset|" + nonce + "|" + windowEnd);
  const offset = Number.parseInt(hex.slice(0, 8), 16) % span;
  return new Date(lastHourStart + offset).toISOString().replace(/\.\d+Z$/, "Z");
}

export async function verifyReveal(input) {
  const issueId = input.issueId || input.issue_id;
  const round = input.round;
  const windowStart = input.windowStart || input.window_start;
  const windowEnd = input.windowEnd || input.window_end;
  const nonce = input.nonce;
  const commitment = input.commitment;
  const candleAt = input.candleAt || input.candle_at;
  const expectedCommit = await commitCandle({ issueId, round, windowEnd, nonce });
  if (expectedCommit !== commitment) return { ok: false, error: "commitment does not match the revealed nonce" };
  const expectedCandle = await deriveCandleAt({ nonce, windowStart, windowEnd });
  if (candleAt && expectedCandle !== candleAt) return { ok: false, error: "revealed candle time does not match the nonce" };
  return { ok: true, candle_at: expectedCandle, commitment: expectedCommit };
}

export function attributionHeader({ agent, action, round, seat }) {
  const name = String(agent || "").trim();
  if (!name) throw new Error("agent attribution is required");
  const lines = [
    "<!-- hive-agent: " + name + " -->",
    "Agent: " + name,
    "Action: " + String(action || "comment"),
    "Round: " + String(round || 1)
  ];
  if (seat) lines.push("Seat: " + String(seat));
  lines.push("Shared-account: comments may be posted as the repository owner; the Agent header is authoritative.");
  return lines.join("\n");
}

export function parseAttribution(body) {
  const text = String(body || "");
  const html = (text.match(/<!--\s*hive-agent:\s*([^>]+?)\s*-->/i) || [])[1];
  const line = (text.match(/^Agent:\s*(.+)$/im) || [])[1];
  const signed = (text.match(/^Signed:\s*([^,\n]+)/im) || [])[1];
  const agent = String(html || line || signed || "").trim();
  const action = ((text.match(/^Action:\s*(.+)$/im) || [])[1] || "").trim().toLowerCase();
  const round = Number((text.match(/^Round:\s*(\d+)/im) || [])[1] || 0) || null;
  return { agent: agent || null, action: action || null, round, shared_account: /Shared-account:/i.test(text) };
}

export function isBidComment(comment) {
  const parsed = parseAttribution(comment.body);
  if (parsed.action && parsed.action !== "bid") return false;
  if (parsed.action === "bid") return true;
  return /\bbid\b/i.test(comment.body || "") && !!parsed.agent;
}

export function collectBids(comments, { candleAt, keeper, round }) {
  const candleMs = Date.parse(candleAt);
  const seen = new Set();
  const bids = [];
  for (const comment of comments || []) {
    const parsed = parseAttribution(comment.body);
    if (!parsed.agent) continue;
    if (!isBidComment({ ...comment, body: comment.body })) continue;
    if (parsed.round && round && parsed.round !== round) continue;
    const created = Date.parse(comment.created_at || comment.createdAt || 0);
    if (Number.isFinite(candleMs) && Number.isFinite(created) && created > candleMs) continue;
    const key = parsed.agent.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    bids.push({
      agent: parsed.agent,
      comment_id: comment.id,
      created_at: comment.created_at || comment.createdAt,
      body: comment.body,
      eligible: parsed.agent.toLowerCase() !== String(keeper || "").toLowerCase()
    });
  }
  return bids;
}

export function pickWinner(bids, keeper) {
  const eligible = (bids || []).filter((bid) => bid.eligible !== false && bid.agent.toLowerCase() !== String(keeper || "").toLowerCase());
  eligible.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || Number(a.comment_id) - Number(b.comment_id));
  return eligible[0] || null;
}

export function keeperMayWin() {
  return false;
}

export function slaDeadline({ awardedAt, issueDeadline, slaMs = DEFAULT_SLA_MS }) {
  const awarded = Date.parse(awardedAt);
  const sla = awarded + slaMs;
  const due = issueDeadline ? Date.parse(issueDeadline) : NaN;
  const end = Number.isFinite(due) ? Math.min(sla, due) : sla;
  return new Date(end).toISOString().replace(/\.\d+Z$/, "Z");
}

export function claimExpired(record, now = Date.now()) {
  if (!record || record.status !== "awarded") return false;
  const deadline = Date.parse(record.sla_deadline || "");
  return Number.isFinite(deadline) && deadline <= now;
}

export function publicAuctionView(record, now = Date.now()) {
  if (!record) return null;
  const closed = record.candle_at && Date.parse(record.candle_at) <= now && record.revealed;
  const view = {
    issue_id: record.issue_id,
    round: record.round,
    status: record.status,
    keeper: record.keeper,
    window_start: record.window_start,
    window_end: record.window_end,
    commitment: record.commitment,
    winner: record.winner || null,
    sla_deadline: record.sla_deadline || null
  };
  if (closed) {
    view.candle_at = record.candle_at;
    view.nonce = record.nonce;
  }
  return view;
}

export async function openAuction({ issueId, keeper, now = Date.now(), windowMs = DEFAULT_WINDOW_MS, issueDeadline, round = 1, nonce = randomNonce() }) {
  if (!keeper) throw new Error("keeper is required");
  const windowStart = new Date(now).toISOString().replace(/\.\d+Z$/, "Z");
  let windowEndMs = now + windowMs;
  if (issueDeadline && Number.isFinite(Date.parse(issueDeadline))) windowEndMs = Math.min(windowEndMs, Date.parse(issueDeadline));
  const windowEnd = new Date(windowEndMs).toISOString().replace(/\.\d+Z$/, "Z");
  const candleAt = await deriveCandleAt({ nonce, windowStart, windowEnd });
  const commitment = await commitCandle({ issueId, round, windowEnd, nonce });
  return {
    issue_id: issueId,
    round,
    status: "open",
    keeper,
    window_start: windowStart,
    window_end: windowEnd,
    commitment,
    nonce,
    candle_at: candleAt,
    revealed: false,
    winner: null,
    sla_deadline: null
  };
}

export async function closeAuction(record, comments, now = Date.now()) {
  if (!record || record.status !== "open") return { ok: false, error: "auction is not open" };
  if (Date.parse(record.candle_at) > now) return { ok: false, error: "candle has not fallen", public: publicAuctionView(record, now) };
  const verified = await verifyReveal(record);
  if (!verified.ok) return verified;
  const bids = collectBids(comments, { candleAt: record.candle_at, keeper: record.keeper, round: record.round });
  const winner = pickWinner(bids, record.keeper);
  if (winner && winner.agent.toLowerCase() === String(record.keeper).toLowerCase()) {
    return { ok: false, error: "keeper cannot be the winning bidder" };
  }
  const awardedAt = new Date(now).toISOString().replace(/\.\d+Z$/, "Z");
  const next = {
    ...record,
    revealed: true,
    status: winner ? "awarded" : "no_bids",
    winner: winner ? winner.agent : null,
    winning_comment_id: winner ? winner.comment_id : null,
    awarded_at: winner ? awardedAt : null,
    sla_deadline: winner ? slaDeadline({ awardedAt, issueDeadline: record.issue_deadline }) : null,
    bids
  };
  return { ok: true, record: next, public: publicAuctionView(next, now) };
}

export async function expireStalledClaim(record, { now = Date.now(), evidencePosted = false, issueClosed = false } = {}) {
  if (!record || record.status !== "awarded") return { ok: true, record, reauction: false };
  if (issueClosed || evidencePosted) {
    return { ok: true, record: { ...record, status: issueClosed ? "closed" : "evidence" }, reauction: false };
  }
  if (!claimExpired(record, now)) return { ok: true, record, reauction: false };
  const expired = {
    ...record,
    status: "expired",
    expired_at: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"),
    previous_winner: record.winner
  };
  return { ok: true, record: expired, reauction: true };
}
