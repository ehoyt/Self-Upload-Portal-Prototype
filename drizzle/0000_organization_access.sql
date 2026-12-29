CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  approved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TABLE access_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  org_id TEXT REFERENCES organizations(id),
  org_name TEXT NOT NULL,
  org_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_at TEXT,
  decided_by TEXT
);
--> statement-breakpoint
CREATE UNIQUE INDEX active_request_per_org ON access_requests (user_id, org_key)
WHERE status IN ('pending', 'approved');
--> statement-breakpoint
CREATE INDEX request_status ON access_requests (status, submitted_at);
--> statement-breakpoint
CREATE TABLE internal_staff (
  email TEXT PRIMARY KEY,
  user_id TEXT UNIQUE,
  granted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
--> statement-breakpoint
CREATE TABLE settings (
  section TEXT NOT NULL,
  layer TEXT NOT NULL,
  content TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (section, layer)
);
