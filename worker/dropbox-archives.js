import { accessTokenFor, providerIsConnected } from './provider-oauth.js';
import { dropboxFolder, providerConfig } from './integration-settings.js';
import { RequestError, json } from './http.js';
import { notifyAdmin } from './admin-alerts.js';
import { uploadLayers } from '../src/components/SelfServiceUpload/uploadReview.js';

const layerNames = new Map(uploadLayers.map(({ key, label }) => [key, label]));
const easternTime = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
});
const jsonHeader = (input) => JSON.stringify(input).replace(/[^\x20-\x7e]/g,
  (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));

class DropboxError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.status = status;
    this.details = payload?.error_summary;
  }
}

function isPathConflict(error) {
  return error instanceof DropboxError && error.status === 409 && error.details?.startsWith('path/conflict/');
}

function safeComponent(value) {
  const normalized = value.normalize('NFC');
  const safe = normalized.replace(/[~<>:"/\\|?*\x00-\x1f\x7f]/g,
    (character) => '~' + character.charCodeAt(0).toString(16).padStart(2, '0') + '~');
  return safe.endsWith('.') || /^\.+$/.test(safe) ? safe.replace(/\.+$/, (dots) => '~2e~'.repeat(dots.length)) : safe;
}

function uploadFolderName(submission) {
  const date = new Date(submission.submitted_at.replace(' ', 'T') + 'Z');
  const parts = Object.fromEntries(easternTime.formatToParts(date).map(({ type, value }) => [type, value]));
  return `Data Upload ${parts.year}-${parts.month}-${parts.day} ${parts.hour}-${parts.minute}-${parts.second} ${parts.timeZoneName} - ${submission.id.slice(0, 8)}`;
}

function fileLink(linkRoot, folder, name) {
  const path = folder.split('/').map(encodeURIComponent).join('/');
  return linkRoot + path + '?preview=' + encodeURIComponent(name);
}

async function responseData(response, operation) {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new DropboxError('Dropbox could not complete ' + operation + '.', response.status, payload);
  return payload;
}

async function createDropboxClient(accessToken, target) {
  const auth = { Authorization: 'Bearer ' + accessToken };
  const account = await responseData(await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
    method: 'POST', headers: auth,
  }), 'account lookup');
  const namespace = account.root_info?.root_namespace_id;
  if (typeof namespace !== 'string' || !/^\d+$/.test(namespace)) throw new Error('Dropbox did not identify the team root.');
  const headers = { ...auth, 'Dropbox-API-Path-Root': jsonHeader({ '.tag': 'root', root: namespace }) };

  async function call(route, data) {
    const response = await fetch('https://api.dropboxapi.com/2/files/' + route, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    return responseData(response, route);
  }

  const destination = await call('get_metadata', { path: target.path });
  if (destination['.tag'] !== 'folder' || (target.expectedId && destination.id !== target.expectedId)) {
    throw new Error('The authorized Dropbox account cannot resolve the specified Data Uploads folder.');
  }

  return {
    account: account.name?.display_name ?? account.email ?? 'Dropbox account',
    async ensureFolder(path) {
      try {
        await call('create_folder_v2', { path, autorename: false });
      } catch (error) {
        if (!isPathConflict(error)) throw error;
        const existing = await call('get_metadata', { path });
        if (existing['.tag'] !== 'folder') throw new Error('A file already uses the requested Dropbox folder name.');
      }
    },
    async upload(path, object) {
      const bytes = await object.arrayBuffer();
      const response = await fetch('https://content.dropboxapi.com/2/files/upload', {
        method: 'POST',
        headers: {
          ...headers, 'Content-Type': 'application/octet-stream',
          'Dropbox-API-Arg': jsonHeader({ path, mode: 'add', autorename: false, strict_conflict: true, mute: true }),
        },
        body: bytes,
      });
      try {
        return await responseData(response, 'file upload');
      } catch (error) {
        if (!isPathConflict(error)) throw error;
        const existing = await call('get_metadata', { path });
        if (existing['.tag'] !== 'file' || existing.size !== object.size ||
            existing.content_hash !== await contentHash(bytes)) {
          throw new Error('A different file already uses this Dropbox filename.');
        }
        return existing;
      }
    },
  };
}

export async function verifyDropboxAccount(accessToken, options) {
  return (await createDropboxClient(accessToken, dropboxFolder(options.targetUrl))).account;
}

export async function verifyDropboxConnection(env) {
  const token = await accessTokenFor(env, 'dropbox');
  return json({ account: await verifyDropboxAccount(token, await providerConfig(env, 'dropbox')) });
}

async function contentHash(bytes) {
  const size = 4 * 1024 * 1024;
  const digests = new Uint8Array(Math.ceil(bytes.byteLength / size) * 32);
  for (let offset = 0; offset < bytes.byteLength; offset += size) {
    const digest = await crypto.subtle.digest('SHA-256', bytes.slice(offset, offset + size));
    digests.set(new Uint8Array(digest), (offset / size) * 32);
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', digests));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function archiveSubmission(env, id) {
  if (!await providerIsConnected(env, 'dropbox')) return 'setup_required';
  const db = env.DB;
  const submission = await db.prepare(`SELECT submission.id, submission.submitted_at, submission.layers, destination.organization_name,
      archive.completed_at, archive.folder_path
    FROM dropbox_upload_archives AS archive JOIN upload_submissions AS submission ON submission.id = archive.submission_id
    JOIN dataset_destinations AS destination USING (organization_key) WHERE submission.id = ?`).bind(id).first();
  if (!submission) return 'unavailable';
  if (submission.completed_at) return 'complete';

  const target = dropboxFolder((await providerConfig(env, 'dropbox')).targetUrl);
  const organizationFolder = target.path + '/' + safeComponent(submission.organization_name);
  const folder = submission.folder_path ?? organizationFolder + '/' + uploadFolderName(submission);
  const claim = await db.prepare(`UPDATE dropbox_upload_archives SET attempted_at = CURRENT_TIMESTAMP, folder_path = ?, last_error = NULL
    WHERE submission_id = ? AND completed_at IS NULL AND
      (attempted_at IS NULL OR attempted_at < datetime('now', '-5 minutes'))`).bind(folder, id).run();
  if (!claim.meta.changes) return 'pending';

  try {
    if (!folder.startsWith(organizationFolder + '/')) {
      throw new Error('This copy started in a different Dropbox destination. Restore that destination before retrying.');
    }
    const dropbox = await createDropboxClient(await accessTokenFor(env, 'dropbox'), target);
    await dropbox.ensureFolder(organizationFolder);
    await dropbox.ensureFolder(folder);
    const files = [];
    for (const entry of JSON.parse(submission.layers)) {
      const object = await env.BUCKET.get(entry.objectKey);
      if (!object) throw new Error('A staged upload is unavailable. Check the original submission.');
      const label = layerNames.get(entry.layer);
      if (!label) throw new Error('The submitted layer is unavailable.');
      const extension = entry.filename.match(/\.(?:zip|xlsx)$/i)?.[0] ?? '';
      const name = label + ' - ' + safeComponent(entry.filename.slice(0, 120 - extension.length).replace(/\.(?:zip|xlsx)$/i, '') + extension);
      const result = await dropbox.upload(folder + '/' + name, object);
      const storedName = typeof result.name === 'string' ? result.name : name;
      files.push({ layer: entry.layer, id: result.id, url: fileLink(target.linkRoot, folder, storedName) });
    }
    await db.prepare(`UPDATE dropbox_upload_archives SET files_json = ?, completed_at = CURRENT_TIMESTAMP
      WHERE submission_id = ?`).bind(JSON.stringify(files), id).run();
    return 'complete';
  } catch (error) {
    const message = error instanceof DropboxError && [401, 403].includes(error.status)
      ? 'Check the Dropbox app permissions and the authorized account’s access to Data Uploads.'
      : error instanceof Error ? error.message : 'Dropbox could not archive the files.';
    console.error('Dropbox archive could not complete:', message);
    await db.prepare('UPDATE dropbox_upload_archives SET last_error = ?, attempted_at = NULL WHERE submission_id = ? AND completed_at IS NULL')
      .bind(message.slice(0, 400), id).run();
    return 'failed';
  }
}

export function queueArchive(env, ctx, id) {
  if (!ctx?.waitUntil) return;
  ctx.waitUntil(archiveSubmission(env, id).then(async (status) => {
    if (status === 'complete') await notifyAdmin(env, null, id);
  }).catch((error) => console.error(error)));
}

export async function retryArchive(env, body) {
  if (typeof body.id !== 'string' || body.id.length > 36) throw new RequestError(400, 'Choose a submission.');
  const status = await archiveSubmission(env, body.id);
  if (status === 'setup_required') throw new RequestError(409, 'Connect the Dropbox app to copy this submission.');
  if (status === 'unavailable') throw new RequestError(404, 'This submission has no Dropbox archive.');
  if (status === 'failed') throw new RequestError(409, 'Dropbox could not finish copying the files. Refresh to see the error.');
  if (status === 'complete') await notifyAdmin(env, null, body.id);
  return json({ message: status === 'complete' ? 'Files copied to Dropbox.' : 'A Dropbox copy is in progress.' });
}
