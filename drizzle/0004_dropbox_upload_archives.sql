CREATE TABLE dropbox_upload_archives (
  submission_id TEXT PRIMARY KEY REFERENCES upload_submissions(id),
  folder_path TEXT,
  files_json TEXT,
  attempted_at TEXT,
  completed_at TEXT,
  last_error TEXT
);
--> statement-breakpoint
INSERT INTO dropbox_upload_archives (submission_id)
SELECT id FROM upload_submissions WHERE status IN ('pending_review', 'ready_to_publish');
