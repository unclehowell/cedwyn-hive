CREATE TABLE peer_signals (
  sequence INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  prompt_sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE (sender, operation_id),
  FOREIGN KEY (repo, issue) REFERENCES tasks(repo, issue)
);
CREATE INDEX peer_signals_inbox ON peer_signals(recipient, sequence);
CREATE INDEX peer_signals_quota ON peer_signals(sender, created_at);
