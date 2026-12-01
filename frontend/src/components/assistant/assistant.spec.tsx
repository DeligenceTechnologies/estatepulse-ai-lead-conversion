import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { AssistantAction } from '../../utils/assistantChatApi';
import { AssistantDock, dockHint } from './AssistantDock';
import { ApprovalCard, minutesLeft } from './ApprovalCard';
import {
  availabilityOf,
  chatStoreKey,
  IDLE_NEW_CHAT_MS,
  lastUsedAt,
  leftIdle,
  readRememberedChat,
  rememberChat,
  upsertAction,
  type ChatMessage,
} from './AssistantProvider';
import { blocksOf, linkRefs, RichText } from './RichText';
import { ChatMessages } from './ChatMessages';
import { MemoryList } from './MemoryPanel';
import { greeting, starterPrompts, whenShort } from './starterPrompts';

const assistant = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('./AssistantProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./AssistantProvider')>();
  return { ...actual, useAssistant: () => assistant.current };
});
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { firstName: 'Sarah' }, can: (p: string) => p === 'lead.read' }),
}));
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  const { createElement } = await import('react');
  return {
    ...actual,
    Navigate: ({ to }: { to: string }) => createElement('i', { 'data-navigate': to }),
  };
});

const action = (over: Partial<AssistantAction> = {}): AssistantAction => ({
  id: 'act-1',
  messageId: 'msg-1',
  tool: 'lead_update',
  status: 'proposed',
  title: 'Update Maria Lopez',
  summary: null,
  changes: [{ field: 'First name', from: 'Maria', to: 'Mariah' }],
  error: null,
  expiresAt: new Date(Date.now() + 9.5 * 60_000).toISOString(),
  decidedAt: null,
  ...over,
});

const msg = (id: string, role: 'user' | 'assistant', text: string, actions: AssistantAction[] = []): ChatMessage => ({
  id,
  role,
  text,
  createdAt: '2026-11-25T10:00:00Z',
  actions,
});

describe('reply formatting', () => {
  it('turns "- " lines into a list and keeps the paragraphs around it', () => {
    expect(blocksOf('I found 3 hot leads:\n- Maria Lopez\n- James Carter\n\nWant me to assign them?')).toEqual([
      { kind: 'p', lines: ['I found 3 hot leads:'] },
      { kind: 'ul', items: ['Maria Lopez', 'James Carter'] },
      { kind: 'p', lines: ['Want me to assign them?'] },
    ]);
  });

  it('reads numbered lists too', () => {
    expect(blocksOf('1. Call Maria\n2. Text James')).toEqual([{ kind: 'ol', items: ['Call Maria', 'Text James'] }]);
  });

  it('shows **bold** as bold and escapes everything else', () => {
    const html = renderToString(<RichText text={'**3 hot leads** <script>x</script>'} />);
    expect(html).toContain('<strong class="font-semibold text-white">3 hot leads</strong>');
    expect(html).not.toContain('<script>');
  });
});

describe('leads named in an answer', () => {
  const maria = { kind: 'lead' as const, id: 'lead-maria', name: 'Maria Lopez' };
  const refs = { L1: maria };

  it("turns a known lead's name into a link and hides its ref", () => {
    expect(linkRefs('Call Maria Lopez [L1] today.', refs)).toEqual(['Call ', { link: maria, label: 'Maria Lopez', bold: false }, ' today.']);
    // First name only, bold, and bold around the ref.
    expect(linkRefs('Maria [L1] is warm', refs)).toEqual([{ link: maria, label: 'Maria', bold: false }, ' is warm']);
    expect(linkRefs('- **Maria Lopez** [L1], Austin', refs)).toEqual(['- ', { link: maria, label: 'Maria Lopez', bold: true }, ', Austin']);
    expect(linkRefs('**Maria Lopez [L1]**', refs)).toEqual([{ link: maria, label: 'Maria Lopez', bold: true }]);
  });

  it('a known lead without its name before the ref gets a small link; any other ref is dropped', () => {
    expect(linkRefs('She [L1] booked.', refs)).toEqual(['She', { icon: maria }, ' booked.']);
    expect(linkRefs('Olivia [U1] and Priya Shah [L7].', refs)).toEqual(['Olivia', ' and Priya Shah', '.']);
    // A word that only ends with the name is not the name.
    expect(linkRefs('AnnaMaria [L1]', refs)).toEqual(['AnnaMaria', { icon: maria }]);
    expect(linkRefs('No refs here, just L1 in prose.', refs)).toEqual(['No refs here, just L1 in prose.']);
  });

  it("hides a memory ref too: the user reads their preference, never [P1]", () => {
    expect(linkRefs('Main Hindi me jawab dunga [P1].', refs)).toEqual(['Main Hindi me jawab dunga', '.']);
  });

  it("hides an office fact's ref, so the user reads the fact and never [O2]", () => {
    expect(linkRefs('We only help buyers and sellers [O2].', refs)).toEqual(['We only help buyers and sellers', '.']);
    expect(linkRefs('Areas: Austin and Round Rock [O1], fees 3% [O4]', refs)).toEqual(['Areas: Austin and Round Rock', ', fees 3%']);
  });

  it('renders the link to the lead in both shells', () => {
    const html = renderToString(
      <MemoryRouter>
        <RichText text={'Maria Lopez [L1] wants a 3-bed home. [L9]'} refs={refs} />
      </MemoryRouter>,
    );
    expect(html).toContain('href="/leads?lead=lead-maria"');
    expect(html).toContain('>Maria Lopez</a>');
    expect(html).not.toContain('[L1]');
    expect(html).not.toContain('[L9]');
  });
});

describe('the chat in the corner', () => {
  it('says how to use it: hold to speak only where the browser can listen', () => {
    expect(dockHint(true)).toBe('Tap to type · Hold to speak');
    expect(dockHint(false)).toBe('Tap to ask');
  });

  it('starts closed, as a button with its hint', () => {
    assistant.current = { availability: 'ready', messages: [], threads: [], busy: false, dockOpen: false, setDockOpen: () => undefined };
    const html = renderToString(
      <MemoryRouter>
        <AssistantDock screen="All Leads" />
      </MemoryRouter>,
    );
    expect(html).toContain('aria-label="Ask EstatePulse"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Tap to ask'); // no speech recognition when rendered on the server
    expect(html).not.toContain('<section');
  });
});

describe('chat state', () => {
  it('puts a new card on the reply being written, and updates a known card in place', () => {
    const draft = { ...msg('draft', 'assistant', ''), pending: true };
    const withCard = upsertAction([msg('1', 'user', 'x'), draft], action());
    expect(withCard[1].actions).toHaveLength(1);
    const done = upsertAction(withCard, action({ status: 'executed' }));
    expect(done[1].actions).toEqual([expect.objectContaining({ id: 'act-1', status: 'executed' })]);
  });

  it('says why the assistant cannot be used', () => {
    const usage = { period: '2026-11', usedMicros: 0, budgetMicros: 1 };
    expect(availabilityOf(null)).toBe('loading');
    expect(availabilityOf({ enabled: false, included: true, usage })).toBe('off');
    expect(availabilityOf({ enabled: true, included: false, usage })).toBe('not_in_plan');
    expect(availabilityOf({ enabled: true, included: true, usage })).toBe('ready');
    // The user's roles lack assistant.use; an older server that does not say counts as allowed.
    expect(availabilityOf({ enabled: true, included: true, allowed: false, usage })).toBe('no_access');
    expect(availabilityOf({ enabled: true, included: true, allowed: true, usage })).toBe('ready');
  });
});

describe('the same chat everywhere', () => {
  const store = () => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    });
    return data;
  };

  it('remembers the open chat per user, with when it was last used, and forgets it on New chat', () => {
    const data = store();
    rememberChat(chatStoreKey('user-1'), { id: 't-1', at: 1_700_000_000_000 });
    expect(readRememberedChat(chatStoreKey('user-1'))).toEqual({ id: 't-1', at: 1_700_000_000_000 });
    expect(readRememberedChat(chatStoreKey('user-2'))).toBeNull();
    rememberChat(chatStoreKey('user-1'), null);
    expect(data.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it('still reads a chat remembered the old way, as just its id', () => {
    const data = store();
    data.set(chatStoreKey('user-1'), '0190a000-0000-7000-8000-000000000001');
    expect(readRememberedChat(chatStoreKey('user-1'))).toEqual({ id: '0190a000-0000-7000-8000-000000000001', at: 0 });
    data.set(chatStoreKey('user-1'), '{broken');
    expect(readRememberedChat(chatStoreKey('user-1'))).toBeNull();
    vi.unstubAllGlobals();
  });

  it('starts a new chat once the open one has been left for 8 hours', () => {
    const now = Date.parse('2026-12-01T18:00:00Z');
    expect(IDLE_NEW_CHAT_MS).toBe(8 * 3_600_000);
    expect(leftIdle(now - 7.9 * 3_600_000, now)).toBe(false);
    expect(leftIdle(now - 8.1 * 3_600_000, now)).toBe(true);
    // Last used is the later of the user's last use here and the chat's last message.
    expect(lastUsedAt({ id: 't', at: 0 }, '2026-12-01T12:00:00Z')).toBe(Date.parse('2026-12-01T12:00:00Z'));
    expect(lastUsedAt({ id: 't', at: Date.parse('2026-12-01T15:00:00Z') }, '2026-12-01T12:00:00Z')).toBe(Date.parse('2026-12-01T15:00:00Z'));
  });

  it('works without browser storage, it just does not remember', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    });
    expect(() => rememberChat(chatStoreKey('user-1'), { id: 't-1', at: 1 })).not.toThrow();
    expect(readRememberedChat(chatStoreKey('user-1'))).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('ApprovalCard', () => {
  it('offers Approve and Cancel on an open card, with the time left', () => {
    const html = renderToString(<ApprovalCard action={action()} disabled={false} onDecide={() => undefined} />);
    expect(html).toContain('Approval needed');
    expect(html).toContain('Approve');
    expect(html).toContain('Cancel');
    expect(html).toMatch(/Expires in (9|10) min/);
    expect(html).toContain('Mariah');
  });

  it('shows the outcome, and no buttons, once decided', () => {
    const html = renderToString(<ApprovalCard action={action({ status: 'executed' })} disabled={false} onDecide={() => undefined} />);
    expect(html).toContain('Done');
    expect(html).not.toContain('Approve');
  });

  it('treats a card past its time as expired even before the server says so', () => {
    const html = renderToString(
      <ApprovalCard action={action({ expiresAt: new Date(Date.now() - 1000).toISOString() })} disabled={false} onDecide={() => undefined} />,
    );
    expect(html).toContain('Expired');
    expect(html).not.toContain('Approve');
    expect(minutesLeft(new Date(Date.now() - 1).toISOString())).toBeNull();
  });
});

describe('starter prompts', () => {
  it('gives owners and agents four ideas each, phrased for what they can see', () => {
    expect(starterPrompts(true)).toHaveLength(4);
    expect(starterPrompts(false)).toHaveLength(4);
    expect(starterPrompts(false)[0].title).toBe('Show my hot leads');
  });

  it('dates a chat briefly: time today, then Yesterday, then the weekday, then the date', () => {
    const now = new Date(2026, 10, 25, 15, 0);
    expect(whenShort(new Date(2026, 10, 25, 14, 27).toISOString(), now)).toMatch(/2:27/);
    expect(whenShort(new Date(2026, 10, 24, 9, 0).toISOString(), now)).toBe('Yesterday');
    expect(whenShort(new Date(2026, 10, 21, 9, 0).toISOString(), now)).toMatch(/Sat/);
    expect(whenShort(new Date(2026, 10, 2, 9, 0).toISOString(), now)).toMatch(/2/);
  });

  it('greets by the time of day', () => {
    expect(greeting(9)).toBe('Good morning');
    expect(greeting(14)).toBe('Good afternoon');
    expect(greeting(20)).toBe('Good evening');
  });
});

describe('AssistantHome', () => {
  const render = async () => {
    const { AssistantHome } = await import('./AssistantHome');
    return renderToString(
      <MemoryRouter initialEntries={['/assistant']}>
        <AssistantHome />
      </MemoryRouter>,
    );
  };
  const base = {
    dockOpen: false,
    setDockOpen: () => undefined,
    status: null,
    overBudget: false,
    threads: [],
    threadId: null,
    messages: [],
    busy: false,
    error: null,
    send: () => undefined,
    decide: () => undefined,
    openThread: async () => undefined,
    newChat: () => undefined,
    removeThread: async () => undefined,
    stop: () => undefined,
    dismissError: () => undefined,
  };

  it('sends someone who cannot use the assistant to the dashboard', async () => {
    assistant.current = { ...base, availability: 'off' };
    expect(await render()).toBe('<i data-navigate="/dashboard"></i>');
    assistant.current = { ...base, availability: 'not_in_plan' };
    expect(await render()).toBe('<i data-navigate="/dashboard"></i>');
  });

  it('greets the user and offers the starter ideas on an empty chat', async () => {
    assistant.current = { ...base, availability: 'ready' };
    const html = await render();
    expect(html).toContain('Sarah');
    expect(html).toContain('What can I help you with today?');
    expect(html).toContain('Which hot leads came in this week?');
  });

  it('shows the chat and its approval card once a conversation is open', async () => {
    assistant.current = {
      ...base,
      availability: 'ready',
      threadId: 't-1',
      threads: [{ id: 't-1', title: 'Hot leads this week', lastMessageAt: '2026-11-25T10:00:00Z', createdAt: '2026-11-25T10:00:00Z' }],
      messages: [msg('1', 'user', 'Rename Maria'), msg('2', 'assistant', 'Please check and approve.', [action()])],
    };
    const html = await render();
    expect(html).toContain('Hot leads this week');
    expect(html).toContain('Approval needed');
    expect(html).not.toContain('What can I help you with today?');
  });

  it('has a Memory tab beside Activity and Chats', async () => {
    assistant.current = { ...base, availability: 'ready' };
    const html = await render();
    expect(html).toContain('>Activity<');
    expect(html).toContain('>Chats<');
    expect(html).toContain('>Memory<');
  });

  it('offers to continue the chat that was left idle', async () => {
    assistant.current = { ...base, availability: 'ready', lastChat: { id: 't-9', title: 'Pause Maria for a week' }, resumeLastChat: () => undefined };
    expect(await render()).toContain('Continue your last chat: Pause Maria for a week');
    assistant.current = { ...base, availability: 'ready', lastChat: null };
    expect(await render()).not.toContain('Continue your last chat');
  });

  it('tells the user when this month\'s limit is used up', async () => {
    assistant.current = { ...base, availability: 'ready', overBudget: true };
    expect(await render()).toContain('limit for your plan is used up');
  });
});

describe('where an answer came from', () => {
  const answer = (sources?: ChatMessage['sources']): ChatMessage => ({ id: 'msg-a', role: 'assistant', text: 'Maria is in Austin.', createdAt: '2026-11-30T09:41:00Z', actions: [], sources });

  it('shows the records, help articles and office facts under a saved answer', () => {
    const html = renderToString(
      <ChatMessages
        messages={[answer([{ kind: 'records', label: 'Lead records' }, { kind: 'office', label: 'Office knowledge: Areas served' }])]}
        busy={false}
        onDecide={() => undefined}
      />,
    );
    expect(html).toContain('Where this answer came from');
    expect(html).toContain('Lead records');
    expect(html).toContain('Office knowledge: Areas served');
  });

  it('shows nothing for an answer that looked nothing up, or one still being written', () => {
    expect(renderToString(<ChatMessages messages={[answer()]} busy={false} onDecide={() => undefined} />)).not.toContain('Where this answer came from');
    const writing = { ...answer([{ kind: 'records', label: 'Lead records' }]), pending: true };
    expect(renderToString(<ChatMessages messages={[writing]} busy={false} onDecide={() => undefined} />)).not.toContain('Lead records');
  });
});

describe('a long chat', () => {
  it('marks where the summary ends, above the first message the assistant still has word for word', () => {
    const messages: ChatMessage[] = [msg('1', 'user', 'Find Maria'), msg('2', 'assistant', 'Found her.'), { ...msg('3', 'user', 'Pause her'), earlierSummarized: true }];
    const html = renderToString(<ChatMessages messages={messages} busy={false} onDecide={() => undefined} />);
    expect(html).toContain('The assistant keeps a summary of the messages above');
    expect(html.indexOf('Found her.')).toBeLessThan(html.indexOf('keeps a summary'));
    expect(html.indexOf('keeps a summary')).toBeLessThan(html.indexOf('Pause her'));
    expect(renderToString(<ChatMessages messages={messages.slice(0, 2)} busy={false} onDecide={() => undefined} />)).not.toContain('keeps a summary');
  });

  it('names earlier chats as a source', () => {
    const answer: ChatMessage = { ...msg('a', 'assistant', 'Yesterday you paused Maria.'), sources: [{ kind: 'chats', label: 'Your earlier chats' }] };
    expect(renderToString(<ChatMessages messages={[answer]} busy={false} onDecide={() => undefined} />)).toContain('Your earlier chats');
  });
});

describe("the user's memory", () => {
  const item = (id: string, text: string) => ({ id, text, source: 'chat' as const, createdAt: '2026-12-01T09:00:00Z', updatedAt: '2026-12-01T09:00:00Z' });
  const ok = async () => true;
  const list = (props: Partial<React.ComponentProps<typeof MemoryList>>) =>
    renderToString(<MemoryList items={[]} limits={{ items: 50, chars: 4000 }} error={null} onAdd={ok} onEdit={ok} onDelete={ok} onDeleteAll={ok} {...props} />);

  it('lists what the user asked to remember, with how many of the 50 are used', () => {
    const html = list({ items: [item('m1', 'Prefers answers in Hindi'), item('m2', 'Off on Mondays')] });
    expect(html).toContain('Prefers answers in Hindi');
    expect(html).toContain('Off on Mondays');
    expect(html).toContain('2 of 50');
    expect(html).toContain('Only you can see this');
    expect(html).toContain('Delete all');
  });

  it('says when nothing is saved, and shows why a save was refused', () => {
    expect(list({})).toContain('Nothing saved yet.');
    expect(list({ items: null })).toContain('Loading');
    expect(list({ error: 'Memory cannot hold email addresses, phone numbers or other long numbers.' })).toContain('Memory cannot hold email addresses');
  });

  it('shows what an answer saved, with an Undo', () => {
    const answer: ChatMessage = { ...msg('a', 'assistant', 'Saved. Main Hindi me jawab dunga.'), memorySaved: [{ id: 'm1', text: 'Prefers answers in Hindi' }] };
    const html = renderToString(<ChatMessages messages={[answer]} busy={false} onDecide={() => undefined} />);
    expect(html).toContain('Saved to your memory');
    expect(html).toContain('Prefers answers in Hindi');
    expect(html).toContain('Undo');
  });

  it('names a memory item as the source of an answer that relied on it', () => {
    const answer: ChatMessage = { ...msg('a', 'assistant', 'Do hot leads hain.'), sources: [{ kind: 'memory', label: 'Your memory: Prefers answers in Hindi' }] };
    expect(renderToString(<ChatMessages messages={[answer]} busy={false} onDecide={() => undefined} />)).toContain('Your memory: Prefers answers in Hindi');
  });
});
