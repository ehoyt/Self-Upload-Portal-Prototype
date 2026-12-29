import React, { useEffect, useId, useRef, useState } from 'react';
import { checkSelectedFile, reviewReady, uploadFormats, uploadLayers } from './uploadReview.js';
import './uploadReview.css';

const operationLabels = {
  initial: 'First Upload',
  append: 'Add To Existing Data',
  overwrite: 'Overwrite Selected Layers',
};
const statusLabels = {
  pending_review: 'Submitted For Approval',
  changes_requested: 'Needs Corrections',
  ready_to_publish: 'Ready To Publish',
  published: 'Published',
};

const initialSelection = { format: 'shapefile', status: 'empty', errors: [], warnings: [], accepted: false };

function IssueList({ title, issues, kind }) {
  if (!issues.length) return null;
  return (
    <div className={`upload-review-issues upload-review-${kind}`}>
      <strong>{title}</strong>
      <ul>{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
    </div>
  );
}

function UploadField({ layer, selection, setSelection, validateShapefile, validateSpreadsheet, templateUrl, busy, discardUpload, guided }) {
  const id = useId();
  const request = useRef(null);
  const input = useRef(null);
  const { format, file, draft, status, errors, warnings, accepted } = selection;
  const ready = reviewReady(selection);
  const filename = file?.name ?? draft?.filename;
  const unavailable = busy || status === 'removing' || status === 'checking';
  const config = uploadFormats[format];

  useEffect(() => () => request.current?.abort(), []);

  async function clearSelection(nextFormat) {
    request.current?.abort();
    setSelection({ ...selection, status: 'removing' });
    try {
      if (draft) await discardUpload(draft.id);
      setSelection({ ...initialSelection, format: nextFormat });
      if (nextFormat === format) input.current?.focus();
    } catch (error) {
      setSelection({ ...selection, errors: [error.message || 'The staged file could not be removed.'] });
    }
  }

  function rejectMultipleFiles() {
    request.current?.abort();
    setSelection({ ...initialSelection, format, draft, status: 'reviewed',
      errors: ['Choose one file for this layer.'] });
  }

  async function selectFile(nextFile) {
    request.current?.abort();
    const next = { ...initialSelection, format, file: nextFile, draft };
    if (!nextFile) {
      setSelection(next);
      return;
    }

    const fileProblem = checkSelectedFile(nextFile, format);
    if (fileProblem) {
      setSelection({ ...next, status: 'reviewed', errors: [fileProblem] });
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setSelection({ ...next, status: 'checking' });

    try {
      const validate = format === 'shapefile' ? validateShapefile : validateSpreadsheet;
      const result = await validate({ file: nextFile, layer: layer.key, signal: controller.signal });
      if (!Array.isArray(result.errors) || !Array.isArray(result.warnings)) {
        throw new Error('Invalid validation response');
      }
      if (!controller.signal.aborted) {
        setSelection({ ...next, draft: result.draft ?? draft, file: result.draft ? undefined : nextFile,
          status: 'reviewed', errors: result.errors, warnings: result.warnings });
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setSelection({ ...next, status: 'reviewed',
          errors: error.validationErrors ?? [error.message || 'Validation could not finish. Choose the file again to retry.'],
          warnings: error.validationWarnings ?? [] });
      }
    }
  }

  return (
    <section className="upload-review-card" aria-label={guided ? `${layer.label} File` : undefined} aria-labelledby={guided ? undefined : id + '-title'}>
      {!guided && <header className="upload-review-card-header">
        <h2 id={id + '-title'} className={ready ? 'upload-review-ready' : undefined}>
          {ready && <span className="upload-review-check" aria-hidden="true">✓</span>}
          {layer.label}
        </h2>
        <span>{layer.geometry}</span>
      </header>}
      <fieldset className="upload-review-formats" disabled={unavailable}>
        <legend>File Type</legend>
        {Object.entries(uploadFormats).map(([key, choice]) => (
          <label key={key}>
            <input type="radio" name={id + '-format'} value={key} checked={key === format}
              onChange={() => { if (key !== format) clearSelection(key); }} />
            <span>{choice.label}</span>
          </label>
        ))}
      </fieldset>
      {format === 'spreadsheet' && (
        <a className="upload-review-template" href={templateUrl(layer.key)} download>
          Download {layer.label} Template (.xlsx)
        </a>
      )}
      <label className="upload-review-file-label" htmlFor={id + '-file'}>
        {format === 'shapefile' ? 'Choose one ZIP folder (.zip)' : 'Choose one Excel workbook (.xlsx)'}
      </label>
      <input id={id + '-file'} key={format} ref={input} type="file" accept={config.extension} disabled={unavailable}
        aria-describedby={id + '-report'} aria-invalid={errors.length > 0}
        onChange={(event) => {
          const chosen = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          if (chosen.length > 1) rejectMultipleFiles();
          else if (chosen.length === 1) selectFile(chosen[0]);
        }} />
      {filename && <p className="upload-review-filename">Selected file: {filename}</p>}
      <div id={id + '-report'} className="upload-review-report" aria-live="polite" aria-atomic="true">
        {status === 'checking' && <p>Checking {file.name}…</p>}
        <IssueList title="Fix These Errors" issues={errors} kind="error" />
        <IssueList title="Review These Warnings" issues={warnings} kind="warning" />
        {warnings.length > 0 && errors.length === 0 && (
          <button type="button" className="upload-review-accept"
            disabled={unavailable || accepted} onClick={() => setSelection({ ...selection, accepted: true })}>
            {accepted ? 'Warnings Accepted' : 'OK, Accept Warnings'}
          </button>
        )}
        {ready && <p className="upload-review-ready"><span aria-hidden="true">✓ </span>Ready For Submission · Saved Temporarily</p>}
      </div>
      {(filename || errors.length > 0) && (
        <button type="button" className="upload-review-remove" disabled={unavailable} onClick={() => clearSelection(format)}>Remove File<span className="upload-review-visually-hidden"> For {layer.label}</span></button>
      )}
    </section>
  );
}

const firstUploadLayers = [
  uploadLayers.find(({ key }) => key === 'preserves'),
  ...uploadLayers.filter(({ key }) => key !== 'preserves'),
];

const firstUploadInstructions = {
  preserves: 'Choose the file that shows the boundaries of your preserves. We check this file first so your other map data can be matched to the right preserve.',
  parking_lots: 'Choose the file that shows where visitors can park.',
  POIs: 'Choose the file for points of interest, such as overlooks, picnic areas, or restrooms.',
  trailheads: 'Choose the file that shows where visitors can enter the trail system.',
  trails: 'Choose the file that shows the routes visitors can follow.',
  boardwalks: 'Choose the file that shows the paths along boardwalks.',
};

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'America/New_York' });

function UploadHistory({ history, refresh, busy }) {
  const latest = new Map(history.map((entry) => [entry.layer, entry]));
  return (
    <section className="upload-review-history" aria-labelledby="data-upload-history">
      <div className="portal-review-heading">
        <h2 id="data-upload-history">Data Upload History</h2>
        <button type="button" className="portal-secondary" disabled={busy} onClick={refresh}>Refresh Status</button>
      </div>
      <p className="portal-muted">Most recent submission for each data type (Eastern time).</p>
      <ul className="upload-review-history-list">
        {firstUploadLayers.map(({ key, label }) => {
          const entry = latest.get(key);
          const submitted = entry && new Date(entry.submitted_at.replace(' ', 'T') + 'Z');
          return <li key={key}>
            <strong>{label}</strong>
            {entry ? <span><time dateTime={submitted.toISOString()}>{dateFormat.format(submitted)}</time> · {statusLabels[entry.status]}</span>
              : <span>Never Uploaded</span>}
          </li>;
        })}
      </ul>
    </section>
  );
}

function ReadyFiles({ layers, selections }) {
  return <ul>{layers.map(({ key, label }) => <li key={key}>{label} — {selections[key].draft.filename}</li>)}</ul>;
}

function FirstUploadGuide({ step, goTo, selections, field, selectedLayers, ready, busy, submit, recheckedLayers }) {
  const heading = useRef(null);
  const previousStep = useRef(step);
  const layer = firstUploadLayers[step];
  const preserves = step === 0;
  const selection = layer && selections[layer.key];
  const otherIssues = firstUploadLayers.filter(({ key }) => key !== layer?.key && recheckedLayers.includes(key) &&
    (selections[key]?.errors.length || (selections[key]?.warnings.length && !selections[key].accepted)));
  const canContinue = (selection && reviewReady(selection)) || (!preserves && (!selection || selection.status === 'empty'));
  useEffect(() => {
    if (previousStep.current !== step) heading.current?.focus();
    previousStep.current = step;
  }, [step]);

  return (
    <section className="upload-review-guide" aria-labelledby="first-upload-step-title">
      <p className="upload-review-step-number">Step {step + 1} Of {firstUploadLayers.length + 1}</p>
      <h2 id="first-upload-step-title" ref={heading} tabIndex={-1}>{layer ? `Upload ${layer.label}` : 'Review And Submit'}</h2>
      {layer ? (
        <>
          <p>{firstUploadInstructions[layer.key]} {!preserves && 'If you don’t have this data, select Next to skip this step.'}</p>
          <p>Select the type of file you have. For Excel, download and fill in the template. For a shapefile, upload one ZIP folder with all its parts.</p>
          <p>We’ll check the file when you select it. Fix any errors and accept any warnings before continuing.</p>
          {field(layer, true)}
        </>
      ) : (
        <>
          <p>Check the files below. Use Back if you need to change anything.</p>
          {ready && <ReadyFiles layers={selectedLayers} selections={selections} />}
          <p>When you submit, Adirondack Research will review your files. After approval and publication, the map data will be public.</p>
        </>
      )}
      {otherIssues.length > 0 && <section className="upload-review-summary" aria-label="Issues In Other Files">
        <h3>Issues In Other Files</h3>
        {otherIssues.map(({ key, label }) => (
          <div key={key}>
            <button type="button" className="portal-secondary" disabled={busy}
              onClick={() => goTo(firstUploadLayers.findIndex((item) => item.key === key))}>Review {label}</button>
            <IssueList title="Fix These Errors" issues={selections[key].errors} kind="error" />
            <IssueList title="Review These Warnings" issues={selections[key].warnings} kind="warning" />
          </div>
        ))}
      </section>}
      <div className="upload-review-footer">
        <div className="upload-review-actions">
          {step > 0 && <button type="button" className="portal-secondary" disabled={busy} onClick={() => goTo(step - 1)}>Back</button>}
          {layer ? <button type="button" disabled={busy || !canContinue} onClick={() => goTo(step + 1)}>Next</button>
            : <button type="button" disabled={busy || !ready} onClick={submit}>{busy ? 'Submitting…' : 'Submit First Upload'}</button>}
        </div>
      </div>
    </section>
  );
}

function restoredSelections(drafts) {
  return Object.fromEntries(drafts.map((draft) => [draft.layer, {
    ...initialSelection, draft, warnings: draft.warnings ?? [], status: 'reviewed', format: draft.format === 'xlsx' ? 'spreadsheet' : 'shapefile',
  }]));
}

function ConfirmSubmission({ operation, selection, busy, onClose, onConfirm, error }) {
  const confirm = useRef(null);
  useEffect(() => {
    const dialog = confirm.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const selectedKeys = new Set(selection.map(({ key }) => key));
  const omitted = uploadLayers.filter(({ key }) => !selectedKeys.has(key)).map(({ label }) => label);
  return (
    <dialog ref={confirm} className="upload-review-confirm" aria-labelledby="upload-confirm-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <h2 id="upload-confirm-title">Confirm {operationLabels[operation]}</h2>
      {operation === 'append' && <p>Add the submitted records to their layers. Existing records stay in place. Any submitted records that already exist may be duplicated.</p>}
      {operation === 'overwrite' && (
        <div className="upload-review-overwrite">
          <p><strong>Each replacement file replaces all existing records in its layer.</strong></p>
          {omitted.length > 0 && <p>Existing data will be kept for {omitted.join(', ')}.</p>}
        </div>
      )}
      <ul>{selection.map(({ key, label, file }) => <li key={key}>{label} — {file.filename}</li>)}</ul>
      {error && <p className="portal-message portal-error" role="alert">{error}</p>}
      <div className="upload-review-actions">
        <button type="button" autoFocus className="portal-secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" disabled={busy} onClick={onConfirm}>
          {busy ? 'Submitting…' : operation === 'overwrite' ? 'Confirm Overwrite' : 'Confirm Add'}
        </button>
      </div>
    </dialog>
  );
}

export default function SelfServiceUpload({ validateShapefile, validateSpreadsheet, templateUrl, workflow, submitUpload, discardUpload }) {
  const [selections, setSelections] = useState({});
  const [step, setStep] = useState(0);
  const [showReview, setShowReview] = useState(false);
  const [data, setData] = useState(null);
  const [operation, setOperation] = useState('');
  const [confirmation, setConfirmation] = useState(null);
  const [recheckedLayers, setRecheckedLayers] = useState([]);
  const [workflowError, setWorkflowError] = useState('');
  const [busy, setBusy] = useState(false);
  const firstUploadId = useRef(null);
  const { stage } = data ?? {};
  const firstUpload = stage === 'preserves';
  const pending = stage === 'pending';
  const editing = Object.values(selections).some(({ status }) => status === 'checking' || status === 'removing');
  const selectedLayers = (firstUpload ? firstUploadLayers : uploadLayers)
    .filter(({ key }) => selections[key]?.file || selections[key]?.draft || selections[key]?.errors.length);
  const readyCount = selectedLayers.filter(({ key }) => reviewReady(selections[key])).length;
  const ready = !editing && selectedLayers.length > 0 && readyCount === selectedLayers.length &&
    (!firstUpload || Boolean(selections.preserves && reviewReady(selections.preserves)));

  useEffect(() => {
    let mounted = true;
    workflow().then((result) => {
      if (mounted) {
        setData(result);
        setSelections(restoredSelections(result.drafts ?? []));
      }
    }).catch((error) => { if (mounted) setWorkflowError(error.message); });
    return () => { mounted = false; };
  }, [workflow]);

  useEffect(() => {
    if (!pending || busy) return;
    let active = true;
    let checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const result = await workflow();
        if (active) {
          setData(result);
          setWorkflowError('');
          if (result.stage !== 'pending') setSelections(restoredSelections(result.drafts ?? []));
        }
      } catch (error) {
        if (active) setWorkflowError(error.message);
      } finally {
        checking = false;
      }
    }, 15000);
    return () => { active = false; clearInterval(timer); };
  }, [pending, workflow, busy]);

  function updateSelection(key, selection) {
    setShowReview(false);
    setSelections((current) => ({ ...current, [key]: selection }));
  }

  async function refresh() {
    setBusy(true);
    setWorkflowError('');
    try {
      const result = await workflow();
      setData(result);
      if (stage !== result.stage) {
        setSelections(restoredSelections(result.drafts ?? []));
        setStep(0);
        setShowReview(false);
      }
    } catch (error) {
      setWorkflowError(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(request) {
    if (!ready || !request || busy) return;
    setBusy(true);
    setWorkflowError('');
    setRecheckedLayers([]);
    try {
      const result = await submitUpload(request, selectedLayers.map(({ key }) => ({
        layer: key, id: selections[key].draft.id, acceptedWarnings: selections[key].accepted ? selections[key].draft.warningKey : undefined,
      })));
      setData(result);
      setSelections({});
      setShowReview(false);
      setOperation('');
      setStep(0);
      firstUploadId.current = null;
      setConfirmation(null);
    } catch (error) {
      setWorkflowError(error.message);
      if (error.fileValidation) {
        setRecheckedLayers(Object.keys(error.fileValidation));
        setSelections((current) => {
          const next = { ...current };
          for (const [layer, { errors, warnings, warningKey }] of Object.entries(error.fileValidation)) {
            next[layer] = { ...next[layer], errors, warnings, accepted: false,
              draft: { ...next[layer].draft, warnings, warningKey } };
          }
          return next;
        });
        const firstIssue = firstUploadLayers.findIndex(({ key }) => error.fileValidation[key]);
        if (firstUpload && firstIssue >= 0) setStep(firstIssue);
        setConfirmation(null);
      }
      if (error.fileErrors) {
        setSelections((current) => {
          const next = { ...current };
          for (const [layer, message] of Object.entries(error.fileErrors)) {
            next[layer] = { ...next[layer], draft: undefined, status: 'reviewed', accepted: false, errors: [message] };
          }
          return next;
        });
        const firstError = firstUploadLayers.findIndex(({ key }) => error.fileErrors[key]);
        if (firstUpload && firstError >= 0) setStep(firstError);
        setConfirmation(null);
      }
    } finally {
      setBusy(false);
    }
  }

  function renderField(layer, guided = false) {
    return <UploadField key={layer.key} layer={layer} selection={selections[layer.key] ?? initialSelection}
      setSelection={(selection) => updateSelection(layer.key, selection)} templateUrl={templateUrl}
      validateShapefile={validateShapefile} validateSpreadsheet={validateSpreadsheet} busy={busy}
      discardUpload={discardUpload} guided={guided} />;
  }

  return (
    <main className="upload-review">
      <header className="upload-review-heading">
        <h1>{stage === 'updates' ? 'Data Updates' : stage ? 'First Upload' : 'Upload Map Data'}</h1>
        {firstUpload && <p>Start with your preserve boundaries, then add any other map data you have.</p>}
        {stage === 'updates' && <p>Choose whether to add records or replace the current map data.</p>}
      </header>
      {data && <UploadHistory history={data.history ?? []} refresh={refresh} busy={busy || editing} />}
      {workflowError && !confirmation && <p className="portal-message portal-error" role="alert">{workflowError}</p>}
      {!stage && (workflowError
        ? <button type="button" disabled={busy} onClick={refresh}>Retry Loading Uploads</button>
        : <p role="status">Loading uploads…</p>)}
      {pending && (
        <section className="upload-review-summary" aria-labelledby="first-upload-status">
          <h2 id="first-upload-status">First Upload Submitted</h2>
          <p>Adirondack Research will review your files. This page will switch to Data Updates once your first upload is approved.</p>
        </section>
      )}
      {data?.submissions?.length > 0 && (
        <details className="upload-review-history" open={data.submissions[0].status === 'changes_requested'}>
          <summary>Recent Submission Status</summary>
          <ul>
            {data.submissions.map((entry) => (
              <li key={entry.id}><strong>{operationLabels[entry.operation]}</strong> · {statusLabels[entry.status]}
                {entry.correction_note && <span> · {entry.correction_note}</span>}
                {entry.status === 'ready_to_publish' && <span> · Waiting for the ArcGIS Online connection.</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {firstUpload && <>
        <FirstUploadGuide step={step} goTo={setStep} selections={selections} field={renderField} selectedLayers={selectedLayers}
          ready={ready} busy={busy || editing} recheckedLayers={recheckedLayers} submit={() => {
            firstUploadId.current ??= crypto.randomUUID();
            submit({ id: firstUploadId.current, operation: 'initial' });
          }} />
        <p className="upload-review-publishing-note">The combined limit is 24 MB. Checked files are saved privately for up to seven days while you finish.</p>
      </>}
      {stage === 'updates' && (
        <>
          <fieldset className="upload-review-update-choice" disabled={busy}>
            <legend>Choose An Update Type</legend>
            <label><input type="radio" name="update-operation" checked={operation === 'append'} onChange={() => setOperation('append')} />
              <span><strong>Add To Existing Data</strong>Keep the current data and add the records from your files.</span></label>
            <label><input type="radio" name="update-operation" checked={operation === 'overwrite'} onChange={() => setOperation('overwrite')} />
              <span><strong>{operationLabels.overwrite}</strong>Replace the data in each layer you upload a file for. Keep the existing data in every other layer.</span></label>
          </fieldset>
          <div className="upload-review-grid">{uploadLayers.map((layer) => renderField(layer))}</div>
          <footer className="upload-review-footer">
            <p aria-live="polite">{readyCount} of {selectedLayers.length} selected files ready</p>
            <div className="upload-review-actions">
              <button type="button" disabled={busy || !ready} onClick={() => setShowReview(true)}>Review Selected Files</button>
              <button type="button" disabled={busy || !ready || !operation}
                onClick={() => setConfirmation({ id: crypto.randomUUID(), operation })}>Submit Data Update</button>
            </div>
          </footer>
          <p className="upload-review-publishing-note">Combined upload limit: 24 MB. Validated files are saved privately for seven days before submission. New or changed file layouts also go to an administrator for review.</p>
          {showReview && ready && (
            <section className="upload-review-summary" role="status">
              <h2>Files Ready For Review</h2>
              <ReadyFiles layers={selectedLayers} selections={selections} />
            </section>
          )}
        </>
      )}
      {confirmation && (
        <ConfirmSubmission operation={confirmation.operation}
          selection={selectedLayers.map((layer) => ({ ...layer, file: selections[layer.key].draft }))}
          busy={busy} onClose={() => setConfirmation(null)} onConfirm={() => submit(confirmation)} error={workflowError} />
      )}
    </main>
  );
}
