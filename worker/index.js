import { manageOrganization, normalizeOrganizationName } from './organizations.js';
import { validateSubmissionLayer } from './mapping-validation.js';
import { saveRule, validationCatalog } from './validation-rules.js';
import { saveIntegration } from './integration-settings.js';
import { arcgisPublicationPlan, verifyArcgisAccount, verifyArcgisConnection } from './arcgis-online.js';
import { beginConnection, callbackPath, finishConnection, integrationStatus, providerIsConnected } from './provider-oauth.js';
import { queueArchive, retryArchive, verifyDropboxAccount, verifyDropboxConnection } from './dropbox-archives.js';
import { parseStage, stageUpload, cleanDrafts, discardDraft } from './staged-uploads.js';
import { adminEmail, retryAdminAlert } from './admin-alerts.js';
import { RequestError, json, validEmail } from './http.js';
import { approveSubmission, listSubmissions, requestCorrections, submissionStatus, submitUpload } from './submissions.js';

const layerKeys = new Set(['parking_lots', 'POIs', 'preserves', 'trailheads', 'trails', 'boardwalks']);
const mimeTypes = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function getIdentity(request) {
  const id = request.headers.get('oai-authenticated-user-id');
  const email = request.headers.get('oai-authenticated-user-email')?.trim().toLowerCase();
  return id && email ? { id, email } : null;
}

async function getRole(db, user, adminEmail) {
  if (user.email === adminEmail?.trim().toLowerCase()) return 'admin';
  const grant = await db.prepare('SELECT email, user_id FROM internal_staff WHERE user_id = ? OR (user_id IS NULL AND email = ?)')
    .bind(user.id, user.email).first();
  if (!grant) return 'client';
  if (grant.user_id === user.id) return 'staff';
  const bound = await db.prepare('UPDATE internal_staff SET user_id = ? WHERE email = ? AND user_id IS NULL')
    .bind(user.id, grant.email).run();
  if (bound.meta.changes) return 'staff';
  const current = await db.prepare('SELECT user_id FROM internal_staff WHERE email = ?').bind(grant.email).first();
  return current?.user_id === user.id ? 'staff' : 'client';
}

async function actionBody(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
      request.headers.get('origin') !== new URL(request.url).origin) {
    throw new RequestError(403, 'Use the form on this site to submit this action.');
  }
  const text = await request.text();
  if (text.length > 16000) throw new RequestError(413, 'The form entry is too large.');
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new RequestError(400, 'The form entry could not be read.');
  }
}

async function approvedOrganizations(db) {
  return (await db.prepare('SELECT id, name FROM organizations WHERE archived_at IS NULL ORDER BY name COLLATE NOCASE').all()).results;
}

async function accountRequests(db, user) {
  return (await db.prepare(`SELECT request.id, COALESCE(request.org_id, org.id) AS org_id, COALESCE(org.name, request.org_name) AS org_name,
    CASE WHEN org.archived_at IS NOT NULL THEN 'removed' ELSE request.status END AS status
    FROM access_requests AS request LEFT JOIN organizations AS org ON
      org.id = request.org_id OR (request.org_id IS NULL AND org.name_key = request.org_key)
    WHERE request.user_id = ? ORDER BY request.submitted_at DESC, request.id`)
    .bind(user.id).all()).results;
}

async function requestAccess(db, user, body) {
  let orgId = null;
  let name;
  let key;
  if (typeof body.orgId === 'string' && body.orgId) {
    const org = await db.prepare('SELECT id, name, name_key FROM organizations WHERE id = ? AND archived_at IS NULL').bind(body.orgId).first();
    if (!org) throw new RequestError(400, 'Choose an approved organization.');
    ({ id: orgId, name, name_key: key } = org);
  } else {
    ({ name, key } = normalizeOrganizationName(body.name));
    const existing = await db.prepare('SELECT archived_at FROM organizations WHERE name_key = ?').bind(key).first();
    if (existing) {
      throw new RequestError(409, existing.archived_at
        ? 'This organization is unavailable. Contact an administrator for access.'
        : 'This organization is approved. Select it from the list to request access.');
    }
  }
  const result = await db.prepare(`INSERT INTO access_requests (id, user_id, email, org_id, org_name, org_key)
    SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
      SELECT 1 FROM access_requests WHERE user_id = ? AND status IN ('pending', 'approved') AND
      (org_id = ? OR (org_id IS NULL AND org_key = ?))
    ) ON CONFLICT DO NOTHING`).bind(crypto.randomUUID(), user.id, user.email, orgId, name, key, user.id, orgId, key).run();
  if (!result.meta.changes) throw new RequestError(409, 'You already have a pending or approved request for this organization.');
  return json({ message: 'Request sent for internal approval.' }, 201);
}

async function decide(db, user, body) {
  if (typeof body.id !== 'string' || !['approve', 'reject'].includes(body.decision)) {
    throw new RequestError(400, 'Choose a pending request and a decision.');
  }
  let changes;
  if (body.decision === 'approve') {
    const results = await db.batch([
      db.prepare(`INSERT INTO organizations (id, name, name_key)
        SELECT ?, org_name, org_key FROM access_requests WHERE id = ? AND status = 'pending' AND org_id IS NULL
        ON CONFLICT (name_key) DO NOTHING`).bind(crypto.randomUUID(), body.id),
      db.prepare(`UPDATE access_requests SET status = 'approved', decided_at = CURRENT_TIMESTAMP, decided_by = ?,
        org_id = COALESCE(org_id, (SELECT id FROM organizations WHERE name_key = access_requests.org_key))
        WHERE id = ? AND status = 'pending' AND EXISTS (
          SELECT 1 FROM organizations AS org WHERE org.archived_at IS NULL AND
          (org.id = access_requests.org_id OR (access_requests.org_id IS NULL AND org.name_key = access_requests.org_key))
          AND NOT EXISTS (SELECT 1 FROM access_requests AS existing WHERE existing.org_id = org.id
            AND existing.user_id = access_requests.user_id AND existing.id <> access_requests.id
            AND existing.status IN ('pending', 'approved'))
        )`).bind(user.id, body.id),
    ]);
    changes = results[1].meta.changes;
  } else {
    const result = await db.prepare(`UPDATE access_requests SET status = 'rejected', decided_at = CURRENT_TIMESTAMP,
      decided_by = ? WHERE id = ? AND status = 'pending'`).bind(user.id, body.id).run();
    changes = result.meta.changes;
  }
  if (!changes) throw new RequestError(409, 'This request has already been reviewed or the organization is unavailable.');
  return json({ message: body.decision === 'approve' ? 'Request approved.' : 'Request declined.' });
}

async function resolveOrganization(db, user, role, body) {
  if (body.type === 'internal') {
    if (role === 'client') throw new RequestError(403, 'This account does not have Adirondack Research access.');
    return { role, organization: 'Adirondack Research' };
  }
  if (body.type !== 'client' || typeof body.orgId !== 'string' || !body.orgId) {
    throw new RequestError(400, 'Choose an approved organization before continuing.');
  }
  const match = await db.prepare(`SELECT organizations.name FROM access_requests JOIN organizations
    ON organizations.id = access_requests.org_id WHERE user_id = ? AND org_id = ? AND status = 'approved' AND organizations.archived_at IS NULL`)
    .bind(user.id, body.orgId).first();
  if (!match) throw new RequestError(403, 'This account needs approval to use the selected organization.');
  return { role: 'client', organization: match.name };
}

function organizationKey(access) {
  return access.type === 'internal' ? 'internal' : 'client:' + access.orgId;
}

async function dashboard(db) {
  const [requests, organizations, staff, settings] = await Promise.all([
    db.prepare(`SELECT request.id, request.user_id, request.email, COALESCE(contact.notification_email, request.email) AS notification_email,
      COALESCE(org.name, request.org_name) AS org_name, COALESCE(request.org_id, org.id) AS org_id,
      CASE WHEN request.status = 'pending' AND org.archived_at IS NOT NULL THEN 'removed' ELSE request.status END AS status,
      request.submitted_at FROM access_requests AS request LEFT JOIN organizations AS org ON
        org.id = request.org_id OR (request.org_id IS NULL AND org.name_key = request.org_key)
      LEFT JOIN client_contacts AS contact ON contact.user_id = request.user_id
      ORDER BY (request.status = 'pending' AND org.archived_at IS NULL) DESC, request.submitted_at DESC, request.id`).all(),
    db.prepare('SELECT id, name, archived_at FROM organizations ORDER BY (archived_at IS NOT NULL), name COLLATE NOCASE').all(),
    db.prepare('SELECT email, user_id IS NOT NULL AS active FROM internal_staff ORDER BY email').all(),
    db.prepare('SELECT section, layer, content FROM settings').all(),
  ]);
  return json({
    requests: requests.results,
    organizations: organizations.results,
    staff: staff.results,
    settings: settings.results.map(({ section, layer, content }) => ({ section, layer, values: JSON.parse(content) })),
  });
}

async function saveClientNotificationEmail(db, body) {
  const email = typeof body.notificationEmail === 'string' ? body.notificationEmail.trim() : '';
  if (!validEmail(email)) throw new RequestError(400, 'Enter a valid notification email.');
  if (typeof body.userId !== 'string' || !body.userId) throw new RequestError(400, 'Choose a client account.');
  const result = await db.prepare(`INSERT INTO client_contacts (user_id, notification_email)
    SELECT ?, ? WHERE EXISTS (SELECT 1 FROM access_requests WHERE user_id = ? AND status IN ('pending', 'approved'))
    ON CONFLICT (user_id) DO UPDATE SET notification_email = excluded.notification_email`)
    .bind(body.userId, email, body.userId).run();
  if (!result.meta.changes) throw new RequestError(404, 'This client account is unavailable.');
  return json({ message: 'Notification email saved.' });
}

async function grantStaff(db, adminEmail, body) {
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new RequestError(400, 'Enter a valid email address.');
  }
  if (email === adminEmail?.trim().toLowerCase()) throw new RequestError(409, 'This account is already the internal administrator.');
  const result = await db.prepare('INSERT INTO internal_staff (email) VALUES (?) ON CONFLICT (email) DO NOTHING').bind(email).run();
  if (!result.meta.changes) throw new RequestError(409, 'This email already has internal access.');
  return json({ message: 'Internal access granted for this email.' }, 201);
}

async function saveSettings(db, user, body) {
  if (!layerKeys.has(body.layer) || !['validation', 'mapping'].includes(body.section)) {
    throw new RequestError(400, 'Choose a layer and a settings section.');
  }
  const values = body.values;
  let content;
  if (body.section === 'validation') {
    const { maxNameLength, optionalChoicePolicy } = values ?? {};
    if (!Number.isInteger(maxNameLength) || maxNameLength < 1 || maxNameLength > 255 ||
        !['current', 'warning', 'error'].includes(optionalChoicePolicy)) {
      throw new RequestError(400, 'Enter a name limit from 1 to 255 and choose a policy for optional values.');
    }
    content = { maxNameLength, optionalChoicePolicy };
  } else {
    const { targetLayer, fields } = values ?? {};
    if (typeof targetLayer !== 'string' || targetLayer.trim().length > 150 || !Array.isArray(fields) || fields.length > 100 ||
        fields.some((pair) => !Array.isArray(pair) || pair.length !== 2 ||
          pair.some((part) => typeof part !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(part))) ||
        new Set(fields.map(([source]) => source.toLowerCase())).size !== fields.length ||
        new Set(fields.map(([, target]) => target.toLowerCase())).size !== fields.length) {
      throw new RequestError(400, 'Enter unique field names using letters, numbers, and underscores. Start each name with a letter or underscore.');
    }
    content = { targetLayer: targetLayer.trim(), fields };
  }
  await db.prepare(`INSERT INTO settings (section, layer, content, updated_by) VALUES (?, ?, ?, ?)
    ON CONFLICT (section, layer) DO UPDATE SET content = excluded.content, updated_by = excluded.updated_by,
    updated_at = CURRENT_TIMESTAMP`).bind(body.section, body.layer, JSON.stringify(content), user.id).run();
  return json({ message: 'Settings saved.' });
}

async function api(request, env, path, ctx) {
  const user = getIdentity(request);
  if (!user) throw new RequestError(401, 'Sign in to continue.');
  const db = env.DB;
  const role = await getRole(db, user, env.OMLT_INITIAL_ADMIN_EMAIL);
  if (path.startsWith('/api/admin/') && role !== 'admin') throw new RequestError(403, 'Internal administrator access is required.');
  if (request.method === 'GET') {
    if (path === '/api/account') return json({ email: user.email, role, organizations: await approvedOrganizations(db), requests: await accountRequests(db, user) });
    if (path === '/api/admin/dashboard') return dashboard(db);
    if (path === '/api/admin/submissions') return listSubmissions(db, await providerIsConnected(env, 'dropbox'));
    if (path === '/api/admin/submissions/count') {
      const { count } = await db.prepare("SELECT count(*) AS count FROM upload_submissions WHERE status = 'pending_review'").first();
      return json({ count });
    }
    if (path === '/api/admin/validation-rules') return validationCatalog(db);
    const url = new URL(request.url);
    if (path === '/api/admin/integrations') return integrationStatus(env, url.origin);
    if (path === callbackPath('dropbox')) return finishConnection(env, 'dropbox', user, url, verifyDropboxAccount);
    if (path === callbackPath('arcgis')) return finishConnection(env, 'arcgis', user, url, verifyArcgisAccount);
  }
  if (request.method === 'POST') {
    if (path === '/api/stage-upload') {
      const { input, file } = await parseStage(request);
      const access = await resolveOrganization(db, user, role, input);
      const result = await stageUpload(db, env.BUCKET, organizationKey(input), access.organization, user, input.layer, file);
      cleanDrafts(env, ctx);
      return result;
    }
    const body = await actionBody(request);
    if (path === '/api/submissions') {
      await resolveOrganization(db, user, role, body);
      const result = await submitUpload({ db, bucket: env.BUCKET, organizationKey: organizationKey(body), user, submission: body, recipient: adminEmail(env) });
      queueArchive(env, ctx, body.id);
      return result;
    }
    if (path === '/api/discard-upload') {
      await resolveOrganization(db, user, role, body);
      const result = await discardDraft(db, organizationKey(body), user, body.id);
      cleanDrafts(env, ctx);
      return result;
    }
    if (path === '/api/enter') return json(await resolveOrganization(db, user, role, body));
    if (path === '/api/upload-progress' || path === '/api/upload-preview') {
      await resolveOrganization(db, user, role, body);
      cleanDrafts(env, ctx);
      return submissionStatus(db, organizationKey(body), user);
    }
    if (path === '/api/admin/integrations/save') return saveIntegration(env, user, body);
    if (path === '/api/admin/integrations/connect') return beginConnection(env, body.provider, user, new URL(request.url).origin);
    if (path === '/api/admin/integrations/verify') {
      if (body.provider === 'dropbox') return verifyDropboxConnection(env);
      if (body.provider === 'arcgis') return verifyArcgisConnection(env);
      throw new RequestError(404, 'This integration is unavailable.');
    }
    if (path === '/api/admin/submissions/arcgis-plan') return arcgisPublicationPlan(env, body.id);
    if (path === '/api/admin/submissions/dropbox') return retryArchive(env, body);
    if (path === '/api/admin/submissions/notify') return retryAdminAlert(env, body);
    if (path === '/api/admin/submissions/validate') return validateSubmissionLayer(env, body);
    if (path === '/api/admin/submissions/approve') {
      return approveSubmission(db, env.BUCKET, user, body, await providerIsConnected(env, 'dropbox'));
    }
    if (path === '/api/admin/validation-rules') return saveRule(db, user, body);
    if (path === '/api/admin/submissions/corrections') return requestCorrections(db, user, body);
    if (path === '/api/requests') return requestAccess(db, user, body);
    if (path === '/api/admin/organizations') return manageOrganization(db, body);
    if (path === '/api/admin/client-notification-email') return saveClientNotificationEmail(db, body);
    if (path === '/api/admin/decision') return decide(db, user, body);
    if (path === '/api/admin/staff') return grantStaff(db, env.OMLT_INITIAL_ADMIN_EMAIL, body);
    if (path === '/api/admin/settings') return saveSettings(db, user, body);
  }
  throw new RequestError(404, 'This action is unavailable.');
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) {
      try {
        return await api(request, env, pathname, ctx);
      } catch (error) {
        if (error instanceof RequestError) return json({ error: error.message, ...error.details }, error.status);
        if (pathname === '/api/stage-upload') {
          const reference = crypto.randomUUID();
          console.error('Upload staging failed', reference, error?.message, error?.cause?.message, error);
          return json({ error: `The portal couldn’t finish saving your file. Select it again to retry. If the problem continues, share this reference with support: ${reference}.` }, 500);
        }
        console.error(error);
        return json({ error: 'This action could not be completed. Try again.' }, 500);
      }
    }
    const key = pathname === '/' ? '/index.html' : pathname;
    if (!['GET', 'HEAD'].includes(request.method) || !Object.hasOwn(assets, key)) return new Response('Not found', { status: 404 });
    return new Response(request.method === 'HEAD' ? null : Uint8Array.from(atob(assets[key]), (byte) => byte.charCodeAt(0)), {
      headers: { 'Content-Type': mimeTypes[key.split('.').at(-1)], 'X-Content-Type-Options': 'nosniff' },
    });
  },
};
