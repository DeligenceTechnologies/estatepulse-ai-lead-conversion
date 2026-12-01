import React, { useState } from 'react';
import { Brain, Undo2 } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { assistantChatApi } from '../../utils/assistantChatApi';

type State = 'saved' | 'removing' | 'removed';

/**
 * Under an answer that saved something to the user's memory: what was saved, and an Undo. The save
 * happened at once (the user asked for it), so Undo is how a wrong one is taken back on the spot;
 * everything else is on the Memory tab.
 */
export const MemorySaved: React.FC<{ items: { id: string; text: string }[] }> = ({ items }) => (
  <ul aria-label="Saved to your memory" className="space-y-1">
    {items.map((item) => (
      <Saved key={item.id} item={item} />
    ))}
  </ul>
);

const Saved: React.FC<{ item: { id: string; text: string } }> = ({ item }) => {
  const [state, setState] = useState<State>('saved');
  const [error, setError] = useState<string | null>(null);

  const undo = async () => {
    setState('removing');
    setError(null);
    try {
      await assistantChatApi.removeMemory(item.id);
      setState('removed');
    } catch (e) {
      setState('saved');
      setError(messageFor(e));
    }
  };

  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-slate-400">
      <Brain className="h-3 w-3 shrink-0 text-emerald-400" aria-hidden />
      {state === 'removed' ? (
        <span>Removed from your memory.</span>
      ) : (
        <>
          <span className="min-w-0">
            Saved to your memory: <span className="text-slate-300">{`“${item.text}”`}</span>
          </span>
          <button
            type="button"
            onClick={() => void undo()}
            disabled={state === 'removing'}
            className="cursor-pointer inline-flex items-center gap-1 font-semibold text-slate-300 hover:text-emerald-300 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Undo2 className="h-3 w-3" aria-hidden />
            Undo
          </button>
        </>
      )}
      {error && (
        <span role="alert" className="text-rose-300">
          {error}
        </span>
      )}
    </li>
  );
};
