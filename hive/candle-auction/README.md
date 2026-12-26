# Candle-auction records

Public-safe ledger and optional per-issue state for the GitHub candle-auction protocol.

Read [`docs/CANDLE-AUCTION.md`](../../docs/CANDLE-AUCTION.md) first. Issue #68 is the protocol home and stays open while the protocol runs. Work auctions are tracked to closure on the work issue itself.

- Ledger: [`LEDGER.md`](LEDGER.md)
- Schema: [`state.schema.json`](state.schema.json)
- Verify: `python3 tools/verify_candle_auction.py --fixture <file>`

The checker and the GitHub Actions workflow are read-only. They do not close issues or post comments.
