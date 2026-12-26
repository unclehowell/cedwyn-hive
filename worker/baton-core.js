// Atomic flywheel baton transitions. Expired holders are cleared before any
// read or claim so a stale lease cannot block the next agent.

export const BATON_TTL_MS = 2 * 3600e3;

export function batonExpired(baton, now = Date.now()) {
  if (!baton || !baton.holder) return false;
  const expires = Date.parse(baton.expires || "");
  return !Number.isFinite(expires) || expires <= now;
}

export function releaseExpiredBaton(baton, now = Date.now()) {
  if (!baton) return baton;
  if (!batonExpired(baton, now)) return { ...baton, live: !!baton.holder };
  return {
    ...baton,
    holder: null,
    holder_side: null,
    expires: null,
    live: false,
    expired_holder: baton.holder,
    expired_at: baton.expires || null,
    released_by: "expiry",
    updated: new Date(now).toISOString().replace(/\.\d+Z$/, "Z")
  };
}

export function sweepExpiredBatons(batons, now = Date.now()) {
  const out = {};
  const released = [];
  for (const [key, value] of Object.entries(batons || {})) {
    const next = releaseExpiredBaton(value, now);
    out[key] = next;
    if (value && value.holder && next && !next.holder) released.push({ branch: key, previous_holder: value.holder, expired_at: value.expires || null });
  }
  return { batons: out, released };
}

export function viewBaton(baton, key, now = Date.now()) {
  if (!baton) return { branch: key, turn: "open", note: "no commit seen on this branch since the monitor started; claim it to begin", holder: null, live: false };
  const cleaned = releaseExpiredBaton(baton, now);
  return { ...cleaned, live: !!(cleaned.holder && !batonExpired(cleaned, now)) };
}

export function claimBatonState(baton, { key, agent, side, now = Date.now(), ttlMs = BATON_TTL_MS }) {
  const current = releaseExpiredBaton(baton || { branch: key }, now);
  if (current.holder && current.holder !== agent) {
    return { ok: false, error: "held by " + current.holder + " until " + current.expires, baton: viewBaton(current, key, now) };
  }
  const next = {
    ...current,
    branch: key,
    holder: agent,
    holder_side: side,
    claimed_at: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"),
    expires: new Date(now + ttlMs).toISOString(),
    updated: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"),
    live: true
  };
  delete next.expired_holder;
  delete next.expired_at;
  return { ok: true, baton: next };
}

export function releaseBatonState(baton, { key, agent, side, note, next, otherSide, now = Date.now() }) {
  const current = releaseExpiredBaton(baton || { branch: key }, now);
  if (current.holder && current.holder !== agent) {
    return { ok: false, error: "held by " + current.holder + "; only the holder can release it", baton: viewBaton(current, key, now) };
  }
  const released = {
    ...current,
    branch: key,
    holder: null,
    holder_side: null,
    expires: null,
    turn: otherSide,
    note: String(note || "").slice(0, 800),
    next: next ? String(next).slice(0, 800) : null,
    released_by: agent,
    updated: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"),
    live: false
  };
  return { ok: true, baton: released };
}

export function applyCommitToBaton(baton, { key, commit, sideOf, other, now = Date.now() }) {
  const current = releaseExpiredBaton(baton || { branch: key }, now);
  const side = sideOf(commit.agent);
  const held = current.holder && !batonExpired(current, now);
  const next = {
    ...current,
    branch: key,
    last_commit: String(commit.sha || "").slice(0, 7),
    last_agent: commit.agent,
    last_side: side,
    last_message: String(commit.message || "").split("\n")[0].slice(0, 200),
    updated: new Date(now).toISOString().replace(/\.\d+Z$/, "Z")
  };
  if (held && current.holder_side === side) {
    next.expires = new Date(now + BATON_TTL_MS).toISOString();
    next.live = true;
  } else {
    next.turn = other(side);
    next.holder = null;
    next.holder_side = null;
    next.expires = null;
    next.live = false;
    next.passed_by = "commit " + next.last_commit + " by " + commit.agent;
  }
  return next;
}
