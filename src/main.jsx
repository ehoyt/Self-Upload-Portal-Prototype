import React from 'react';
import { createRoot } from 'react-dom/client';
import SelfServiceUpload from './components/SelfServiceUpload/SelfServiceUpload.jsx';
import { AccessPortal } from './AccessPortal.jsx';
import { checkFileContents } from './components/SelfServiceUpload/fileFormats.js';

async function validateFileStructure({ file, layer, signal }, format, stageUpload) {
  const error = await checkFileContents(file, format);
  if (error) return { errors: [error], warnings: [] };
  signal.throwIfAborted();
  const { draft } = await stageUpload({ file, layer, signal });
  return { draft, errors: [], warnings: draft.warnings ?? [] };
}

function Upload({ workflow, submitUpload, stageUpload, discardUpload }) {
  return <SelfServiceUpload
    workflow={workflow}
    submitUpload={submitUpload}
    discardUpload={discardUpload}
    templateUrl={(layer) => `/templates/${layer}.xlsx`}
    validateShapefile={(selection) => validateFileStructure(selection, 'shapefile', stageUpload)}
    validateSpreadsheet={(selection) => validateFileStructure(selection, 'spreadsheet', stageUpload)}
  />;
}

createRoot(document.getElementById('root')).render(<AccessPortal Upload={Upload} />);
