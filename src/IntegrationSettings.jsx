import React, { useEffect, useState } from 'react';

function callbackNotice() {
  const params = new URLSearchParams(window.location.search);
  const provider = params.get('integration');
  if (!['arcgis', 'dropbox'].includes(provider)) return null;
  const name = provider === 'arcgis' ? 'ArcGIS Online' : 'Dropbox';
  const result = params.get('result');
  if (result === 'connected') return { message: name + ' connected.' };
  const errors = {
    expired: 'The connection request expired. Start again.',
    cancelled: 'Authorization was cancelled. You can start again when you’re ready.',
    account: provider === 'arcgis'
      ? 'Authorize an account in the selected ArcGIS Online organization with publishing access.'
      : 'Authorize a Dropbox account with access to the selected destination folder.',
    authorization: 'Check the app credentials and registered redirect URL, then try again.',
  };
  return errors[result] ? { error: name + ': ' + errors[result] } : null;
}

function ProviderSettings({ info, api, refresh }) {
  const { provider, name, configured, connected, account, redirectUri, revision } = info;
  const dropbox = provider === 'dropbox';
  const [targetUrl, setTargetUrl] = useState(info.targetUrl);
  const [organizationId, setOrganizationId] = useState(info.organizationId ?? '');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [savedRevision, setSavedRevision] = useState(revision);
  const changed = targetUrl !== info.targetUrl || organizationId !== (info.organizationId ?? '') ||
    Boolean(clientId || clientSecret);

  useEffect(() => {
    if (savedRevision === revision) return;
    setTargetUrl(info.targetUrl);
    setOrganizationId(info.organizationId ?? '');
    setClientId('');
    setClientSecret('');
    setSavedRevision(revision);
  }, [info, revision, savedRevision]);

  async function act(method, payload = {}) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api('admin/integrations/' + method, { provider, ...payload });
      if (method === 'connect') {
        window.location.assign(result.url);
        return;
      }
      if (method === 'save') {
        setClientId('');
        setClientSecret('');
        await refresh();
      }
      setNotice({ message: method === 'verify' ? 'Connection verified for ' + result.account + '.' : result.message });
    } catch (error) {
      setNotice({ error: error.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="portal-card portal-integration" aria-labelledby={provider + '-integration-title'}>
      <div className="portal-review-heading">
        <h3 id={provider + '-integration-title'}>{name}</h3>
        <span className={connected ? 'portal-status portal-approved' : 'portal-status'}>
          {connected ? 'Connected' : configured ? 'Authorization Required' : 'Credentials Required'}
        </span>
      </div>
      {account && <p className="portal-muted">Authorized account: {account}</p>}
      <form className="portal-form" onSubmit={(event) => {
        event.preventDefault();
        act('save', { revision, targetUrl, organizationId, clientId, clientSecret });
      }}>
        <label htmlFor={provider + '-target-url'}>{dropbox ? 'Destination Folder URL' : 'Portal URL'}</label>
        <input id={provider + '-target-url'} type="url" required maxLength={1600} value={targetUrl}
          disabled={busy} onChange={(event) => setTargetUrl(event.target.value)} />
        {!dropbox && <>
          <label htmlFor={provider + '-org'}>Organization ID</label>
          <input id={provider + '-org'} value={organizationId} required minLength={16} maxLength={16}
            disabled={busy} onChange={(event) => setOrganizationId(event.target.value)} />
        </>}
        <label htmlFor={provider + '-redirect-url'}>OAuth Redirect URL</label>
        <input id={provider + '-redirect-url'} className="portal-redirect-url" type="url" value={redirectUri} readOnly />
        <p className="portal-muted">Register this URL in the provider’s app settings.</p>
        <label htmlFor={provider + '-client-key'}>{dropbox ? 'App Key' : 'Client ID'}</label>
        <input id={provider + '-client-key'} type="password" value={clientId} maxLength={512}
          placeholder={configured ? '••••••••' : undefined} autoComplete="off"
          disabled={busy} onChange={(event) => setClientId(event.target.value)} />
        <label htmlFor={provider + '-client-secret'}>{dropbox ? 'App Secret' : 'Client Secret'}</label>
        <input id={provider + '-client-secret'} type="password" value={clientSecret} maxLength={512}
          placeholder={configured ? '••••••••' : undefined} autoComplete="new-password"
          disabled={busy} onChange={(event) => setClientSecret(event.target.value)} />
        {configured && <p className="portal-muted">Leave the credential fields blank to keep the saved values.</p>}
        {connected && <p className="portal-muted">Changing the destination or credentials requires reconnecting the account.</p>}
        <div className="portal-actions">
          <button type="submit" disabled={busy || !changed}>Save Settings</button>
          {configured && <button type="button" className="portal-secondary" disabled={busy || changed} onClick={() => act('connect')}>
            {connected ? 'Reconnect ' : 'Connect '}{name}
          </button>}
          {connected && <button type="button" className="portal-secondary" disabled={busy || changed} onClick={() => act('verify')}>
            Check Connection
          </button>}
        </div>
      </form>
      {!dropbox && <p className="portal-muted">ArcGIS Online account verification is available. Hosted layer publishing is pending.</p>}
      {notice?.message && <p className="portal-message" role="status">{notice.message}</p>}
      {notice?.error && <p className="portal-message portal-error" role="alert">{notice.error}</p>}
    </section>
  );
}

export function IntegrationSettings({ api }) {
  const [providers, setProviders] = useState(null);
  const [notice] = useState(callbackNotice);
  const [loadError, setLoadError] = useState('');

  async function refresh() {
    try {
      setProviders((await api('admin/integrations')).providers);
      setLoadError('');
    } catch (error) {
      setLoadError(error.message);
    }
  }

  useEffect(() => { refresh(); }, []);

  return (
    <section className="portal-integrations">
      <h2>Integrations</h2>
      {notice?.message && <p className="portal-message" role="status">{notice.message}</p>}
      {(loadError || notice?.error) && <p className="portal-message portal-error" role="alert">{loadError || notice.error}</p>}
      {!providers && (loadError ? <button type="button" className="portal-secondary" onClick={refresh}>Refresh Connections</button>
        : <p role="status">Loading integrations…</p>)}
      <div className="portal-integration-grid">
        {providers?.map((info) => <ProviderSettings key={info.provider} info={info} api={api} refresh={refresh} />)}
      </div>
    </section>
  );
}
