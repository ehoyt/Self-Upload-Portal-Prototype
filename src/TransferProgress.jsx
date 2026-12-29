import React, { useEffect, useRef, useState } from 'react';

const copyDuration = 2000;
const publishDuration = 3000;

function TransferStep({ title, value, waiting, simulated }) {
  const status = value === 100 ? simulated ? 'Simulated Copy Complete' : 'Files Copied'
    : waiting ? 'Waiting For Dropbox' : 'Simulating Copy';

  return (
    <li className="portal-transfer-step">
      <div><strong>{title}</strong><span>{status} · {value}%</span></div>
      <progress value={value} max={100} aria-label={title} />
    </li>
  );
}

export function TransferProgress({ organization, dropboxArchived, onBack }) {
  const [elapsed, setElapsed] = useState(0);
  const heading = useRef(null);
  const copyTime = dropboxArchived ? 0 : copyDuration;
  const complete = elapsed >= copyTime + publishDuration;
  const copied = elapsed >= copyTime;

  useEffect(() => {
    heading.current?.focus();
    const started = performance.now();
    const end = copyTime + publishDuration;
    const timer = setInterval(() => {
      const duration = performance.now() - started;
      setElapsed(Math.min(duration, end));
      if (duration >= end) clearInterval(timer);
    }, 100);
    return () => clearInterval(timer);
  }, [copyTime]);

  return (
    <main className="portal-login portal-transfer">
      <section className="portal-card" aria-labelledby="transfer-title">
        <h1 id="transfer-title" ref={heading} tabIndex={-1}>Upload Transfer Progress</h1>
        <p className="portal-muted">{organization} · Upload approved</p>
        <p className="portal-muted">Simulated steps leave files in temporary storage and do not change external data.</p>
        <ol className="portal-transfer-steps">
          <TransferStep title="Copy Files To Dropbox" value={copied ? 100 : Math.floor(100 * elapsed / copyTime)}
            simulated={!dropboxArchived} />
          <TransferStep title="Copy GIS Data To ArcGIS Online" value={Math.floor(100 * Math.max(0, elapsed - copyTime) / publishDuration)}
            waiting={!copied} simulated />
        </ol>
        <p className="portal-message" role="status">{complete ? 'Transfer simulation complete.'
          : copied ? 'Simulating the GIS data copy to ArcGIS Online.' : 'Simulating the file copy to Dropbox.'}</p>
        <button type="button" className="portal-secondary" onClick={onBack}>Back To Upload Approvals</button>
      </section>
    </main>
  );
}
