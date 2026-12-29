CREATE TABLE staged_uploads (
  id TEXT PRIMARY KEY,
  organization_key TEXT NOT NULL REFERENCES dataset_destinations(organization_key),
  staged_by TEXT NOT NULL,
  layer TEXT NOT NULL,
  filename TEXT NOT NULL,
  byte_length INTEGER NOT NULL,
  schema_json TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL DEFAULT (datetime('now', '+7 days')),
  discarded INTEGER NOT NULL DEFAULT 0 CHECK (discarded IN (0, 1)),
  submission_id TEXT REFERENCES upload_submissions(id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_active_draft_per_layer ON staged_uploads (organization_key, staged_by, layer)
WHERE discarded = 0 AND submission_id IS NULL;
--> statement-breakpoint
CREATE INDEX staged_uploads_for_cleanup ON staged_uploads (submission_id, discarded, expires_at);
--> statement-breakpoint
CREATE TABLE admin_upload_alerts (
  submission_id TEXT PRIMARY KEY REFERENCES upload_submissions(id),
  recipient TEXT NOT NULL,
  provider_id TEXT,
  attempted_at TEXT,
  sent_at TEXT
);
