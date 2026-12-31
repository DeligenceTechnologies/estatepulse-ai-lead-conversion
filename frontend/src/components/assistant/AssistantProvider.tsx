import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { ApiError, messageFor } from '../../lib/api';
import {
  assistantChatApi,
  type AssistantAction,
  type AssistantEvent,
  type AssistantMessage,
  type AssistantStatus,
  type AssistantThreadSummary,
  type Feedback,
  type RefLink,
} from '../../utils/assistantChatApi';
import { useTextReveal } from './textReveal';

/** A tool the assistant ran while answering, shown as a line such as "Searching leads ✓". */
export interface Step {
  id: string;
  label: string;
  ok?: boolean;
}

export interface ChatMessage extends AssistantMessage {
  steps?: Step[];
  /** The reply being written right now. */
  pending?: boolean;
}

/**
 * Whether the assistant can be used here.
 * `off`: switched off on this server or for the office. `no_access`: this user's roles lack assistant.use.
 * `not_in_plan`: the office's plan does not include it.
 */
export type Availability = 'loading' | 'ready' | 'off' | 'not_in_plan' | 'no_access' | 'error';

export const DRAFT_ID = 'draft';

/** What the chat says for a failed request: its own words where the app's general line would mislead. */
export const chatErrorMessage = (e: unknown): string => {
  if (e instanceof ApiError) {
    if (e.code === 'RATE_LIMITED') return 'Too many questions in a minute. Wait a minute, then try again.';
    if (e.code === 'NOT_FOUND') return 'This chat no longer exists. Start a new chat.';
  }
  return messageFor(e);
};

/**
 * The reply that was being written, once the request is over and the saved chat could not replace it:
 * what arrived stays, without the "Thinking…" line; a reply with nothing in it goes.
 */
export const settleDraft = (messages: ChatMessage[]): ChatMessage[] =>
  messages.flatMap((m) => {
    if (m.id !== DRAFT_ID) return [m];
    return m.text || m.actions.length > 0 ? [{ ...m, pending: false }] : [];
  });

/** A question only this browser has (the server never took it): shown while it is being sent. */
const LOCAL_ID = 'local-';

/** Puts a card on the message it belongs to, or on the reply being written when it is new. */
export const upsertAction = (messages: ChatMessage[], action: AssistantAction): ChatMessage[] => {
  const owner = messages.findIndex((m) => m.actions.some((a) => a.id === action.id));
  if (owner === -1) {
    return messages.map((m) => (m.id === DRAFT_ID ? { ...m, actions: [...m.actions, action] } : m));
  }
  return messages.map((m, i) => (i === owner ? { ...m, actions: m.actions.map((a) => (a.id === action.id ? action : a)) } : m));
};

/** Where the open chat is remembered, per user, so a reload or another page shows the same one until "New chat". */
export const chatStoreKey = (userId: string) => `ep_assistant_chat:${userId}`;

/**
 * A chat left alone this long is not picked up again by itself: the next question starts a new
 * chat, and the old one stays under past chats with a link to continue it. A fresh chat keeps
 * the model's input small, and the assistant finds earlier chats on its own when asked about them.
 */
export const IDLE_NEW_CHAT_MS = 8 * 60 * 60 * 1000;

/** The open chat, and when the user last used it (opened it, asked or approved something), in ms. */
export interface RememberedChat {
  id: string;
  at: number;
}

/** A chat the user had open before it was left idle, offered on the empty chat. */
export interface LastChat {
  id: string;
  title: string | null;
}

/** Browser storage can be off or full; the chat then simply is not remembered across reloads. */
export const readRememberedChat = (key: string | null): RememberedChat | null => {
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    // Until December 2026 only the id was kept; its last use then comes from the chat itself.
    if (!raw.startsWith('{')) return { id: raw, at: 0 };
    const saved = JSON.parse(raw) as Partial<RememberedChat>;
    return typeof saved.id === 'string' ? { id: saved.id, at: Number(saved.at) || 0 } : null;
  } catch {
    return null;
  }
};

export const rememberChat = (key: string | null, chat: RememberedChat | null): void => {
  if (!key) return;
  try {
    if (chat) localStorage.setItem(key, JSON.stringify(chat));
    else localStorage.removeItem(key);
  } catch {
    /* not remembered, nothing else breaks */
  }
};

/** Whether a chat last used at `lastUsed` (ms) has been left long enough that the next question starts a new one. */
export const leftIdle = (lastUsed: number, now: number = Date.now()): boolean => now - lastUsed > IDLE_NEW_CHAT_MS;

/** When a remembered chat was last used: the later of the user's last use here and its last message. */
export const lastUsedAt = (remembered: RememberedChat, lastMessageAt: string): number => Math.max(remembered.at, Date.parse(lastMessageAt) || 0);

export const availabilityOf = (status: AssistantStatus | null): Availability =>
  !status ? 'loading' : !status.enabled ? 'off' : status.allowed === false ? 'no_access' : !status.included ? 'not_in_plan' : 'ready';

const draft = (): ChatMessage => ({
  id: DRAFT_ID,
  role: 'assistant',
  text: '',
  createdAt: new Date().toISOString(),
  actions: [],
  steps: [],
  pending: true,
});

export interface AssistantContextValue {
  availability: Availability;
  status: AssistantStatus | null;
  /** This month's allowance is used up; asking is disabled until the 1st. Never for an office on its own AI key. */
  overBudget: boolean;
  /** A question the server never took (no connection, too many at once): goes back into the box so it is not lost. */
  unsent: { text: string; n: number } | null;
  /** Reads the on/off switches and this month's use again, after a change in Settings. */
  refreshStatus: () => void;
  threads: AssistantThreadSummary[];
  threadId: string | null;
  messages: ChatMessage[];
  /**
   * A chat is on its way: one picked from a list or a link, or the chat remembered from last time.
   * Its messages are not here yet, so the chat shows a loader, not the new-chat screen.
   */
  loadingChat: boolean;
  /** Links for the leads this chat's answers name, by ref ("L1"). */
  refs: Record<string, RefLink>;
  busy: boolean;
  error: string | null;
  /** `screen` names the page the question was asked from, so "these leads" means something. */
  send: (text: string, screen?: string) => void;
  /** `count`: what the user typed to approve a bulk card above 10 leads. */
  decide: (actionId: string, decision: 'confirm' | 'reject', count?: number) => void;
  /** A thumbs up or down on an answer (null takes it back); false when it could not be saved. */
  rate: (messageId: string, feedback: Feedback | null) => Promise<boolean>;
  /** False when the chat could not be opened (deleted, or not this user's): the new-chat screen shows, with why. */
  openThread: (id: string) => Promise<boolean>;
  newChat: () => void;
  /** False when it was not deleted (a change is still running in it): the chat stays, with why. */
  removeThread: (id: string) => Promise<boolean>;
  stop: () => void;
  dismissError: () => void;
  /** The chat panel on every page but the home page; the header button and the corner icon both open it. */
  dockOpen: boolean;
  setDockOpen: React.Dispatch<React.SetStateAction<boolean>>;
  /** The lead open on screen right now, sent with each question so "this lead" means it. */
  openLead: OpenLead | null;
  setOpenLead: (lead: OpenLead | null) => void;
  /** The chat that was open before it was left idle and a new one started, until the user moves on. */
  lastChat: LastChat | null;
  resumeLastChat: () => void;
}

export interface OpenLead {
  id: string;
  name: string;
}

const noop = () => undefined;
const OFF: AssistantContextValue = {
  availability: 'off',
  status: null,
  overBudget: false,
  unsent: null,
  refreshStatus: noop,
  threads: [],
  threadId: null,
  messages: [],
  loadingChat: false,
  refs: {},
  busy: false,
  error: null,
  send: noop,
  decide: noop,
  rate: async () => false,
  openThread: async () => false,
  newChat: noop,
  removeThread: async () => false,
  stop: noop,
  dismissError: noop,
  dockOpen: false,
  setDockOpen: noop,
  openLead: null,
  setOpenLead: noop,
  lastChat: null,
  resumeLastChat: noop,
};

const AssistantContext = createContext<AssistantContextValue | null>(null);

/** Outside the provider (a signed-out page, a test) the assistant is simply off. */
export const useAssistant = (): AssistantContextValue => useContext(AssistantContext) ?? OFF;

/**
 * Tells the assistant which lead is open on screen while the calling component is mounted, so "text
 * this lead" or "pause this lead" needs no name. Pass null until the lead has loaded.
 */
export const useAssistantOpenLead = (lead: OpenLead | null): void => {
  const { setOpenLead } = useAssistant();
  const id = lead?.id ?? null;
  const name = lead?.name ?? null;
  useEffect(() => {
    if (!id || !name) return;
    setOpenLead({ id, name });
    return () => setOpenLead(null);
  }, [id, name, setOpenLead]);
};

/**
 * One conversation for the whole signed-in app. The home page and the bar at the top of every
 * other page read and write the same chat, so a question asked from the Leads page carries on,
 * word for word, when "Continue in full chat" opens it on the home page.
 */
export const AssistantProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const storeKey = user?.id ? chatStoreKey(user.id) : null;
  // Read once, before the effect below starts writing the (still empty) current chat.
  const [restore] = useState(() => readRememberedChat(storeKey));
  const [dockOpen, setDockOpen] = useState(false);
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [threads, setThreads] = useState<AssistantThreadSummary[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [refs, setRefs] = useState<Record<string, RefLink>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsent, setUnsent] = useState<{ text: string; n: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const threadRef = useRef<string | null>(null);
  threadRef.current = threadId;
  const [openLead, setOpenLead] = useState<OpenLead | null>(null);
  const openLeadRef = useRef<OpenLead | null>(null);
  openLeadRef.current = openLead;
  const [lastChat, setLastChat] = useState<LastChat | null>(null);
  // When the user last used the open chat (ms), for starting a new one after IDLE_NEW_CHAT_MS.
  const usedAt = useRef(0);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const threadsRef = useRef<AssistantThreadSummary[]>([]);
  threadsRef.current = threads;
  const messagesRef = useRef<ChatMessage[]>([]);
  messagesRef.current = messages;
  // The chat being opened (openThread), until its messages arrive.
  const [opening, setOpening] = useState<string | null>(null);
  // The remembered chat is being fetched. Opening another chat or starting a new one cancels it.
  const [restoring, setRestoring] = useState(() => restore !== null);
  const restorePending = useRef(restore !== null);

  const availability: Availability = statusFailed ? 'error' : availabilityOf(status);
  const ready = availability === 'ready';
  const loadingChat = ready && messages.length === 0 && (opening !== null || (restoring && threadId === null));
  // An office on its own AI key is not held to the allowance: the server answers it, so the box stays open.
  const overBudget = status !== null && status.ownKey !== true && status.usage.usedMicros >= status.usage.budgetMicros;

  const loadThreads = useCallback(() => {
    assistantChatApi.threads().then(setThreads).catch(() => setThreads([]));
  }, []);

  const loadStatus = useCallback(() => {
    assistantChatApi
      .status()
      .then((s) => {
        setStatus(s);
        setStatusFailed(false);
      })
      .catch(() => setStatusFailed(true));
  }, []);

  useEffect(loadStatus, [loadStatus]);
  useEffect(() => {
    if (ready) loadThreads();
  }, [ready, loadThreads]);
  useEffect(() => () => abort.current?.abort(), []);

  // The open chat is the same on every page and after a reload, until the user starts a new one.
  const remember = useCallback((id: string | null) => rememberChat(storeKey, id ? { id, at: usedAt.current } : null), [storeKey]);
  useEffect(() => remember(threadId), [remember, threadId]);

  // Reopen the remembered chat, unless a page (the home page's ?chat=) already opened one, or the
  // chat was left idle: then the user starts fresh, with a link to continue it.
  useEffect(() => {
    if (!ready || !restore) return;
    const { id } = restore;
    assistantChatApi
      .thread(id)
      .then((view) => {
        if (threadRef.current || !restorePending.current) return;
        const lastUsed = lastUsedAt(restore, view.thread.lastMessageAt);
        if (leftIdle(lastUsed)) {
          setLastChat({ id, title: view.thread.title });
          return;
        }
        usedAt.current = lastUsed;
        setThreadId(id);
        threadRef.current = id;
        setMessages(view.messages);
        setRefs(view.refs ?? {});
      })
      // Deleted, or another user's on a shared browser: start fresh without an error.
      .catch(() => undefined)
      .finally(() => {
        restorePending.current = false;
        setRestoring(false);
      });
  }, [ready, restore]);

  const reload = useCallback(async (id: string) => {
    const view = await assistantChatApi.thread(id);
    if (threadRef.current !== id) return;
    setMessages(view.messages);
    setRefs(view.refs ?? {});
  }, []);

  // The reply's words come out a few at a time (textReveal.ts), not in the bursts they arrive in.
  const appendToDraft = useCallback((text: string) => {
    setMessages((ms) => ms.map((m) => (m.id === DRAFT_ID ? { ...m, text: m.text + text } : m)));
  }, []);
  const reveal = useTextReveal(appendToDraft);

  const onEvent = useCallback((event: AssistantEvent) => {
    switch (event.type) {
      case 'thread':
        setThreadId(event.threadId);
        threadRef.current = event.threadId;
        break;
      case 'text':
        reveal.push(event.text);
        break;
      case 'refs':
        setRefs((r) => ({ ...r, ...event.refs }));
        break;
      case 'tool.started':
        // Words written before a step or a card show in full first, so they keep their order.
        reveal.flush();
        setMessages((ms) =>
          ms.map((m) => (m.id === DRAFT_ID ? { ...m, steps: [...(m.steps ?? []), { id: event.toolUseId, label: event.label }] } : m)),
        );
        break;
      case 'tool.finished':
        setMessages((ms) =>
          ms.map((m) =>
            m.id === DRAFT_ID ? { ...m, steps: (m.steps ?? []).map((s) => (s.id === event.toolUseId ? { ...s, ok: event.ok } : s)) } : m,
          ),
        );
        break;
      case 'action':
        reveal.flush();
        setMessages((ms) => upsertAction(ms, event.action));
        break;
      case 'error':
        reveal.flush();
        setError(event.message);
        break;
      case 'done':
        break;
    }
  }, [reveal]);

  const run = useCallback(
    async (start: (signal: AbortSignal) => Promise<void>, question?: string) => {
      abort.current?.abort();
      reveal.reset();
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);
      setError(null);
      usedAt.current = Date.now();
      // The request failed before the server took the question: it goes back into the box.
      let refused = false;
      try {
        await start(controller.signal);
      } catch (e) {
        if (!controller.signal.aborted) {
          setError(chatErrorMessage(e));
          refused = question !== undefined;
        }
      } finally {
        if (abort.current === controller) {
          // The last words finish appearing before the saved chat replaces the draft.
          await reveal.finish();
          if (abort.current !== controller) return;
          setBusy(false);
          const id = threadRef.current;
          usedAt.current = Date.now();
          remember(id);
          // The saved chat is the truth: it replaces the streamed draft with what the server stored.
          const reloaded = id ? await reload(id).then(() => true, () => false) : false;
          if (abort.current !== controller) return;
          // No saved chat to show (a new chat that never started, or the reload failed): the reply
          // being written must not sit there as "Thinking…" for ever.
          if (!reloaded) setMessages((ms) => settleDraft(ms));
          if (refused && question) {
            setMessages((ms) => ms.filter((m) => !m.id.startsWith(LOCAL_ID)));
            setUnsent((u) => ({ text: question, n: (u?.n ?? 0) + 1 }));
          }
          loadThreads();
          loadStatus();
        }
      }
    },
    [reload, loadThreads, loadStatus, remember, reveal],
  );

  /** The chat title for the "continue" link: from the list, else the first question. */
  const titleOf = useCallback(
    (id: string): string | null =>
      threadsRef.current.find((t) => t.id === id)?.title ?? messagesRef.current.find((m) => m.role === 'user')?.text.slice(0, 80) ?? null,
    [],
  );

  const send = useCallback(
    (text: string, screen?: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy || !ready || overBudget) return;
      const question: ChatMessage = { id: `${LOCAL_ID}${Date.now()}`, role: 'user', text: trimmed, createdAt: new Date().toISOString(), actions: [] };
      const idle = threadRef.current !== null && usedAt.current > 0 && leftIdle(usedAt.current);
      // A question asked before the remembered chat arrived starts a new chat; the old one must not replace it.
      restorePending.current = false;
      setRestoring(false);
      if (idle) {
        // Left open past the idle time with no return to the tab noticed (a laptop that slept): this question starts a new chat.
        setLastChat({ id: threadRef.current!, title: titleOf(threadRef.current!) });
        threadRef.current = null;
        setThreadId(null);
        setRefs({});
        setMessages([question, draft()]);
      } else {
        setLastChat(null);
        setMessages((ms) => [...ms.filter((m) => m.id !== DRAFT_ID), question, draft()]);
      }
      const leadId = openLeadRef.current?.id;
      void run((signal) => assistantChatApi.send({ threadId: threadRef.current ?? undefined, text: trimmed, screen, leadId }, onEvent, signal), trimmed);
    },
    [busy, ready, overBudget, run, onEvent, titleOf],
  );

  const decide = useCallback(
    (actionId: string, decision: 'confirm' | 'reject', count?: number) => {
      if (busy) return;
      setMessages((ms) => [...ms.filter((m) => m.id !== DRAFT_ID), draft()]);
      void run((signal) =>
        decision === 'confirm' ? assistantChatApi.confirm(actionId, onEvent, signal, count) : assistantChatApi.reject(actionId, onEvent, signal),
      );
    },
    [busy, run, onEvent],
  );

  // Shown at once; put back if the server refuses.
  const rate = useCallback(async (messageId: string, feedback: Feedback | null) => {
    let before: Feedback | undefined;
    setMessages((ms) =>
      ms.map((m) => {
        if (m.id !== messageId) return m;
        before = m.feedback;
        return { ...m, feedback: feedback ?? undefined };
      }),
    );
    try {
      await assistantChatApi.rate(messageId, feedback);
      return true;
    } catch (e) {
      setMessages((ms) => ms.map((m) => (m.id === messageId ? { ...m, feedback: before } : m)));
      setError(chatErrorMessage(e));
      return false;
    }
  }, []);

  const openThread = useCallback(
    async (id: string): Promise<boolean> => {
      if (threadRef.current === id) return true;
      // Stops reading the current stream only; a turn still running on the server finishes and is saved.
      abort.current?.abort();
      restorePending.current = false;
      setRestoring(false);
      setOpening(id);
      reveal.reset();
      setBusy(false);
      setError(null);
      setLastChat(null);
      // Opening a chat is using it: an old one picked from the list stays open.
      usedAt.current = Date.now();
      setThreadId(id);
      threadRef.current = id;
      setMessages([]);
      setRefs({});
      const failed = await reload(id).then(
        () => null,
        (e: unknown) => e,
      );
      // Another chat opened meanwhile keeps its own loader.
      setOpening((current) => (current === id ? null : current));
      if (failed === null) return true;
      // Deleted, or not this user's: no chat stays open under a dead id, so the next question starts a new one.
      if (threadRef.current === id) {
        setThreadId(null);
        threadRef.current = null;
        setError(chatErrorMessage(failed));
      }
      return false;
    },
    [reload, reveal],
  );

  const newChat = useCallback(() => {
    abort.current?.abort();
    restorePending.current = false;
    setRestoring(false);
    setOpening(null);
    reveal.reset();
    setBusy(false);
    setError(null);
    setLastChat(null);
    setThreadId(null);
    threadRef.current = null;
    setMessages([]);
    setRefs({});
  }, [reveal]);

  const resumeLastChat = useCallback(() => {
    if (lastChat) void openThread(lastChat.id);
  }, [lastChat, openThread]);

  // Back at the tab after the chat was left idle: start a new one, with a link to continue the old.
  useEffect(() => {
    const check = () => {
      const id = threadRef.current;
      if (document.visibilityState !== 'visible' || !id || busyRef.current || usedAt.current === 0 || !leftIdle(usedAt.current)) return;
      const title = titleOf(id);
      newChat();
      setLastChat({ id, title });
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [newChat, titleOf]);

  const removeThread = useCallback(
    async (id: string): Promise<boolean> => {
      const failed = await assistantChatApi.removeThread(id).then(
        () => null,
        (e: unknown) => e,
      );
      loadThreads();
      if (failed !== null) {
        // Not deleted (a change to several leads is still running in it): the chat stays open, with why.
        setError(chatErrorMessage(failed));
        return false;
      }
      if (threadRef.current === id) newChat();
      return true;
    },
    [newChat, loadThreads],
  );

  // Closing the stream alone does not stop the server: a turn finishes and is saved even if the
  // browser goes away. Stop tells the server, then stops reading.
  const stop = useCallback(() => {
    const id = threadRef.current;
    if (id) void assistantChatApi.stop(id).catch(() => undefined);
    abort.current?.abort();
    // What had arrived stays on screen.
    reveal.flush();
    setBusy(false);
    setMessages((ms) => ms.map((m) => (m.id === DRAFT_ID ? { ...m, pending: false } : m)));
  }, [reveal]);

  const value = useMemo<AssistantContextValue>(
    () => ({
      availability,
      status,
      overBudget,
      unsent,
      refreshStatus: loadStatus,
      threads,
      threadId,
      messages,
      loadingChat,
      refs,
      busy,
      error,
      send,
      decide,
      rate,
      openThread,
      newChat,
      removeThread,
      stop,
      dismissError: () => setError(null),
      dockOpen,
      setDockOpen,
      openLead,
      setOpenLead,
      lastChat,
      resumeLastChat,
    }),
    [
      availability,
      status,
      overBudget,
      unsent,
      loadStatus,
      threads,
      threadId,
      messages,
      loadingChat,
      refs,
      busy,
      error,
      send,
      decide,
      rate,
      openThread,
      newChat,
      removeThread,
      stop,
      dockOpen,
      openLead,
      lastChat,
      resumeLastChat,
    ],
  );

  return <AssistantContext.Provider value={value}>{children}</AssistantContext.Provider>;
};
