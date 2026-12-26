#!/usr/bin/env python3
"""Package or deploy the Hive Chat Worker.

Repository sources:
  hive/chat/worker.js          -> uploaded as index.js (main module)
  hive/chat/session-review.js  -> uploaded as session-review.js (imported by the main module)

Safe defaults:
  python3 hive/chat/deploy.py --package     print the module list and exit (no network, no deploy)
  python3 hive/chat/deploy.py --dry-run     same packaging check

A live deploy is intentionally not the default. This repository change does not
authorise a Cloudflare or production deploy. Pass --deploy only in a separate
owner-approved cutover, and only after packaging succeeds.

Historical Tab-local deploy path (setup/routes/deploy) still exists behind --deploy.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
WORKER_JS = os.path.join(HERE, "worker.js")
SESSION_REVIEW_JS = os.path.join(HERE, "session-review.js")
NAME = "cedwyn-hive-chat"
ROUTES = [
    "cedwyn.bucklerfamily.estate/hive/chat*",
    "cedwyn.bucklerfamily.estate/hive/api/chat*",
    "cedwyn.bucklerfamily.estate/hive/api/session-log*",
    "cedwyn.bucklerfamily.estate/hive/api/draft-review*",
]


def package_modules():
    """Return the Cloudflare module list for a future Worker upload. Does not deploy."""
    missing = [p for p in (WORKER_JS, SESSION_REVIEW_JS) if not os.path.isfile(p)]
    if missing:
        raise FileNotFoundError("missing Worker source: " + ", ".join(missing))
    worker = open(WORKER_JS, "rb").read()
    review = open(SESSION_REVIEW_JS, "rb").read()
    if b"from './session-review.js'" not in worker and b'from "./session-review.js"' not in worker:
        raise RuntimeError("worker.js must import ./session-review.js")
    return [
        {
            "name": "index.js",
            "source": "hive/chat/worker.js",
            "content_type": "application/javascript+module",
            "bytes": len(worker),
            "content_base64": base64.b64encode(worker).decode(),
        },
        {
            "name": "session-review.js",
            "source": "hive/chat/session-review.js",
            "content_type": "application/javascript+module",
            "bytes": len(review),
            "content_base64": base64.b64encode(review).decode(),
        },
    ]


def package_summary(modules=None):
    modules = modules or package_modules()
    return {
        "ok": True,
        "main_module": "index.js",
        "modules": [{"name": m["name"], "source": m["source"], "bytes": m["bytes"]} for m in modules],
        "imports": ["./session-review.js"],
        "deployed": False,
    }


def _load_legacy_deploy():
    sys.path.insert(0, "/home/user/tab/work/agent-ready")
    import deploy as AR  # type: ignore
    return AR


def _legacy_state():
    sp = os.path.join(HERE, "state.json")
    st = json.load(open(sp)) if os.path.exists(sp) else {}
    return sp, st


def deploy_live(msg):
    """Upload a new Worker version. Not used by tests or by this review fix."""
    AR = _load_legacy_deploy()
    acct, zone, cf = AR.ACCT, AR.ZONE, AR.CF
    sp, st = _legacy_state()

    def save():
        json.dump(st, open(sp, "w"), indent=1)

    def call(method, path, body=None):
        req = {"toolkit": "cloudflare", "method": method, "url": cf + path}
        if body is not None:
            req["body"] = body
        r = AR.ca(req)
        res = r.get("result") or {}
        b = res.get("body")
        if b is None and res.get("body_head"):
            try:
                b = json.loads(res["body_head"])
            except Exception:
                b = {"raw": res["body_head"][:800]}
        if isinstance(b, str):
            try:
                b = json.loads(b)
            except Exception:
                b = {"raw": b[:800]}
        return int(res.get("status") or 0), (b or {"raw": json.dumps(r)[:800]})

    def log(what, rollback):
        p = "/home/user/tab/work/cf-rebalance/changes.json"
        ch = json.load(open(p))
        ch.append({
            "at_utc": dt.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
            "by": "cedwyn-hive-chat (hive/chat/deploy.py)",
            "what": what,
            "rollback": rollback,
        })
        json.dump(ch, open(p, "w"), ensure_ascii=False, indent=1)

    modules = package_modules()
    upload_modules = [
        {"name": m["name"], "content_type": m["content_type"], "content_base64": m["content_base64"]}
        for m in modules
    ]
    binds = [{"type": "durable_object_namespace", "name": "CHAT", "class_name": "HiveChat"}] if st.get("do_migrated") else []
    for v in ("AUTH0_DOMAIN", "AUTH0_AUDIENCE", "HUBSPOT_ANNOTATE", "HIVE_REVIEW_TURN_ORDER"):
        if v in st.get("plain_vars", {}):
            binds.append({"type": "plain_text", "name": v, "text": st["plain_vars"][v]})
    body = {
        "compatibility_date": "2025-01-01",
        "main_module": "index.js",
        "modules": upload_modules,
        "bindings": binds,
        **({"migrations": {"new_tag": "v1", "new_sqlite_classes": ["HiveChat"]}} if not st.get("do_migrated") else {}),
        "annotations": {"workers/message": msg[:80]},
    }
    s, up = call("POST", f"/accounts/{acct}/workers/workers/{st['worker_id']}/versions", body)
    if s not in (200, 201):
        print("version failed", s, json.dumps(up)[:1500])
        sys.exit(1)
    vid = up["result"]["id"]
    s, dep = call("POST", f"/accounts/{acct}/workers/scripts/{NAME}/deployments", {
        "strategy": "percentage",
        "versions": [{"version_id": vid, "percentage": 100}],
        "annotations": {"workers/message": msg[:80]},
    })
    if s not in (200, 201):
        print("deploy failed", s, json.dumps(dep)[:1500])
        sys.exit(1)
    prev = st.get("version")
    st["previous"] = prev
    st["version"] = vid
    st["do_migrated"] = "v1"
    save()
    log(f"{NAME}: version {vid} deployed 100%: {msg}", f"POST /accounts/{acct}/workers/scripts/{NAME}/deployments with version {prev}" if prev else f"DELETE /accounts/{acct}/workers/scripts/{NAME}")
    print(json.dumps({"version": vid, "previous": prev, "modules": [m["name"] for m in modules]}))
    return zone  # kept for optional route helper symmetry


def main(argv=None):
    parser = argparse.ArgumentParser(description="Package Hive Chat Worker modules. Live deploy is opt-in and not used by CI.")
    parser.add_argument("message", nargs="?", default="cedwyn-hive-chat update")
    parser.add_argument("--package", action="store_true", help="Print the module package and exit without deploying")
    parser.add_argument("--dry-run", action="store_true", help="Alias for --package")
    parser.add_argument("--deploy", action="store_true", help="Live Cloudflare deploy; requires a separate owner-approved cutover")
    parser.add_argument("--setup", action="store_true")
    parser.add_argument("--routes", action="store_true")
    args = parser.parse_args(argv)

    summary = package_summary()
    if args.package or args.dry_run or not args.deploy:
        print(json.dumps(summary, indent=2))
        if args.deploy:
            pass
        else:
            return 0

    if args.setup or args.routes:
        print("setup/routes are not run from this packaging-safe entry unless --deploy is also set", file=sys.stderr)
    if not args.deploy:
        return 0
    deploy_live(args.message if not str(args.message).startswith("--") else "cedwyn-hive-chat update")
    return 0


if __name__ == "__main__":
    sys.exit(main())
