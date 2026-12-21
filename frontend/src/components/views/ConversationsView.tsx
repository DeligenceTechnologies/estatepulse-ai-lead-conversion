import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Ban, Search, UserRound } from 'lucide-react';
import { friendly } from '../../lib/api';
import { useLiveQuery } from '../../lib/useLiveQuery';
import {
  listMessages,
  pageConversations,
  type ConversationRow,
  type MessageRow,
} from '../../utils/historyApi';
import type { Paginated } from '../../utils/usersApi';
import { formatDateTime } from '../../lib/datetime';
import { ListPager } from '../common/ListPager';
import { LoadError } from '../common/LoadError';
import { MessageThread } from '../conversations/MessageThread';
import { PageLoader } from '../common/PageLoader';

/** Threads per page of the list. */
const PAGE_SIZE = 50;

/**
 * SMS history for the office.
 *
 * Read-only, and deliberately so. The previous version of this screen had a
 * compose box, a "take over" button and an automation toggle, all of which
 * wrote to localStorage and none of which sent anything — the backend has no
 * agent-send endpoint, and inventing one is a different piece of work from
 * showing the history. A composer that silently does nothing is worse than no
 * composer.
 *
 * What IS real: every outbound message the engine and the nurture runner sent,
 * every inbound reply, delivery state, and whether the lead has opted out.
 */

const TEMP_STYLES: Record<string, string> = {
  hot: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  warm: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  cold: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
};

export const ConversationsView: React.FC = () => {
  const [q, setQ] = useState('');
  // Applied separately from `q` so the list is not refetched on every keystroke.
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 350);
    return () => clearTimeout(t);
  }, [q]);

  // A page belongs to the search it was picked under: a new search starts again
  // from the first page, in the same render (no extra fetch of the old page).
  const [paging, setPaging] = useState({ search, page: 1 });
  const page = paging.search === search ? paging.page : 1;
  const setPage = (next: number) => setPaging({ search, page: next });

  // Searched and paged on the server, so every thread is reachable, not just the newest few hundred.
  const fetchThreads = useCallback(
    () => friendly(pageConversations({ page, limit: PAGE_SIZE, q: search || undefined })),
    [page, search],
  );
  const threadsQuery = useLiveQuery<Paginated<ConversationRow>>(fetchThreads, { refreshKey: `${page}|${search}` });
  const threads = threadsQuery.data?.data ?? [];
  const meta = threadsQuery.data?.meta ?? null;
  // Failed with nothing to show: the error stands in for the list.
  const failed = threadsQuery.data === null && threadsQuery.error !== null;

  // A page past the end (threads matched fewer while it was open) steps back to the last one.
  useEffect(() => {
    if (meta && meta.count === 0 && meta.page > 1 && meta.total > 0) setPage(Math.max(1, meta.totalPages));
  }, [meta]);

  const fetchMessages = useCallback(
    () => (selectedId ? friendly(listMessages(selectedId)) : Promise.resolve([])),
    [selectedId],
  );
  const messagesQuery = useLiveQuery<MessageRow[]>(fetchMessages, { refreshKey: selectedId });

  useEffect(() => {
    if (threads.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !threads.some((t) => t.id === selectedId)) setSelectedId(threads[0].id);
  }, [threads, selectedId]);

  const current = threads.find((t) => t.id === selectedId) ?? null;

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Conversations</h2>
          <p className="text-xs text-slate-400">
            Every SMS thread — what we sent, what came back, and who asked us to stop.
          </p>
        </div>
      </div>

      {threadsQuery.stale && (
        <div className="flex items-center gap-2 text-xs text-amber-300 bg-amber-950/40 border border-amber-800/40 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5" />
          Showing the last good result — the most recent refresh failed.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Threads */}
        <div className="lg:col-span-4 bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3 shadow-xl">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name or number"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-2 py-1.5 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-emerald-600"
            />
          </div>

          <div className="space-y-2 max-h-[580px] overflow-y-auto custom-scrollbar pr-1">
            {failed ? (
              <LoadError
                title="Couldn't load conversations"
                message={threadsQuery.error ?? ''}
                onRetry={threadsQuery.refresh}
                retrying={threadsQuery.refreshing}
              />
            ) : (
              threads.length === 0 &&
              (threadsQuery.data === null ? (
                <PageLoader size="sm" label="Loading conversations" />
              ) : (
                <div className="text-xs text-slate-500 py-8 text-center">{search ? 'No threads match.' : 'No SMS threads yet.'}</div>
              ))
            )}

            {threads.map((t) => (
              <div
                key={t.id}
                onClick={() => setSelectedId(t.id)}
                className={`p-3 rounded-xl border transition-all cursor-pointer space-y-1.5 ${
                  t.id === selectedId
                    ? 'bg-slate-800/90 border-emerald-500/60'
                    : 'bg-slate-950/60 border-slate-800/80 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-xs text-white truncate">{t.leadName}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {t.takenOver && (
                      <span
                        title={`${t.takenOver.byName} is texting this lead; the AI is off`}
                        className="text-2xs uppercase font-bold px-1.5 rounded border bg-emerald-500/20 text-emerald-300 border-emerald-500/40 flex items-center gap-0.5"
                      >
                        <UserRound className="w-2.5 h-2.5" />
                        agent
                      </span>
                    )}
                    {t.dncStatus && (
                      <span
                        title="Opted out"
                        className="text-2xs uppercase font-bold px-1.5 rounded border bg-rose-500/20 text-rose-300 border-rose-500/40 flex items-center gap-0.5"
                      >
                        <Ban className="w-2.5 h-2.5" />
                        stop
                      </span>
                    )}
                    {t.temperature && (
                      <span
                        className={`text-2xs uppercase font-bold px-1.5 rounded border ${
                          TEMP_STYLES[t.temperature] ?? 'bg-slate-800 text-slate-400 border-slate-700'
                        }`}
                      >
                        {t.temperature}
                      </span>
                    )}
                  </div>
                </div>

                <p className="text-xs text-slate-400 truncate">
                  {t.lastMessageDirection === 'inbound' && (
                    <span className="text-emerald-400 font-semibold">↩ </span>
                  )}
                  {t.lastMessageBody ?? 'No messages yet'}
                </p>

                <div className="flex items-center justify-between text-2xs text-slate-500">
                  <span className="font-mono">{t.leadPhone ?? '—'}</span>
                  <span>
                    {t.lastMessageAt
                      ? formatDateTime(t.lastMessageAt, {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : ''}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {meta && (
            <ListPager
              meta={meta}
              onPageChange={setPage}
              disabled={threadsQuery.data === null}
              labels={{ previous: 'Newer threads', next: 'Older threads' }}
            />
          )}
        </div>

        {/* Thread */}
        {current ? (
          <div className="lg:col-span-8 bg-slate-900/90 border border-slate-800 rounded-2xl shadow-xl flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 p-5 border-b border-slate-800">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-white">{current.leadName}</h3>
                  <span className="text-xs font-mono text-cyan-400">{current.leadPhone}</span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  {current.messageCount} message{current.messageCount === 1 ? '' : 's'}
                  {current.hasInboundReply && <> • the lead has replied</>}
                </p>
              </div>
              {/* <button
                onClick={() => setSelectedLeadId(current.leadId)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 transition-colors cursor-pointer"
              >
                View Lead Dossier
              </button> */}
            </div>

            {current.takenOver && (
              <div className="mx-5 mt-4 flex items-start gap-2 text-xs text-emerald-300 bg-emerald-950/40 border border-emerald-800/40 rounded-lg px-3 py-2">
                <UserRound className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  {current.takenOver.byName} took over this chat on {formatDateTime(current.takenOver.at, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}.
                  The AI does not answer this lead, and no automated call or text goes out.
                </span>
              </div>
            )}

            {current.dncStatus && (
              <div className="mx-5 mt-4 flex items-start gap-2 text-xs text-rose-300 bg-rose-950/40 border border-rose-800/40 rounded-lg px-3 py-2">
                <Ban className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  This lead has opted out. Every scheduled step was canceled and nothing further
                  will be sent without explicit re-consent.
                </span>
              </div>
            )}

            {messagesQuery.data === null && messagesQuery.error ? (
              <div className="p-5">
                <LoadError
                  title="Couldn't load this thread"
                  message={messagesQuery.error}
                  onRetry={messagesQuery.refresh}
                  retrying={messagesQuery.refreshing}
                />
              </div>
            ) : (
              <MessageThread
                messages={messagesQuery.data}
                className="p-5 max-h-[520px] overflow-y-auto custom-scrollbar"
              />
            )}
          </div>
        ) : (
          <div className="lg:col-span-8 flex items-center justify-center p-12 text-xs text-slate-500">
            {failed ? '' : 'Select a conversation.'}
          </div>
        )}
      </div>
    </div>
  );
};
