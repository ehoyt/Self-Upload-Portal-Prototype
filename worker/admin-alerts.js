import { RequestError, json, validEmail } from './http.js';

const dashboardUrl = 'https://omlt-map-data-upload.adkres-3890.chatgpt.site/';

export function adminEmail(env) {
  const email = (env.OMLT_ADMIN_ALERT_EMAIL || env.OMLT_INITIAL_ADMIN_EMAIL || '').trim();
  return validEmail(email) ? email : '';
}

async function sendAlert(env, id) {
  if (!env.RESEND_API_KEY || !env.OMLT_MAIL_FROM) return 'setup_required';
  const alert = await env.DB.prepare(`SELECT recipient, sent_at, organization_name, operation
    , archive.submission_id AS archive_id, archive.completed_at
    FROM admin_upload_alerts JOIN upload_submissions ON upload_submissions.id = admin_upload_alerts.submission_id
    JOIN dataset_destinations USING (organization_key)
    LEFT JOIN dropbox_upload_archives AS archive ON archive.submission_id = upload_submissions.id
    WHERE admin_upload_alerts.submission_id = ?`).bind(id).first();
  if (!alert) return 'unavailable';
  if (alert.archive_id && !alert.completed_at) return 'waiting_archive';
  if (alert.sent_at) return 'sent';

  // Limit concurrent attempts and retain Resend's idempotency key on retries.
  const attempt = await env.DB.prepare(`UPDATE admin_upload_alerts SET attempted_at = CURRENT_TIMESTAMP
    WHERE submission_id = ? AND sent_at IS NULL AND (attempted_at IS NULL OR attempted_at < datetime('now', '-1 minute'))`)
    .bind(id).run();
  if (!attempt.meta.changes) return 'pending';

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'omlt-upload-ready/' + id,
      },
      body: JSON.stringify({
        from: env.OMLT_MAIL_FROM,
        to: [alert.recipient],
        subject: 'OMLT Data Ready For Review',
        text: [
          'All selected files for ' + alert.organization_name + ' passed the upload checks and have been submitted.',
          'Open Admin Dashboard → Upload Approvals to see the batch.',
          dashboardUrl,
          'Submission ID: ' + id,
        ].join('\n\n'),
      }),
    });
    if (!response.ok) {
      console.error('Administrator email provider returned status', response.status);
      return 'pending';
    }
    const details = await response.json();
    if (typeof details.id !== 'string' || !details.id) return 'pending';
    await env.DB.prepare('UPDATE admin_upload_alerts SET provider_id = ?, sent_at = CURRENT_TIMESTAMP WHERE submission_id = ?')
      .bind(details.id, id).run();
    return 'sent';
  } catch {
    console.error('Administrator email delivery could not be confirmed.');
    return 'pending';
  }
}

export function notifyAdmin(env, ctx, id) {
  if (env.RESEND_API_KEY && env.OMLT_MAIL_FROM) {
    const delivery = sendAlert(env, id).catch((error) => console.error(error));
    if (ctx?.waitUntil) ctx.waitUntil(delivery);
    return delivery;
  }
}

export async function retryAdminAlert(env, body) {
  if (typeof body.id !== 'string' || body.id.length > 36) throw new RequestError(400, 'Choose a submission.');
  const result = await sendAlert(env, body.id);
  if (result === 'setup_required') throw new RequestError(409, 'Connect an email sender before sending administrator alerts.');
  if (result === 'waiting_archive') throw new RequestError(409, 'Copy the files to Dropbox before sending the administrator alert.');
  if (result === 'unavailable') throw new RequestError(404, 'This submission does not have a queued administrator alert.');
  return json({ message: result === 'sent' ? 'Administrator email sent.' : 'The email is still pending. Try again in a minute.' });
}
