import React, { useEffect, useId, useState } from 'react';
import fieldsByLayer from '../shared/layerFields.json';
import { uploadLayers } from './components/SelfServiceUpload/uploadReview.js';

const ruleKey = ({ field, kind }) => field + ':' + kind;

function valueForInput(type, value) {
  return type === 'choices' ? (value ?? []).join('\n') : value ?? '';
}

function initialValue(type) {
  return type === 'type' ? 'text' : type === 'limit' ? 35 : '';
}

function RuleForm({ rule, fields, types, existing, save, create = false }) {
  const id = useId();
  const [field, setField] = useState(rule?.field ?? fields[0].key);
  const [kind, setKind] = useState(rule?.kind ?? '');
  const type = types.find((item) => item.key === kind)?.input;
  const [value, setValue] = useState(() => valueForInput(type, rule?.value));
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [severity, setSeverity] = useState(rule?.severity ?? 'error');
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const available = types.filter((entry) => !existing.some((item) => item.field === field && item.kind === entry.key));

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const input = type === 'choices' ? String(value).split('\n').map((line) => line.trim()).filter(Boolean)
        : (type === 'number' || type === 'limit') ? Number(value) : type ? value : null;
      await save({ field, kind, value: input, enabled, severity, create });
    } catch (error) {
      setNotice({ error: error.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="portal-form portal-rule-form" onSubmit={submit}>
      {create && <>
        <label htmlFor={id + '-field'}>Target Field</label>
        <select id={id + '-field'} value={field} disabled={busy} onChange={(event) => {
          setField(event.target.value);
          setKind('');
          setValue('');
        }}>
          {fields.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </select>
        <label htmlFor={id + '-kind'}>Rule Type</label>
        <select id={id + '-kind'} value={kind} required disabled={busy} onChange={(event) => {
          const next = event.target.value;
          setKind(next);
          setValue(initialValue(types.find((item) => item.key === next)?.input));
        }}>
          <option value="">Choose A Rule</option>
          {available.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </select>
      </>}
      {type && <>
        <label htmlFor={id + '-value'}>{type === 'choices' ? 'Allowed Values' : type === 'limit' ? 'Character Limit'
          : type === 'type' ? 'Expected Type' : type === 'text' ? 'Forbidden Text' : 'Number'}</label>
        {type === 'choices' ? <>
          <textarea id={id + '-value'} rows="4" required value={value} disabled={busy}
            onChange={(event) => setValue(event.target.value)} aria-describedby={id + '-choice-hint'} />
          <p id={id + '-choice-hint'} className="portal-muted">Enter one allowed value per line.</p>
        </> : type === 'type' ? (
          <select id={id + '-value'} value={value} disabled={busy} onChange={(event) => setValue(event.target.value)}>
            <option value="text">Text</option><option value="number">Number</option><option value="boolean">True Or False</option>
          </select>
        ) : (
          <input id={id + '-value'} type={type === 'text' ? 'text' : 'number'} value={value} required disabled={busy}
            maxLength={type === 'text' ? 64 : undefined} min={type === 'limit' ? 1 : undefined}
            max={type === 'limit' ? 10000 : undefined} step={type === 'limit' ? 1 : 'any'}
            onChange={(event) => setValue(event.target.value)} />
        )}
      </>}
      <label htmlFor={id + '-severity'}>If The Rule Fails</label>
      <select id={id + '-severity'} value={severity} disabled={busy} onChange={(event) => setSeverity(event.target.value)}>
        <option value="error">Block Approval Or Submission</option>
        <option value="warning">Warn And Require Acknowledgment</option>
      </select>
      <label className="portal-rule-toggle">
        <input type="checkbox" checked={enabled} disabled={busy} onChange={(event) => setEnabled(event.target.checked)} /> Enable Rule
      </label>
      <button disabled={busy || !kind}>{create ? 'Add Rule' : 'Save Rule'}</button>
      {notice?.message && <p role="status" className="portal-message">{notice.message}</p>}
      {notice?.error && <p role="alert" className="portal-message portal-error">{notice.error}</p>}
    </form>
  );
}

export function ValidationControls({ api }) {
  const [catalog, setCatalog] = useState(null);
  const [layer, setLayer] = useState('preserves');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState('');
  const fields = fieldsByLayer[layer];
  const rules = catalog?.rules[layer] ?? [];

  async function load() {
    try {
      setCatalog(await api('admin/validation-rules'));
      setError('');
    } catch (fault) {
      setError(fault.message);
    }
  }

  useEffect(() => { load(); }, []);

  async function save(rule) {
    await api('admin/validation-rules', { layer, ...rule });
    await load();
    setMessage('Rule saved.');
    if (rule.create) setAdding(false);
  }

  return (
    <section className="portal-card portal-validation-controls">
      <div className="portal-review-heading">
        <h2>Validation Controls</h2>
        {catalog && <button type="button" className="portal-secondary" aria-expanded={adding} onClick={() => setAdding(!adding)}>
          {adding ? 'Close Rule Form' : 'Add A Rule'}
        </button>}
      </div>
      {error && <p role="alert" className="portal-message portal-error">{error}</p>}
      {message && <p role="status" className="portal-message">{message}</p>}
      {!catalog && <p role="status">{error ? <button type="button" onClick={load}>Retry Loading Rules</button> : 'Loading rules…'}</p>}
      {catalog && <>
        <div className="portal-form portal-rule-layer">
          <label htmlFor="validation-layer">Layer</label>
          <select id="validation-layer" value={layer} onChange={(event) => { setLayer(event.target.value); setMessage(''); }}>
            {uploadLayers.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        {adding && <section className="portal-rule-add">
          <h3>Add A Rule</h3>
          <RuleForm key={layer} fields={fields} types={catalog.types} existing={rules} save={save} create />
        </section>}
        <h3>Field Rules</h3>
        <div className="portal-rule-list">
          {fields.map(({ key, label }) => (
            <details className="portal-review-item" key={layer + key}>
              <summary><strong>{label}</strong><span>{rules.filter((rule) => rule.field === key && rule.enabled).length} active</span></summary>
              {rules.filter((rule) => rule.field === key).map((rule) => (
                <details className="portal-rule-entry" key={ruleKey(rule)}>
                  <summary>{catalog.types.find(({ key: kind }) => kind === rule.kind)?.label}
                    <span>{rule.enabled ? rule.severity === 'error' ? 'Blocks On Failure' : 'Warns On Failure' : 'Disabled'}</span>
                  </summary>
                  <RuleForm key={JSON.stringify(rule)} rule={rule} fields={fields} types={catalog.types} existing={rules} save={save} />
                </details>
              ))}
            </details>
          ))}
        </div>
        <details className="portal-review-item">
          <summary><strong>System And Workflow Checks</strong></summary>
          <dl className="portal-destination">
            {catalog.system.map(([name, explanation]) => <div key={name}><dt>{name}</dt><dd>{explanation}</dd></div>)}
          </dl>
        </details>
        <p className="portal-muted">Coordinate reprojection, cross-layer spatial relationships, and checks against existing ArcGIS Online records are publishing-stage work.</p>
      </>}
    </section>
  );
}
