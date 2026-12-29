import { RequestError, json } from './http.js';

export function normalizeOrganizationName(value) {
  const name = typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 120) throw new RequestError(400, 'Enter an organization name between 2 and 120 characters.');
  const key = name.toLowerCase();
  if (key === 'adirondack research') throw new RequestError(400, 'Adirondack Research is reserved for internal access.');
  return { name, key };
}

export async function manageOrganization(db, body) {
  const { id, action } = body;
  if (typeof id !== 'string' || !['edit', 'remove', 'restore'].includes(action)) {
    throw new RequestError(400, 'Choose an organization and an action.');
  }
  const current = await db.prepare('SELECT name, name_key, archived_at FROM organizations WHERE id = ?').bind(id).first();
  if (!current) throw new RequestError(404, 'This organization is unavailable.');
  if (action === 'edit') {
    if (current.archived_at) throw new RequestError(409, 'Restore this organization before editing.');
    const { name, key } = normalizeOrganizationName(body.name);
    const [result] = await db.batch([
      db.prepare(`UPDATE organizations SET name = ?, name_key = ? WHERE id = ? AND archived_at IS NULL AND name = ?
        AND NOT EXISTS (SELECT 1 FROM organizations WHERE name_key = ? AND id <> ?)`)
        .bind(name, key, id, current.name, key, id),
      // Attach outstanding requests to the stable organization ID before the previous name can be reused.
      db.prepare(`UPDATE access_requests SET org_id = ?
        WHERE org_id IS NULL AND org_key = ? AND status = 'pending' AND EXISTS (
          SELECT 1 FROM organizations WHERE id = ? AND name = ? AND archived_at IS NULL
        ) AND NOT EXISTS (
          SELECT 1 FROM access_requests AS existing WHERE existing.user_id = access_requests.user_id
          AND existing.org_id = ? AND existing.status IN ('pending', 'approved')
        )`).bind(id, current.name_key, id, name, id),
    ]);
    if (!result.meta.changes) throw new RequestError(409, 'That name is already in use or the organization changed. Refresh and try again.');
    return json({ message: 'Organization name updated.' });
  }

  const remove = action === 'remove';
  const result = await db.prepare(remove
    ? 'UPDATE organizations SET archived_at = CURRENT_TIMESTAMP WHERE id = ? AND archived_at IS NULL'
    : 'UPDATE organizations SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL').bind(id).run();
  if (!result.meta.changes) throw new RequestError(409, 'The organization has already changed. Refresh and try again.');
  return json({ message: remove ? 'Organization removed from client access.' : 'Organization restored.' });
}
