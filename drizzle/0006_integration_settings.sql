CREATE TABLE integration_settings (
  provider TEXT PRIMARY KEY CHECK (provider IN ('dropbox', 'arcgis')),
  target_url TEXT NOT NULL,
  organization_id TEXT,
  sealed_credentials TEXT,
  revision TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
