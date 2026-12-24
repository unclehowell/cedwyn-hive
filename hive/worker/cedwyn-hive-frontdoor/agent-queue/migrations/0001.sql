CREATE TABLE tasks (
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL CHECK (issue > 0),
  issue_url TEXT NOT NULL,
  intent TEXT NOT NULL CHECK (intent IN ('source_verification','release_verification','research','queue_maintenance')),
  stage TEXT NOT NULL DEFAULT 'queued' CHECK (stage IN ('queued','claimed','research_submitted')),
  target_agent TEXT,
  assigned_agent TEXT,
  claimed_at TEXT,
  lease_until TEXT,
  pr_url TEXT,
  preview_url TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (repo, issue)
) WITHOUT ROWID;
CREATE INDEX tasks_queue ON tasks(repo, stage, target_agent, updated_at);
CREATE TABLE research (
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  agent TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  claim_generation TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (repo, issue, agent, operation_id),
  FOREIGN KEY (repo, issue) REFERENCES tasks(repo, issue)
) WITHOUT ROWID;
CREATE TABLE audit (
  id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  issue INTEGER NOT NULL,
  agent TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('queued','claimed','research_submitted','lease_renewed','lease_released')),
  recorded_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX audit_task ON audit(repo, issue, recorded_at);
