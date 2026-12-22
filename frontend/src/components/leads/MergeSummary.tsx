import React from 'react';

interface Person {
  name: string;
  phone?: string | null;
  email?: string | null;
}

/**
 * What a merge will do, for the merge confirm popup: who is kept, who is folded into it, and
 * what happens to each one's history and details. `keep` is null when it is the lead already open
 * ("this lead").
 */
export const MergeSummary: React.FC<{ keep: Person | null; remove: Person; undoHint: string }> = ({ keep, remove, undoHint }) => {
  const contact = (p: Person) => [p.phone, p.email].filter(Boolean).join(' · ') || 'No phone or email';
  // The bullets point at the boxes, not at names: two duplicates usually have the same name.
  const kept = keep ? 'the lead you keep' : 'this lead';
  return (
    <>
      <div className="rounded-xl border border-slate-800 divide-y divide-slate-800">
        <div className="px-3 py-2">
          <div className="text-2xs font-semibold text-emerald-300">Keep</div>
          <div className="text-sm font-semibold text-white truncate">{keep?.name ?? 'This lead'}</div>
          {keep && <div className="text-2xs text-slate-400 truncate">{contact(keep)}</div>}
        </div>
        <div className="px-3 py-2">
          <div className="text-2xs font-semibold text-slate-400">Merge into it</div>
          <div className="text-sm font-semibold text-white truncate">{remove.name}</div>
          <div className="text-2xs text-slate-400 truncate">{contact(remove)}</div>
        </div>
      </div>
      <ul className="list-disc pl-4 space-y-1 text-slate-300">
        <li>Texts, calls, meetings and sources move from the lead below to {kept}.</li>
        <li>Details on {kept} stay. Only its empty ones are filled in from the lead below; nothing is overwritten.</li>
        <li>The lead below leaves your leads list.</li>
        <li>{undoHint}</li>
      </ul>
    </>
  );
};

/** What "Not the same person" does, for its confirm popup. `other` names the other lead when one lead is already open. */
export const NotSameSummary: React.FC<{ other?: string }> = ({ other }) => (
  <ul className="list-disc pl-4 space-y-1 text-slate-300">
    <li>{other ? `${other} and this lead stay` : 'Both leads stay'} as two separate leads. Nothing is merged, moved or deleted.</li>
    <li>This pair moves to “Not duplicates” on the Duplicates page and is not suggested again.</li>
    <li>The “Possible duplicate” warning comes off each lead, unless that lead has another pair still to review.</li>
    <li>This cannot be undone.</li>
  </ul>
);
