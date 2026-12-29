CREATE TABLE client_contacts (
  user_id TEXT PRIMARY KEY,
  notification_email TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE dataset_destinations (
  organization_key TEXT PRIMARY KEY,
  organization_name TEXT NOT NULL,
  portal_url TEXT NOT NULL DEFAULT 'https://adkres.maps.arcgis.com',
  arcgis_org_id TEXT NOT NULL DEFAULT 'TkSpD6kCAXkp8Jk5',
  folder_id TEXT,
  service_item_id TEXT,
  mapping_revision INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE upload_submissions (
  id TEXT PRIMARY KEY,
  organization_key TEXT NOT NULL REFERENCES dataset_destinations(organization_key),
  submitted_by TEXT NOT NULL,
  notification_email TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('initial', 'append', 'overwrite')),
  status TEXT NOT NULL CHECK (status IN ('pending_review', 'changes_requested', 'ready_to_publish', 'published')),
  review_reason TEXT,
  correction_note TEXT,
  layers TEXT NOT NULL,
  submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_by TEXT,
  approved_at TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX one_initial_submission ON upload_submissions (organization_key)
WHERE operation = 'initial' AND status <> 'changes_requested';
--> statement-breakpoint
CREATE INDEX submissions_by_org ON upload_submissions (organization_key, submitted_at);
--> statement-breakpoint
CREATE TABLE approved_layer_schemas (
  organization_key TEXT NOT NULL REFERENCES dataset_destinations(organization_key),
  layer TEXT NOT NULL,
  signature TEXT NOT NULL,
  mapping TEXT NOT NULL,
  PRIMARY KEY (organization_key, layer)
);
