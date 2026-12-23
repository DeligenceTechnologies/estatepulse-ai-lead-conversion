import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { getSenderReadiness, type SenderBlock } from '../../utils/sequencesApi';
import { pathForView } from '../../context/AppContext';

/**
 * Why the AI cannot call or text anyone right now (no Telnyx account, no number, a key Telnyx refused,
 * the office on hold); null when texts can go. Read from the same check every sender asks
 * (GET /v1/sequences/readiness). Null too when it cannot be read: the server holds the steps anyway,
 * so a failed read never blocks a choice.
 */
export function useNoSendLine(enabled = true): SenderBlock | null {
  const [block, setBlock] = useState<SenderBlock | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    getSenderReadiness()
      .then((r) => live && setBlock(r.sms))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [enabled]);
  return block;
}

/** The line under a "call now" choice the office cannot honour yet, in plain words, with where to fix it. */
export function noSendLineText(block: SenderBlock): string {
  if (block.code === 'org_on_hold') return `Texts and AI calls are on hold: ${block.reason.replace(/^Waiting: /, '')}.`;
  if (block.code === 'key_rejected') return 'Telnyx refused your API key, so the AI can’t call or text anyone yet. Save a working key in';
  if (block.code === 'no_assistant') return 'Your AI caller is not set up yet, so it can’t call or text anyone. Set it up in';
  return 'No phone number is connected yet, so the AI can’t call or text anyone. Connect one in';
}

export const SendLineNote: React.FC<{ block: SenderBlock; after?: string; onNavigate?: () => void }> = ({ block, after, onNavigate }) => {
  const text = noSendLineText(block);
  const linked = block.code !== 'org_on_hold';
  return (
    <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-2xs text-amber-100">
      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
      <span>
        {text}
        {linked && (
          <>
            {' '}
            <Link to={pathForView('ai_settings')} className="underline underline-offset-2" onClick={onNavigate}>
              Call Assistant
            </Link>
            .
          </>
        )}
        {after ? ` ${after}` : ''}
      </span>
    </div>
  );
};

/** The note, only when nothing can be sent: for a dialog that reads the state only while it is open. */
export const SendLineNoteIfBlocked: React.FC<{ after?: string; onNavigate?: () => void }> = ({ after, onNavigate }) => {
  const block = useNoSendLine();
  return block ? <SendLineNote block={block} after={after} onNavigate={onNavigate} /> : null;
};
