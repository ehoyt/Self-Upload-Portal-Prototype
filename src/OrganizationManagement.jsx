import React, { useState } from 'react';

function OrganizationRow({ org, busy, act }) {
  const [mode, setMode] = useState('');
  const [name, setName] = useState(org.name);
  const nameInput = 'edit-organization-' + org.id;

  async function apply(action, values = {}) {
    if (await act('admin/organizations', { id: org.id, action, ...values })) setMode('');
  }

  return (
    <li>
      <div className="portal-organization-row">
        <strong>{org.name}</strong>
        {org.archived_at ? (
          <button type="button" className="portal-secondary" disabled={busy} onClick={() => apply('restore')}>Restore</button>
        ) : (
          <div className="portal-actions">
            <button type="button" className="portal-secondary" disabled={busy}
              onClick={() => { setName(org.name); setMode('edit'); }}>Edit</button>
            <button type="button" className="portal-secondary" disabled={busy} onClick={() => setMode('remove')}>Remove</button>
          </div>
        )}
      </div>
      {mode === 'edit' && !org.archived_at && (
        <form className="portal-form" onSubmit={(event) => { event.preventDefault(); apply('edit', { name }); }}>
          <label htmlFor={nameInput}>Organization Name</label>
          <input id={nameInput} value={name} onChange={(event) => setName(event.target.value)}
            required minLength={2} maxLength={120} disabled={busy} />
          <div className="portal-actions">
            <button disabled={busy || name.trim() === org.name}>Save Name</button>
            <button type="button" className="portal-secondary" disabled={busy} onClick={() => setMode('')}>Cancel</button>
          </div>
        </form>
      )}
      {mode === 'remove' && !org.archived_at && (
        <div className="portal-organization-confirm">
          <p>Remove {org.name} from client access? You can restore access later. Uploads and mappings will be kept.</p>
          <div className="portal-actions">
            <button type="button" disabled={busy} onClick={() => apply('remove')}>Confirm Removal</button>
            <button type="button" className="portal-secondary" disabled={busy} onClick={() => setMode('')}>Cancel</button>
          </div>
        </div>
      )}
    </li>
  );
}

export function OrganizationManagement({ organizations, busy, act }) {
  const active = organizations.filter((org) => !org.archived_at);
  const removed = organizations.filter((org) => org.archived_at);
  const rows = (entries) => <ul className="portal-request-list portal-organization-list">
    {entries.map((org) => <OrganizationRow key={org.id} org={org} busy={busy} act={act} />)}
  </ul>;
  return (
    <section className="portal-card">
      <h2>Approved Organizations</h2>
      {active.length ? rows(active) : <p className="portal-muted">Approved organizations will appear here and in the client dropdown.</p>}
      {removed.length > 0 && <details className="portal-divider"><summary>Removed Organizations</summary>{rows(removed)}</details>}
    </section>
  );
}
