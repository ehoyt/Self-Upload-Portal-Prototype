CREATE TABLE upload_preview_progress (
  organization_key TEXT PRIMARY KEY,
  stage TEXT NOT NULL CHECK (stage IN ('layers', 'updates'))
);
