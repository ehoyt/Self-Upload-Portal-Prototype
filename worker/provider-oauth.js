import { RequestError, json } from './http.js';

import { providerConfig, providerDefinitions, providerSummary } from './integration-settings.js';

const encoder = new TextEncoder();
const bytesToBase64 = (bytes) => btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
const base64ToBytes = (value) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
const stateHash = async (state) => bytesToBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(state))));
export const callbackPath = (provider) => '/api/admin/integrations/' + provider + '/callback';

function connectionFor(env, provider, options) {
  return env.DB.prepare('SELECT account_name, sealed_refresh_token FROM provider_connections WHERE provider = ? AND client_id = ?')
    .bind(provider, options.id).first();
}

export async function providerIsConnected(env, provider) {
  const options = await providerConfig(env, provider);
  return options.configured && Boolean((provider === 'dropbox' && options.usesEnvironmentCredentials && env.DROPBOX_REFRESH_TOKEN) ||
    await connectionFor(env, provider, options));
}

async function connectionKey(provider, options) {
  const context = encoder.encode(JSON.stringify(['omlt/provider-connection/v1', provider, options.id]));
  const secret = await crypto.subtle.importKey('raw', encoder.encode(options.secret), 'HKDF', false, ['deriveKey']);
  return {
    context,
    key: await crypto.subtle.deriveKey({
      name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('omlt/oauth-storage/v1'), info: context,
    }, secret, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
  };
}

async function seal(provider, options, token) {
  const { key, context } = await connectionKey(provider, options);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context }, key, encoder.encode(token));
  return bytesToBase64(iv) + '.' + bytesToBase64(new Uint8Array(ciphertext));
}

async function unseal(provider, options, token) {
  const { key, context } = await connectionKey(provider, options);
  const [iv, ciphertext] = token.split('.').map(base64ToBytes);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: context }, key, ciphertext);
  return new TextDecoder().decode(plaintext);
}

async function requestToken(options, params) {
  const response = await fetch(options.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: options.id, client_secret: options.secret, ...params }),
    redirect: 'error',
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result?.access_token !== 'string' || !result.access_token) {
    throw new RequestError(409, options.name + ' could not authorize this connection. Check the credentials or reconnect.');
  }
  return result;
}

export async function accessTokenFor(env, provider) {
  const options = await providerConfig(env, provider);
  if (!options.configured) throw new RequestError(409, 'Configure the ' + options.name + ' credentials first.');
  const connection = await connectionFor(env, provider, options);
  let refreshToken;
  try {
    refreshToken = connection && await unseal(provider, options, connection.sealed_refresh_token);
  } catch {
    throw new RequestError(409, 'Reconnect ' + options.name + ' after changing its credentials.');
  }
  refreshToken ||= provider === 'dropbox' && options.usesEnvironmentCredentials ? env.DROPBOX_REFRESH_TOKEN : '';
  if (!refreshToken) throw new RequestError(409, 'Connect ' + options.name + ' before continuing.');
  const result = await requestToken(options, {
    grant_type: 'refresh_token', refresh_token: refreshToken,
    ...(provider === 'arcgis' ? { f: 'json' } : {}),
  });
  return result.access_token;
}

export async function integrationStatus(env, origin) {
  const providers = await Promise.all(Object.keys(providerDefinitions).map(async (provider) => {
    const { clientId, usesEnvironmentCredentials, ...details } = await providerSummary(env, provider);
    const connection = details.configured && await env.DB.prepare(`SELECT account_name FROM provider_connections
      WHERE provider = ? AND (client_id = ? OR ? = 0)`).bind(provider, clientId ?? '', usesEnvironmentCredentials ? 1 : 0).first();
    return {
      ...details,
      connected: Boolean(connection || (details.configured && usesEnvironmentCredentials && provider === 'dropbox' && env.DROPBOX_REFRESH_TOKEN)),
      account: connection?.account_name ?? null,
      redirectUri: origin + callbackPath(provider),
    };
  }));
  return json({ providers });
}

export async function beginConnection(env, provider, user, origin) {
  const options = await providerConfig(env, provider);
  if (!options.configured) throw new RequestError(409, 'Configure the ' + options.name + ' credentials first.');
  const state = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  const redirectUri = origin + callbackPath(provider);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM provider_oauth_states WHERE expires_at <= CURRENT_TIMESTAMP'),
    env.DB.prepare('INSERT INTO provider_oauth_states (state_hash, provider, actor_id, redirect_uri) VALUES (?, ?, ?, ?)')
      .bind(await stateHash(state), provider, user.id, redirectUri),
  ]);
  const authorize = new URL(options.authorize);
  authorize.search = new URLSearchParams({
    client_id: options.id, response_type: 'code', redirect_uri: redirectUri, state, ...options.parameters,
  });
  return json({ url: authorize.href });
}

export async function finishConnection(env, provider, user, url, verifyAccount) {
  const options = await providerConfig(env, provider);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (!options.configured || !state || !/^[0-9a-f]{64}$/.test(state)) return integrationRedirect(provider, 'expired');
  const redirectUri = url.origin + callbackPath(provider);
  const consent = await env.DB.prepare(`DELETE FROM provider_oauth_states WHERE
    state_hash = ? AND provider = ? AND actor_id = ? AND redirect_uri = ? AND expires_at > CURRENT_TIMESTAMP
    RETURNING redirect_uri`).bind(await stateHash(state), provider, user.id, redirectUri).first();
  if (!consent) return integrationRedirect(provider, 'expired');
  if (url.searchParams.has('error') || !code || code.length > 4096) return integrationRedirect(provider, 'cancelled');

  try {
    const result = await requestToken(options, {
      grant_type: 'authorization_code', code, redirect_uri: consent.redirect_uri,
      ...(provider === 'arcgis' ? { f: 'json' } : {}),
    });
    if (typeof result.refresh_token !== 'string' || !result.refresh_token) return integrationRedirect(provider, 'authorization');
    let account;
    try {
      account = await verifyAccount(result.access_token, options);
    } catch {
      return integrationRedirect(provider, 'account');
    }
    const encrypted = await seal(provider, options, result.refresh_token);
    const saved = await env.DB.prepare(`INSERT INTO provider_connections (provider, client_id, account_name, sealed_refresh_token, connected_by)
      SELECT ?, ?, ?, ?, ? WHERE (SELECT revision FROM integration_settings WHERE provider = ?) IS ?
      ON CONFLICT (provider) DO UPDATE SET
        client_id = excluded.client_id, account_name = excluded.account_name,
        sealed_refresh_token = excluded.sealed_refresh_token, connected_by = excluded.connected_by,
        connected_at = CURRENT_TIMESTAMP`).bind(provider, options.id, account, encrypted, user.id, provider, options.revision).run();
    return integrationRedirect(provider, saved.meta.changes ? 'connected' : 'expired');
  } catch {
    return integrationRedirect(provider, 'authorization');
  }
}

function integrationRedirect(provider, result) {
  const query = new URLSearchParams({ integration: provider, result });
  return new Response(null, { status: 303, headers: {
    Location: '/?' + query.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  } });
}
