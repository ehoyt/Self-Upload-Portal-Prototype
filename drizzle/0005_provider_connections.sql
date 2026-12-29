CREATE TABLE provider_oauth_states (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('dropbox', 'arcgis')),
  actor_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  expires_at TEXT NOT NULL DEFAULT (datetime('now', '+10 minutes'))
);
--> statement-breakpoint
CREATE TABLE provider_connections (
  provider TEXT PRIMARY KEY CHECK (provider IN ('dropbox', 'arcgis')),
  client_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  sealed_refresh_token TEXT NOT NULL,
  connected_by TEXT NOT NULL,
  connected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
