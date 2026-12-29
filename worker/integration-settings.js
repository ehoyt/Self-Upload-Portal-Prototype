import { RequestError, json } from './http.js';

const defaultDropboxUrl = 'https://www.dropbox.com/work/Adirondack%20Research%20Team%20Folder/Online%20Maps%20for%20Land%20Trusts/Data%20Uploads';
const defaultArcgisUrl = 'https://adkres.maps.arcgis.com';
const defaultArcgisOrg = 'TkSpD6kCAXkp8Jk5';

export const providerDefinitions = Object.freeze({
  dropbox: {
    name: 'Dropbox', idKey: 'DROPBOX_APP_KEY', secretKey: 'DROPBOX_APP_SECRET',
    authorize: 'https://www.dropbox.com/oauth2/authorize', token: 'https://api.dropboxapi.com/oauth2/token',
    parameters: { token_access_type: 'offline', scope: 'account_info.read files.metadata.read files.content.write' },
    defaultUrl: defaultDropboxUrl, defaultOrganizationId: null,
  },
  arcgis: {
    name: 'ArcGIS Online', idKey: 'ARCGIS_CLIENT_ID', secretKey: 'ARCGIS_CLIENT_SECRET',
    authorize: 'https://www.arcgis.com/sharing/rest/oauth2/authorize',
    token: 'https://www.arcgis.com/sharing/rest/oauth2/token', parameters: {},
    defaultUrl: defaultArcgisUrl, defaultOrganizationId: defaultArcgisOrg,
  },
});

const encoder = new TextEncoder();
const toBase64 = (bytes) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
const fromBase64 = (value) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
const credentialContext = (provider) => encoder.encode('omlt/admin-credentials/v1/' + provider);

function safeUrl(value) {
  let url;
  try {
    if (typeof value === 'string' && value.length <= 1600) url = new URL(value.trim());
  } catch {
    // The validation below supplies a user-facing message.
  }
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) {
    throw new RequestError(400, 'Enter an HTTPS URL without credentials, a query string, or a fragment.');
  }
  return url;
}

export function dropboxFolder(value) {
  const url = safeUrl(value);
  const [section, ...encoded] = url.pathname.split('/').filter(Boolean);
  let folders;
  try {
    folders = encoded.map((part) => decodeURIComponent(part).normalize('NFC'));
  } catch {
    throw new RequestError(400, 'Enter a valid Dropbox folder URL.');
  }
  if (url.hostname !== 'www.dropbox.com' || !['work', 'home'].includes(section) || !folders.length ||
      folders.some((part) => part === '.' || part === '..' || /[/\\\x00-\x1f\x7f]/.test(part))) {
    throw new RequestError(400, 'Enter a Dropbox folder URL from www.dropbox.com/work/ or www.dropbox.com/home/.');
  }
  const targetUrl = 'https://www.dropbox.com/' + section + '/' + folders.map(encodeURIComponent).join('/');
  return {
    targetUrl, path: '/' + folders.join('/'), linkRoot: 'https://www.dropbox.com/' + section,
    expectedId: targetUrl === defaultDropboxUrl ? 'id:hN1wjP8PLLAAAAAAAKTZjg' : null,
  };
}

function normalizeTarget(provider, targetUrl, organizationId) {
  if (provider === 'dropbox') return { targetUrl: dropboxFolder(targetUrl).targetUrl, organizationId: null };
  const url = safeUrl(targetUrl);
  if (!/^[a-z0-9][a-z0-9-]*\.maps\.arcgis\.com$/.test(url.hostname) || url.pathname !== '/') {
    throw new RequestError(400, 'Enter your ArcGIS Online organization’s maps.arcgis.com portal URL.');
  }
  const id = typeof organizationId === 'string' ? organizationId.trim() : '';
  if (!/^[a-zA-Z0-9]{16}$/.test(id)) throw new RequestError(400, 'Enter the 16-character ArcGIS Online organization ID.');
  return { targetUrl: url.origin, organizationId: id };
}

export function providerDefinition(provider) {
  if (!Object.hasOwn(providerDefinitions, provider)) throw new RequestError(404, 'This integration is unavailable.');
  return providerDefinitions[provider];
}

async function encryptionKey(env) {
  try {
    const bytes = fromBase64(env.OMLT_INTEGRATION_MASTER_KEY ?? '');
    if (bytes.length !== 32) throw new Error();
    return await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } catch {
    throw new RequestError(503, 'Credential storage is unavailable. Check the site encryption key.');
  }
}

async function encrypt(env, provider, credentials) {
  const key = await encryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: 'AES-GCM', iv, additionalData: credentialContext(provider),
  }, key, encoder.encode(JSON.stringify(credentials)));
  return toBase64(iv) + '.' + toBase64(new Uint8Array(ciphertext));
}

async function decrypt(env, provider, sealed) {
  const key = await encryptionKey(env);
  try {
    const [iv, ciphertext] = sealed.split('.').map(fromBase64);
    const plaintext = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv, additionalData: credentialContext(provider),
    }, key, ciphertext);
    return JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    throw new RequestError(409, 'Saved credentials could not be opened. Enter both credentials again and reconnect.');
  }
}

async function savedSettings(env, provider) {
  return env.DB.prepare('SELECT target_url, organization_id, sealed_credentials, revision FROM integration_settings WHERE provider = ?')
    .bind(provider).first();
}

export async function providerConfig(env, provider) {
  const definition = providerDefinition(provider);
  const saved = await savedSettings(env, provider);
  const credentials = saved?.sealed_credentials ? await decrypt(env, provider, saved.sealed_credentials) : {
    id: env[definition.idKey]?.trim(), secret: env[definition.secretKey]?.trim(),
  };
  return {
    ...definition, ...credentials, configured: Boolean(credentials.id && credentials.secret),
    targetUrl: saved?.target_url ?? definition.defaultUrl,
    organizationId: saved?.organization_id ?? definition.defaultOrganizationId,
    revision: saved?.revision ?? null, usesEnvironmentCredentials: !saved?.sealed_credentials,
  };
}

export async function providerSummary(env, provider) {
  const definition = providerDefinition(provider);
  const saved = await savedSettings(env, provider);
  return {
    provider, name: definition.name, revision: saved?.revision ?? null,
    targetUrl: saved?.target_url ?? definition.defaultUrl,
    organizationId: saved?.organization_id ?? definition.defaultOrganizationId,
    configured: Boolean(saved?.sealed_credentials || (env[definition.idKey]?.trim() && env[definition.secretKey]?.trim())),
    usesEnvironmentCredentials: !saved?.sealed_credentials,
    clientId: saved?.sealed_credentials ? null : env[definition.idKey]?.trim(),
  };
}

function credentialValue(value) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > 512 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new RequestError(400, 'Enter valid credential values.');
  }
  return value.trim();
}

export async function saveIntegration(env, user, body) {
  const { provider } = body;
  const definition = providerDefinition(provider);
  const saved = await savedSettings(env, provider);
  if ((body.revision ?? null) !== (saved?.revision ?? null)) {
    throw new RequestError(409, 'These settings changed. Refresh before saving your changes.');
  }
  const { targetUrl, organizationId } = normalizeTarget(provider, body.targetUrl, body.organizationId);
  const id = credentialValue(body.clientId);
  const secret = credentialValue(body.clientSecret);
  let sealed = saved?.sealed_credentials ?? null;
  let credentialsChanged = false;
  if (id || secret) {
    let previous;
    try {
      previous = await providerConfig(env, provider);
    } catch (error) {
      if (!id || !secret) throw error;
    }
    const pair = { id: id || previous?.id, secret: secret || previous?.secret };
    if (!pair.id || !pair.secret) throw new RequestError(400, 'Enter both the client key and client secret.');
    credentialsChanged = !previous || pair.id !== previous.id || pair.secret !== previous.secret;
    if (credentialsChanged || sealed) sealed = await encrypt(env, provider, pair);
  }

  const targetChanged = targetUrl !== (saved?.target_url ?? definition.defaultUrl) ||
    organizationId !== (saved?.organization_id ?? definition.defaultOrganizationId);
  const revision = crypto.randomUUID();
  const actions = [env.DB.prepare(`INSERT INTO integration_settings
      (provider, target_url, organization_id, sealed_credentials, revision, updated_by)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (provider) DO UPDATE SET
      target_url = excluded.target_url, organization_id = excluded.organization_id,
      sealed_credentials = excluded.sealed_credentials, revision = excluded.revision,
      updated_by = excluded.updated_by, updated_at = CURRENT_TIMESTAMP
    WHERE integration_settings.revision = ?`)
    .bind(provider, targetUrl, organizationId, sealed, revision, user.id, saved?.revision ?? null)];
  if (targetChanged || credentialsChanged) {
    const latest = 'EXISTS (SELECT 1 FROM integration_settings WHERE provider = ? AND revision = ?)';
    actions.push(
      env.DB.prepare(`DELETE FROM provider_connections WHERE provider = ? AND ${latest}`).bind(provider, provider, revision),
      env.DB.prepare(`DELETE FROM provider_oauth_states WHERE provider = ? AND ${latest}`).bind(provider, provider, revision),
    );
  }
  const [result] = await env.DB.batch(actions);
  if (!result.meta.changes) throw new RequestError(409, 'These settings changed. Refresh before saving your changes.');
  return json({ message: 'Integration settings saved.' });
}
