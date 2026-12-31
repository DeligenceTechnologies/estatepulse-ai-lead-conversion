import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Ban, Bot, Loader2, MessageSquare, MessagesSquare, Search, SearchX, UserRound, Users } from 'lucide-react';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { friendly, messageFor } from '../../lib/api';
import { useLiveEvents } from '../../lib/liveEvents';
import { useLiveQuery } from '../../lib/useLiveQuery';
import { handBackChat, takeOverChat, takeOverPreview } from '../../utils/chatTakeoverApi';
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
import { ChatComposer } from '../conversations/ChatComposer';
import { Button } from '../common/Button';
import { EmptyState, type EmptyStatePoint } from '../common/EmptyState';
import { useApp } from '../../context/AppContext';
import { canOpenView } from '../../lib/access';
import { ConfirmDialog } from '../common/ConfirmDialog';

/** Threads per page of the list. */
const PAGE_SIZE = 50;

/**
 * Chat History: every SMS thread the person may see. The server decides which: the whole office with
 * conversation.view_all (or lead.view_all), otherwise only the leads assigned to them.
 *
 * On a lead assigned to them, conversation.takeover lets them take the chat over from the AI and
 * text the lead from here: the AI stops answering and every automated call and text to the lead
 * stops. Handing it back lets the AI answer again; automated outreach stays off.
 *
 * /conversations?lead=<id> opens that lead's thread.
 */

const TEMP_STYLES: Record<string, string> = {
  hot: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  warm: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  cold: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
};

export const ConversationsView: React.FC = () => {
  const { user, can, access } = useAuth();
  const { setActiveView } = useApp();
  const wholeOffice = can('conversation.view_all') || can('lead.view_all');
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  // Applied separately from `q` so the list is not refetched on every keystroke.
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('lead'));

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

  // A text in or out, a takeover or a reassignment: refetch the list, and the open thread if it is the one.
  useLiveEvents(
    useCallback(
      (e) => {
        if (e.type !== 'conversation.updated' && e.type !== 'lead.assigned') return;
        threadsQuery.invalidate();
        if (e.type === 'conversation.updated' && e.leadId === selectedId) messagesQuery.invalidate();
      },
      [threadsQuery, messagesQuery, selectedId],
    ),
  );

  /** Loaded, and nothing came back. */
  const empty = threadsQuery.data !== null && threads.length === 0;
  /** No thread at all (not a search that matched none): the page explains itself. */
  const noThreads = empty && !search;
  const emptyPoints: EmptyStatePoint[] = [
    { icon: <MessagesSquare />, title: 'Every message', text: 'What was sent, what the lead replied, and when.' },
    ...(can('conversation.takeover')
      ? [{ icon: <UserRound />, title: 'Take over', text: 'On a lead assigned to you, take the chat over from the AI and text them yourself.' }]
      : []),
    { icon: <Ban />, title: 'Opt-outs', text: 'A lead who asks to stop is marked, and nothing more is sent to them.' },
  ];

  const current = threads.find((t) => t.id === selectedId) ?? null;
  // Only the person the lead is assigned to may take its chat over (the server checks the same).
  const canTakeOver = Boolean(current && user && can('conversation.takeover') && current.assignedToId === user.id);
  const mine = Boolean(current?.takenOver && current.takenOver.byId === user?.id);

  const [switching, setSwitching] = useState(false);
  /** The lead whose takeover waits in the Confirm / Cancel popup. */
  const [askingTakeover, setAskingTakeover] = useState<string | null>(null);

  /** Hands back at once; taking over is asked first, because it texts the lead and stops all outreach. */
  const toggleTakeover = async () => {
    if (!current || switching) return;
    if (!mine) {
      setAskingTakeover(current.leadId);
      return;
    }
    setSwitching(true);
    try {
      await handBackChat(current.leadId);
      toast.success('The AI is answering this lead again.');
      threadsQuery.refresh();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSwitching(false);
    }
  };

  /** Runs from the popup, which shows a failure itself. */
  const takeOver = async (leadId: string) => {
    setSwitching(true);
    try {
      await takeOverChat(leadId);
      toast.success('You are now texting this lead. The AI and automated outreach are off.');
      threadsQuery.refresh();
      // Taking over may have texted the lead the office's greeting.
      messagesQuery.refresh();
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Chat History</h2>
          <p className="text-xs text-slate-400">
            {wholeOffice
              ? 'Every SMS thread — what we sent, what came back, and who asked us to stop.'
              : "Text threads of the leads assigned to you, including the AI's chat before you got them."}
          </p>
        </div>
      </div>

      {threadsQuery.stale && (
        <div className="flex items-center gap-2 text-xs text-amber-300 bg-amber-950/40 border border-amber-800/40 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5" />
          Showing the last good result — the most recent refresh failed.
        </div>
      )}

      {noThreads ? (
        <EmptyState
          icon={<MessageSquare />}
          title="No text conversations yet"
          points={emptyPoints}
          action={
            canOpenView('leads', access) && (
              <Button variant="secondary" onClick={() => setActiveView('leads')} icon={<Users />}>
                Go to Leads
              </Button>
            )
          }
        >
          {wholeOffice
            ? 'When the AI texts a lead, or a lead texts your office, the thread shows up here.'
            : 'Text threads of the leads assigned to you show up here, including what the AI said before the lead came to you.'}
        </EmptyState>
      ) : (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Threads */}
        <div className={`${empty ? 'lg:col-span-12' : 'lg:col-span-4'} bg-slate-900/90 border border-slate-800 rounded-2xl p-4 space-y-3 shadow-xl`}>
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
                <EmptyState
                  variant="inline"
                  icon={<SearchX />}
                  title={`No conversations match "${search}"`}
                  action={
                    <Button variant="secondary" size="sm" onClick={() => setQ('')}>
                      Clear search
                    </Button>
                  }
                >
                  Check the spelling, or search by the lead's phone number instead.
                </EmptyState>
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
                        {t.takenOver.byId === user?.id ? 'you' : 'agent'}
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
              {(canTakeOver || mine) && (
                <Button
                  variant={mine ? 'outline' : 'primary'}
                  onClick={() => void toggleTakeover()}
                  loading={switching}
                  icon={mine ? <Bot /> : <UserRound />}
                >
                  {mine ? 'Hand back to AI' : 'Take over chat'}
                </Button>
              )}
            </div>

            {mine ? (
              <div className="mx-5 mt-4 flex items-start gap-2 text-xs text-emerald-300 bg-emerald-950/40 border border-emerald-800/40 rounded-lg px-3 py-2">
                <UserRound className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>You are texting this lead. The AI does not answer them, and no automated call or text goes out.</span>
              </div>
            ) : current.takenOver && (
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

            {mine && !current.dncStatus && (
              <ChatComposer
                key={current.leadId}
                leadId={current.leadId}
                onSent={() => {
                  messagesQuery.refresh();
                  threadsQuery.refresh();
                }}
              />
            )}
          </div>
        ) : (
          // Nothing matched: the list takes the full width and says so; there is no thread to open.
          !empty && <div className="lg:col-span-8" />
        )}
      </div>
      )}
      {askingTakeover && (
        <TakeoverConfirm
          leadId={askingTakeover}
          onConfirm={() => takeOver(askingTakeover)}
          onClose={() => setAskingTakeover(null)}
        />
      )}
    </div>
  );
};

/**
 * "Take over this chat?" with what really happens: the text the lead gets right away (the
 * office's greeting, asked of the server so it is the exact words), and that outreach stays off.
 */
const TakeoverConfirm: React.FC<{ leadId: string; onConfirm: () => Promise<unknown>; onClose: () => void }> = ({ leadId, onConfirm, onClose }) => {
  /** loading, then the greeting (null: nothing is sent), or unknown when the preview failed. */
  const [preview, setPreview] = useState<{ state: 'loading' } | { state: 'known'; greeting: string | null } | { state: 'unknown' }>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    takeOverPreview(leadId)
      .then((r) => live && setPreview({ state: 'known', greeting: r.greeting }))
      // Not knowing the words must not block the takeover: it only says a text may go out.
      .catch(() => live && setPreview({ state: 'unknown' }));
    return () => {
      live = false;
    };
  }, [leadId]);

  return (
    <ConfirmDialog
      title="Take over this chat?"
      icon={<UserRound className="w-4 h-4 text-brand-400 mt-0.5 shrink-0" />}
      confirmLabel="Take over"
      onConfirm={onConfirm}
      onCancel={onClose}
      onDone={onClose}
    >
      <p>The AI stops answering this lead, and all automated calls and texts to them stop.</p>
      {preview.state === 'loading' ? (
        <p className="flex items-center gap-1.5 text-slate-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking what the lead will be told…
        </p>
      ) : preview.state === 'unknown' ? (
        <p className="text-slate-400">Your office may text the lead a short greeting from you when you take over.</p>
      ) : preview.greeting ? (
        <div>
          <p className="font-semibold text-slate-200">This text goes to the lead right away, from you:</p>
          <p className="mt-1 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5 text-slate-200 whitespace-pre-wrap">{preview.greeting}</p>
        </div>
      ) : (
        <p className="text-slate-400">No text is sent to the lead when you take over.</p>
      )}
      <p className="text-slate-400">
        If you hand the chat back later, the AI answers their texts again, but automated calls, texts and follow-ups stay off.
      </p>
    </ConfirmDialog>
  );
};
