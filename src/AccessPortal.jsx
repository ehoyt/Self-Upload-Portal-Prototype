import React, { useCallback, useEffect, useState } from 'react';
import { IntegrationSettings } from './IntegrationSettings.jsx';
import { ValidationControls } from './ValidationControls.jsx';
import { OrganizationManagement } from './OrganizationManagement.jsx';
import { SubmissionReviews } from './SubmissionReviews.jsx';
import { TransferProgress } from './TransferProgress.jsx';
import './accessPortal.css';

const tabs = ['User Management', 'Upload Approvals', 'Validation Controls', 'Integrations'];

async function api(path, body, signal) {
  const multipart = body instanceof FormData;
  const response = await fetch('/api/' + path, body === undefined ? { signal } : {
    method: 'POST', signal,
    ...(multipart ? { body } : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  let data;
  try {
    data = await response.json();
  } catch {
    data = { error: 'The site could not complete the request.' };
  }
  if (!response.ok) {
    const error = new Error(data.error || 'The site could not complete the request.');
    error.status = response.status;
    error.fileErrors = data.fileErrors;
    error.fileValidation = data.fileValidation;
    error.validationErrors = data.errors;
    error.validationWarnings = data.warnings;
    error.validationReports = data.validationReports;
    throw error;
  }
  return data;
}

function Message({ message, error }) {
  return error ? <p className="portal-message portal-error" role="alert">{error}</p>
    : message ? <p className="portal-message" role="status">{message}</p> : null;
}

function Login({ account, refresh, enter }) {
  const [mode, setMode] = useState(account.role === 'client' ? 'client' : 'internal');
  const [orgId, setOrgId] = useState('');
  const [name, setName] = useState('');
  const [newOrg, setNewOrg] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({});
  const membership = account.requests.find((entry) => entry.org_id === orgId && entry.status !== 'rejected');

  function changeMode(next) {
    setMode(next);
    setNewOrg(false);
    setFeedback({});
  }

  async function submit(path, body) {
    setBusy(true);
    setFeedback({});
    try {
      const response = await api(path, body);
      if (path === 'enter') {
        enter({ ...response, access: body });
      } else {
        setFeedback({ message: response.message });
        setName('');
        setNewOrg(false);
        await refresh();
      }
    } catch (error) {
      setFeedback({ error: error.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="portal-login">
      <section className="portal-card">
        <h1>Sign In To Map Data Upload</h1>
        <p className="portal-muted">Signed in with ChatGPT as <strong>{account.email}</strong>.</p>
        <fieldset className="portal-choice" disabled={busy}>
          <legend>Account Type</legend>
          <label><input type="radio" name="account-type" checked={mode === 'internal'} onChange={() => changeMode('internal')} /> Adirondack Research <span>Internal</span></label>
          <label><input type="radio" name="account-type" checked={mode === 'client'} onChange={() => changeMode('client')} /> Client <span>External</span></label>
        </fieldset>
        {mode === 'internal' ? (
          <button type="button" disabled={busy} onClick={() => submit('enter', { type: 'internal' })}>Continue As Adirondack Research</button>
        ) : (
          <>
            {!newOrg && (
              <form className="portal-form" onSubmit={(event) => {
                event.preventDefault();
                if (membership?.status === 'approved') submit('enter', { type: 'client', orgId });
                else if (orgId && !membership) submit('requests', { orgId });
              }}>
                <label htmlFor="client-organization">Organization</label>
                <select id="client-organization" value={orgId} disabled={busy} required
                  onChange={(event) => { setOrgId(event.target.value); setFeedback({}); }}>
                  <option value="">{account.organizations.length ? 'Select an approved organization' : 'No approved organizations yet'}</option>
                  {account.organizations.map((org) => <option value={org.id} key={org.id}>{org.name}</option>)}
                </select>
                <ClientPasswordFields />
                <div className="portal-actions">
                  <button disabled={busy || !orgId || membership?.status === 'pending'}>
                    {orgId && !membership ? 'Request Access' : 'Continue As Client'}
                  </button>
                </div>
                {membership?.status === 'pending' && <p className="portal-muted">Your access request is awaiting approval.</p>}
              </form>
            )}
            <div className="portal-divider">
              <button type="button" className="portal-secondary" aria-expanded={newOrg} disabled={busy}
                onClick={() => { setNewOrg(!newOrg); setFeedback({}); }}>{newOrg ? 'Back To Organization Selection' : 'Request A New Organization'}</button>
              {newOrg && (
                <form className="portal-form" onSubmit={(event) => { event.preventDefault(); submit('requests', { name }); }}>
                  <label htmlFor="new-organization">Organization name</label>
                  <input id="new-organization" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={120} required disabled={busy} />
                  <p className="portal-muted">An Adirondack Research admin must approve the organization before it appears in the list.</p>
                  <button disabled={busy || name.trim().length < 2}>Submit For Approval</button>
                </form>
              )}
            </div>
          </>
        )}
        <Message {...feedback} />
      </section>
    </main>
  );
}

function ClientPasswordFields() {
  // Enable with the server-side password sign-in flow when that provider is wired.
  return (
    <fieldset className="portal-client-credentials" disabled aria-describedby="password-sign-in-status">
      <legend>Username And Password</legend>
      <label htmlFor="client-username">Username</label>
      <input id="client-username" name="username" autoComplete="username" required />
      <label htmlFor="client-password">Password</label>
      <input id="client-password" name="password" type="password" autoComplete="current-password" required />
      <p id="password-sign-in-status" className="portal-muted">Username and password sign-in is currently unavailable.</p>
    </fieldset>
  );
}

function Status({ status }) {
  const labels = { pending: 'Pending', approved: 'Approved', rejected: 'Declined', removed: 'Organization Removed' };
  return <span className={'portal-status portal-' + status}>{labels[status]}</span>;
}

function ClientNotificationEmail({ client, busy, act }) {
  const [notificationEmail, setNotificationEmail] = useState(client.notification_email);
  return (
    <form className="portal-form" onSubmit={(event) => {
      event.preventDefault();
      act('admin/client-notification-email', { userId: client.user_id, notificationEmail });
    }}>
      <label htmlFor={`client-notification-${client.id}`}>Notification Email For {client.email}</label>
      <input id={`client-notification-${client.id}`} type="email" maxLength={254} required value={notificationEmail}
        disabled={busy} onChange={(event) => setNotificationEmail(event.target.value)} />
      <button disabled={busy || notificationEmail.trim() === client.notification_email}>Save Notification Email</button>
    </form>
  );
}

function UserManagement({ data, busy, act }) {
  const [email, setEmail] = useState('');
  const pending = data.requests.filter((entry) => entry.status === 'pending');
  const reviewed = data.requests.filter((entry) => entry.status !== 'pending');
  const clients = new Map();
  for (const entry of data.requests) {
    if (entry.status === 'pending' || entry.status === 'approved') clients.set(entry.user_id, entry);
  }
  return (
    <div className="portal-admin-content">
      <section className="portal-card">
        <h2>Pending Requests <span className="portal-count">{pending.length}</span></h2>
        {pending.length === 0 ? <p className="portal-muted">No requests are awaiting approval.</p> : (
          <ul className="portal-admin-list">
            {pending.map((entry) => (
              <li key={entry.id}>
                <div><strong>{entry.org_name}</strong><span>{entry.email}</span><small>{entry.org_id ? 'Access to an approved organization' : 'New organization and client access'}</small></div>
                <div className="portal-actions">
                  <button type="button" disabled={busy} onClick={() => act('admin/decision', { id: entry.id, decision: 'approve' })}>{entry.org_id ? 'Approve Access' : 'Approve Organization And Access'}</button>
                  <button type="button" className="portal-secondary" disabled={busy} onClick={() => act('admin/decision', { id: entry.id, decision: 'reject' })}>Decline</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {reviewed.length > 0 && <details className="portal-divider"><summary>Reviewed Requests</summary>
          <ul className="portal-admin-list">{reviewed.map((entry) => <li key={entry.id}><div><strong>{entry.org_name}</strong><span>{entry.email}</span></div><Status status={entry.status} /></li>)}</ul>
        </details>}
      </section>
      <div className="portal-admin-side">
        <section className="portal-card">
          <h2>Client Notification Emails</h2>
          {clients.size === 0 ? <p className="portal-muted">No client accounts to manage yet.</p> : (
            <>
              <p className="portal-muted">New uploads use the client’s sign-in email unless an admin sets a different address here.</p>
              {[...clients.values()].map((client) => <ClientNotificationEmail
                key={`${client.user_id}:${client.notification_email}`} client={client} busy={busy} act={act} />)}
            </>
          )}
        </section>
        <OrganizationManagement organizations={data.organizations} busy={busy} act={act} />
        <section className="portal-card">
          <h2>Internal Staff</h2>
          {data.staff.length > 0 && <ul className="portal-request-list">{data.staff.map((person) => <li key={person.email}><span>{person.email}</span><small>{person.active ? 'Active' : 'Granted'}</small></li>)}</ul>}
          <form className="portal-form" onSubmit={async (event) => {
            event.preventDefault();
            if (await act('admin/staff', { email })) setEmail('');
          }}>
            <label htmlFor="staff-email">Staff email</label>
            <input id="staff-email" value={email} onChange={(event) => setEmail(event.target.value)} type="email" required maxLength={254} disabled={busy} />
            <button disabled={busy}>Grant Staff Access</button>
          </form>
        </section>
      </div>
    </div>
  );
}

function AdminDashboard() {
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).has('integration') ? 'Integrations' : tabs[0]);
  const [data, setData] = useState(null);
  const [feedback, setFeedback] = useState({});
  const [busy, setBusy] = useState(false);
  const [pendingUploads, setPendingUploads] = useState(0);
  const [transfer, setTransfer] = useState(null);

  async function load() {
    setData(await api('admin/dashboard'));
  }

  async function refreshPending() {
    try {
      setPendingUploads((await api('admin/submissions/count')).count);
    } catch {
      // Keep the last successful count.
    }
  }

  useEffect(() => {
    load().catch((error) => setFeedback({ error: error.message }));
    refreshPending();
    const timer = setInterval(refreshPending, 30000);
    return () => clearInterval(timer);
  }, []);

  async function act(path, body) {
    setBusy(true);
    setFeedback({});
    try {
      const response = await api(path, body);
      await load();
      setFeedback({ message: response.message });
      return true;
    } catch (error) {
      setFeedback({ error: error.message });
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (transfer) return <TransferProgress
    organization={transfer.submission.organization_display_name ?? transfer.submission.organization_name}
    dropboxArchived={transfer.dropboxArchived} onBack={() => setTransfer(null)} />;

  return (
    <main className="portal-admin">
      <div className="portal-heading">
        <h1>Admin Dashboard</h1>
        <p className="portal-muted">Adirondack Research</p>
      </div>
      <nav aria-label="Admin dashboard sections" className="portal-tabs">
        {tabs.map((label) => {
          const approvals = label === 'Upload Approvals';
          return <button type="button" key={label}
            className={'portal-secondary' + (approvals ? pendingUploads ? ' portal-approvals-pending' : ' portal-approvals-empty' : '')}
            aria-pressed={tab === label} disabled={busy}
            onClick={() => { setTab(label); setFeedback({}); if (approvals) refreshPending(); }}>
            {label}{approvals && ` (${pendingUploads})`}
          </button>;
        })}
      </nav>
      <Message {...feedback} />
      {tab === 'Integrations' ? <IntegrationSettings api={api} />
        : tab === 'Upload Approvals' ? <SubmissionReviews api={api} onRefresh={refreshPending} onApprove={setTransfer} />
        : tab === 'Validation Controls' ? <ValidationControls api={api} />
        : !data ? <p role="status">{feedback.error ? 'Dashboard could not load.' : 'Loading dashboard…'}</p>
        : <UserManagement data={data} busy={busy} act={act} />}
    </main>
  );
}

export function AccessPortal({ Upload }) {
  const [state, setState] = useState({});
  const [session, setSession] = useState(null);
  const [page, setPage] = useState('upload');
  const workflow = useCallback(() => api('upload-progress', session.access), [session]);
  const stageUpload = useCallback(({ file, layer, signal }) => {
    const form = new FormData();
    form.set('input', JSON.stringify({ ...session.access, layer }));
    form.set('file', file);
    return api('stage-upload', form, signal);
  }, [session]);
  const discardUpload = useCallback((id) => api('discard-upload', { ...session.access, id }), [session]);
  const submitUpload = useCallback((submission, layers) =>
    api('submissions', { ...session.access, ...submission, layers, confirmed: true }), [session]);

  async function refresh() {
    setState({ account: await api('account') });
  }

  useEffect(() => {
    refresh().catch((error) => setState({ error: error.message, anonymous: error.status === 401 }));
  }, []);

  function enter(next) {
    setSession(next);
    setPage(next.role === 'admin' ? 'admin' : 'upload');
  }

  return (
    <div className="portal">
      <header className="portal-bar">
        <div className="portal-bar-inner">
          <strong>OMLT <span>Map Data Upload</span></strong>
          <nav aria-label="Account navigation">
            {session && <span className="portal-current-org">{session.organization}</span>}
            {session?.role === 'admin' && <button type="button" className="portal-secondary" onClick={() => setPage(page === 'admin' ? 'upload' : 'admin')}>
              {page === 'admin' ? 'Upload Map Data' : 'Admin Dashboard'}
            </button>}
            {session ? <button type="button" className="portal-secondary" onClick={() => setSession(null)}>Sign Out / Switch Accounts</button>
              : state.account && <a href="/signout-with-chatgpt?return_to=%2F" target="_top">Sign Out</a>}
          </nav>
        </div>
      </header>
      {session ? page === 'admin' ? <AdminDashboard /> : <Upload workflow={workflow} submitUpload={submitUpload} stageUpload={stageUpload} discardUpload={discardUpload} /> : state.account ?
        <Login account={state.account} refresh={refresh} enter={enter} /> :
        <main className="portal-login"><section className="portal-card">
          <h1>Sign In To Map Data Upload</h1>
          {state.anonymous ? <a className="portal-primary-link" href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign In With ChatGPT</a>
            : state.error ? <Message error={state.error} /> : <p role="status">Checking your account…</p>}
        </section></main>}
    </div>
  );
}
