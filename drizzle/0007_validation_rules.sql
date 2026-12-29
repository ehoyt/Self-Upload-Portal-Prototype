CREATE TABLE validation_rules (
  layer TEXT NOT NULL,
  field TEXT NOT NULL,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  severity TEXT NOT NULL CHECK (severity IN ('error','warning')),
  config TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (layer, field, kind)
);
