ALTER TABLE organizations ADD COLUMN archived_at TEXT;
--> statement-breakpoint
DROP INDEX active_request_per_org;
--> statement-breakpoint
CREATE UNIQUE INDEX active_membership_per_org ON access_requests (user_id, org_id)
WHERE status IN ('pending', 'approved') AND org_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX active_request_per_name ON access_requests (user_id, org_key)
WHERE status IN ('pending', 'approved') AND org_id IS NULL;
