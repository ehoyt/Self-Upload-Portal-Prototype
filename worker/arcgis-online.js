import { providerConfig, providerSummary } from './integration-settings.js';
import { RequestError, json } from './http.js';
import { accessTokenFor, providerIsConnected } from './provider-oauth.js';
import { uploadLayers } from '../src/components/SelfServiceUpload/uploadReview.js';

const requiredPrivileges = ['portal:user:createItem', 'portal:publisher:publishFeatures'];

export async function verifyArcgisAccount(accessToken, { targetUrl, organizationId }) {
  const response = await fetch(targetUrl + '/sharing/rest/community/self?f=json', {
    headers: { Authorization: 'Bearer ' + accessToken }, redirect: 'error',
  });
  const account = await response.json();
  if (!response.ok || account.error || account.orgId !== organizationId || typeof account.username !== 'string') {
    throw new RequestError(403, 'Authorize an account in the configured ArcGIS Online organization.');
  }
  if (Array.isArray(account.privileges) && account.role !== 'org_admin' &&
      !requiredPrivileges.every((privilege) => account.privileges.includes(privilege))) {
    throw new RequestError(403, 'This account needs privileges to create content and publish hosted feature layers.');
  }
  return account.username;
}

export async function verifyArcgisConnection(env) {
  const token = await accessTokenFor(env, 'arcgis');
  return json({ account: await verifyArcgisAccount(token, await providerConfig(env, 'arcgis')) });
}

export async function arcgisPublicationPlan(env, id) {
  if (typeof id !== 'string' || id.length > 36) throw new RequestError(400, 'Choose a submission.');
  const record = await env.DB.prepare(`SELECT submission.operation, submission.status, submission.layers, destination.organization_name,
    destination.portal_url, destination.arcgis_org_id, destination.folder_id, destination.service_item_id, archive.completed_at
    FROM upload_submissions AS submission JOIN dataset_destinations AS destination USING (organization_key)
    LEFT JOIN dropbox_upload_archives AS archive ON archive.submission_id = submission.id
    WHERE submission.id = ?`).bind(id).first();
  if (!record) throw new RequestError(404, 'This submission is unavailable.');
  if (record.status !== 'ready_to_publish' || !record.completed_at) {
    throw new RequestError(409, 'Complete the Dropbox copy and approval before planning publication.');
  }
  const connected = await providerIsConnected(env, 'arcgis');
  const settings = await providerSummary(env, 'arcgis');
  const boundDestination = Boolean(record.folder_id || record.service_item_id);
  const submittedLayers = new Set(JSON.parse(record.layers).map(({ layer }) => layer));
  const plannedLayers = record.operation === 'overwrite'
    ? uploadLayers.filter(({ key }) => submittedLayers.has(key)) : uploadLayers;
  return json({
    status: 'planned', connected, submissionId: id, operation: record.operation,
    destination: {
      portal: boundDestination ? record.portal_url : settings.targetUrl,
      organizationId: boundDestination ? record.arcgis_org_id : settings.organizationId, folderName: record.organization_name,
      folderId: record.folder_id, serviceItemId: record.service_item_id, sharing: 'public',
    },
    sublayers: plannedLayers.map(({ key, label, geometry }) => ({ key, label, geometry })),
    requiresExistingService: record.operation !== 'initial',
    writeEnabled: false,
  });
}
