import React, { useEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { messageFor } from '../../../lib/api';
import { GooglePickerError, pickGoogleFile, type PickedFile } from '../../../lib/googlePicker';
import { integrationsApi } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';

/**
 * "Choose from Google Drive": opens Google's file picker on a connected account and reports the file.
 * Shared by the Google Sheets and Google Forms setup.
 */
export const GoogleFileChooser: React.FC<{
  connectionId: string;
  /** "Google Sheet", "Google Form". */
  what: string;
  /** The file chosen now, or null. */
  fileName: string | null;
  hint: string;
  /** The chosen file is being read. */
  loading: boolean;
  disabled: boolean;
  onPick: (file: PickedFile) => void;
  onError: (message: string | null) => void;
}> = ({ connectionId, what, fileName, hint, loading, disabled, onPick, onError }) => {
  const [opening, setOpening] = useState(false);
  // Leaving the setup screen closes the picker, and an answer that arrives later changes nothing.
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const choose = async () => {
    const mine = new AbortController();
    abort.current = mine;
    setOpening(true);
    onError(null);
    try {
      const file = await pickGoogleFile(await integrationsApi.googlePicker(connectionId), `Choose a ${what}`, mine.signal);
      if (file && !mine.signal.aborted) onPick(file);
    } catch (e) {
      if (!mine.signal.aborted) onError(e instanceof GooglePickerError ? e.message : messageFor(e));
    } finally {
      if (!mine.signal.aborted) setOpening(false);
    }
  };

  return (
    <div>
      <div className="block text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1">{what}</div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div
          className={`flex-1 min-w-0 truncate bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs ${fileName ? 'text-white' : 'text-slate-500'}`}
          title={fileName ?? undefined}
        >
          {fileName ?? 'Nothing chosen yet'}
        </div>
        <Button size="sm" variant={fileName ? 'ghost' : 'primary'} icon={<FolderOpen />} onClick={() => void choose()} loading={opening || loading} disabled={disabled}>
          Choose from Google Drive
        </Button>
      </div>
      <div className="mt-1 text-2xs text-slate-500">{hint}</div>
    </div>
  );
};
