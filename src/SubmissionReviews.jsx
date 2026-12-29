import React, { useEffect, useState } from 'react';
import fieldsByLayer from '../shared/layerFields.json';
import { uploadLayers } from './components/SelfServiceUpload/uploadReview.js';

const layerLabels = Object.fromEntries(uploadLayers.map(({ key, label }) => [key, label]));
export const operationLabels = {
  initial: 'First Upload',
  append: 'Add To Existing Data',
  overwrite: 'Overwrite Selected Layers',
};
export const statusLabels = {
  pending_review: 'Pending Approval',
  changes_requested: 'Needs Corrections',
  ready_to_publish: 'Ready To Publish',
  published: 'Published',
};

function Review({ submission, act, validate, requiresDropboxCopy }) {
  const [mapping, setMapping] = useState(() => Object.fromEntries(submission.layers.map((layer) => [
    layer.layer, Object.fromEntries(layer.mapping),
  ])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [reports, setReports] = useState({});
  const [acceptedWarnings, setAcceptedWarnings] = useState({});
  const pending = submission.status === 'pending_review';
  const copied = submission.dropbox_status === 'complete';
  const dropboxReady = copied || !requiresDropboxCopy;
  const totalSources = submission.layers.length;
  const validatedSources = submission.layers.filter(({ layer }) => {
    const report = reports[layer];
    return report && report.errors.length === 0 &&
      (!report.warningKey || acceptedWarnings[layer] === report.warningKey);
  }).length;
  const allValidated = totalSources > 0 && validatedSources === totalSources;
  const canApprove = pending && allValidated && dropboxReady && !busy;

  const pairs = (layer) => Object.entries(mapping[layer]).filter(([, target]) => target);

  async function testLayer(layer) {
    setBusy(true);
    setError('');
    try {
      const report = await validate({ id: submission.id, layer, mapping: pairs(layer) });
      setReports((current) => ({ ...current, [layer]: report }));
      setAcceptedWarnings((current) => ({ ...current, [layer]: undefined }));
    } catch (fault) {
      setReports((current) => ({ ...current, [layer]: { rows: 0, errors: [{ message: fault.message }], warnings: [] } }));
      setAcceptedWarnings((current) => ({ ...current, [layer]: undefined }));
    } finally {
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    const action = event.nativeEvent.submitter?.value || 'approve';
    if (action === 'approve' && !canApprove) return;
    setBusy(true);
    setError('');
    try {
      const mappings = Object.fromEntries(Object.keys(mapping).map((key) => [key, pairs(key)]));
      const payload = action === 'corrections' ? { id: submission.id, note }
        : action === 'notify' || action === 'dropbox' ? { id: submission.id } : { id: submission.id, mappings, acceptedWarnings };
      await act(action, payload, submission);
    } catch (fault) {
      setError(fault.message);
      if (fault.validationReports) {
        setReports((current) => ({ ...current, ...fault.validationReports }));
        setAcceptedWarnings((current) => Object.fromEntries(Object.entries(current)
          .filter(([layer]) => !Object.hasOwn(fault.validationReports, layer))));
      }
    } finally {
      setBusy(false);
    }
  }

  const formId = 'upload-approval-' + submission.id;
  const approvalStatusId = formId + '-status';
  return (
    <article className="portal-review-item">
      <div className="portal-review-request-header">
        <div>
          <strong>{operationLabels[submission.operation]}</strong>
          <span className="portal-muted"> · {statusLabels[submission.status]}</span>
        </div>
        {pending && (
          <button type="submit" value="approve" form={formId} disabled={!canApprove} aria-describedby={approvalStatusId}>
            Approve Upload
          </button>
        )}
      </div>
      {pending && (
        <div id={approvalStatusId} className="portal-muted" role="status">
          <strong>{validatedSources} of {totalSources} data sources ready.</strong>{' '}
          {allValidated
            ? dropboxReady ? 'This upload is ready to approve.' : 'Validation is complete. Copy the files to Dropbox to enable approval.'
            : 'Approval is available once all data sources pass validation. Resolve errors and accept any warnings.'}
        </div>
      )}
      {error && <p role="alert" className="portal-message portal-error">{error}</p>}
      <details className="portal-review-details">
        <summary>Field Mappings And Files</summary>
        <form id={formId} onSubmit={submit}>
        <dl className="portal-destination">
          <div><dt>ArcGIS Online Organization</dt><dd>{submission.portal_url}</dd></div>
          <div><dt>Destination Folder</dt><dd>{submission.organization_name}{submission.folder_id && ' · ' + submission.folder_id}</dd></div>
          <div><dt>Hosted Feature Service</dt><dd>{submission.service_item_id ?? 'Public Service With Six Sublayers'}</dd></div>
          <div><dt>Notification Email</dt><dd>{submission.notification_email}</dd></div>
          {submission.dropbox_status && <div><dt>Dropbox Copy</dt>
            <dd>{copied ? 'Complete' : !requiresDropboxCopy ? 'Simulation After Approval'
              : submission.dropbox_status === 'failed' ? 'Copy Failed' : 'Pending Copy'}</dd>
          </div>}
          {submission.admin_alert_status && <div><dt>Administrator Email</dt>
            <dd>{submission.admin_alert_status === 'sent' ? 'Sent' : 'Pending Delivery'}</dd>
          </div>}
        </dl>
        {submission.dropbox_error && <p role="alert" className="portal-message portal-error">{submission.dropbox_error}</p>}
        {requiresDropboxCopy && submission.dropbox_status && !copied &&
          <button value="dropbox" className="portal-secondary" disabled={busy}>Copy Files To Dropbox</button>}
        {submission.admin_alert_status === 'pending' && submission.dropbox_status === 'complete' && <button value="notify" className="portal-secondary" disabled={busy}>
          Retry Administrator Email
        </button>}
        {submission.review_reason && <p className="portal-muted">{submission.review_reason}</p>}
        {submission.layers.map((layer) => (
          <fieldset key={layer.layer} className="portal-map-fields" disabled={busy}>
            <legend>{layerLabels[layer.layer]}</legend>
            <p className="portal-muted">{layer.dropbox_url
              ? <a className="portal-dropbox-link" href={layer.dropbox_url} target="_blank" rel="noopener noreferrer">{layer.filename} · Open In Dropbox</a>
              : layer.filename}</p>
            <div className="portal-field-map">
              {layer.fields.map((field) => (
                <label key={field.name}>
                  <span>{field.name} <small>{field.type}</small></span>
                  <select disabled={!pending} value={Object.hasOwn(mapping[layer.layer], field.name) ? mapping[layer.layer][field.name] : ''} onChange={(event) => {
                    const target = event.target.value;
                    setMapping((current) => ({ ...current, [layer.layer]: { ...current[layer.layer], [field.name]: target } }));
                    setReports((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== layer.layer)));
                    setAcceptedWarnings((current) => ({ ...current, [layer.layer]: undefined }));
                  }}>
                    <option value="">Do Not Map</option>
                    {fieldsByLayer[layer.layer].map(({ key, label }) => (
                      <option key={key} value={key}>{label}</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <button type="button" className="portal-secondary portal-validate-mapping" onClick={() => testLayer(layer.layer)}>
              Validate {layerLabels[layer.layer]}
            </button>
            {reports[layer.layer] && <MappingReport report={reports[layer.layer]} pending={pending}
              accepted={acceptedWarnings[layer.layer] === reports[layer.layer].warningKey}
              acknowledge={(checked) => setAcceptedWarnings((current) => ({
                ...current, [layer.layer]: checked ? reports[layer.layer].warningKey : undefined,
              }))} />}
          </fieldset>
        ))}
        {submission.correction_note && <p className="portal-muted">{submission.correction_note}</p>}
        {pending && (
          <>
            <div className="portal-form">
              <label htmlFor={'note-' + submission.id}>Correction Note</label>
              <textarea id={'note-' + submission.id} value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} disabled={busy} />
              <button value="corrections" className="portal-secondary" disabled={busy || !note.trim()}>Request Corrections</button>
            </div>
          </>
        )}
        </form>
      </details>
    </article>
  );
}

function MappingReport({ report, pending, accepted, acknowledge }) {
  const groups = [
    { label: 'Errors', issues: report.errors, style: 'portal-error' },
    { label: 'Warnings', issues: report.warnings, style: 'portal-validation-warning' },
  ];
  return (
    <div className="portal-validation-report" aria-live="polite">
      {report.errors.length === 0 && report.warnings.length === 0 &&
        <p className="portal-message">Validation passed. {report.rows} {report.rows === 1 ? 'record' : 'records'} checked.</p>}
      {groups.map(({ label, issues, style }) => issues.length > 0 && (
        <div className={'portal-message ' + style} key={label}>
          <strong>{label}</strong>
          <ul>{issues.map(({ message, count, row }, index) => (
            <li key={index}>{message}{row ? ` ${count} affected. First issue at row or record ${row}.` : ''}</li>
          ))}</ul>
        </div>
      ))}
      {pending && report.warningKey && report.errors.length === 0 && <label>
        <input type="checkbox" checked={accepted} onChange={(event) => acknowledge(event.target.checked)} /> Accept These Warnings
      </label>}
    </div>
  );
}

export function SubmissionReviews({ api, onRefresh, onApprove }) {
  const [review, setReview] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function refresh() {
    try {
      setReview(await api('admin/submissions'));
      onRefresh?.();
      setError('');
    } catch (fault) {
      setError(fault.message);
    }
  }

  useEffect(() => { refresh(); }, []);

  async function act(action, payload, submission) {
    const result = await api('admin/submissions/' + action, payload);
    if (action === 'approve') {
      onApprove({ submission, dropboxArchived: result.dropboxArchived });
      onRefresh?.();
      return;
    }
    setMessage(result.message);
    await refresh();
  }

  const organizations = new Map();
  for (const submission of review?.submissions ?? []) {
    const key = submission.organization_key;
    if (!organizations.has(key)) organizations.set(key, []);
    organizations.get(key).push(submission);
  }

  return (
    <section className="portal-card portal-reviews">
      <div className="portal-review-heading">
        <h2>Upload Approvals</h2>
        <button type="button" className="portal-secondary" onClick={refresh}>Refresh Uploads</button>
      </div>
      <p className="portal-muted">Review field mappings for first uploads and updates with new or changed schemas.</p>
      {error && <p role="alert" className="portal-message portal-error">{error}</p>}
      {message && <p role="status" className="portal-message">{message}</p>}
      {organizations.size ? [...organizations].map(([key, submissions]) => (
        <section className="portal-review-organization" key={key}>
          <h3>{submissions[0].organization_display_name ?? submissions[0].organization_name}</h3>
          {submissions.map((submission) => <Review key={submission.id + submission.status} submission={submission}
            requiresDropboxCopy={review.requiresDropboxCopy} act={act} validate={(payload) => api('admin/submissions/validate', payload)} />)}
        </section>
      )) : <p className="portal-muted">{review ? 'No uploads have been submitted.' : error ? '' : 'Loading uploads…'}</p>}

    </section>
  );
}
