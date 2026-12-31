import { confirmToast } from '../lib/toast';
import { switchAiQuestion, TEXTS_REPLACE_OWN_URL } from './callAssistantCopy';
import { isAppVariablesUrl } from './promptSections';
import { getOwnLeadDetailsUrl } from './smsConversationApi';

/**
 * The question before another AI is put in use, the same on every screen that can switch.
 *
 * The switch moves the texts too, and texting sets its own web address for lead details on the new
 * AI. So when the AI answers texts and the new AI has an address the office set itself, the
 * question says so and shows the address with a Copy button (QA bug 13). If that cannot be
 * checked, the question says that instead of staying silent.
 */
export async function askSwitchAi(o: { id: string; to: string | null | undefined; from: string | null | undefined; unsaved?: boolean }): Promise<boolean> {
  const own = await getOwnLeadDetailsUrl(o.id).catch(() => null);
  const url = own?.textsOn ? own.url : null;
  const question = switchAiQuestion({ to: o.to, from: o.from, unsaved: o.unsaved, ownUrl: own === null ? 'unknown' : url ? 'has' : undefined });
  return confirmToast(question, 'Switch AI', url);
}

/**
 * Before "Let the AI answer texts from leads" is turned on: true to go on. Asks only when the AI in
 * use has the office's own lead-details address, which is then shown so it can be copied.
 * `onPage` is the address in the page's field, used when the saved one cannot be read.
 */
export async function askTextsOn(onPage: string): Promise<boolean> {
  const own = await getOwnLeadDetailsUrl().catch(() => null);
  const fallback = onPage.trim() && !isAppVariablesUrl(onPage) ? onPage.trim() : null;
  const url = own ? own.url : fallback;
  return url ? confirmToast(TEXTS_REPLACE_OWN_URL, 'Turn on', url) : true;
}
