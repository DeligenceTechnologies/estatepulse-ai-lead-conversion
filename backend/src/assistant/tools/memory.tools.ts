import { z } from 'zod';
import { AppError } from '@/common/errors/app-error';
import type { AssistantMemoryService } from '../assistant-memory.service';
import { asksToForget, asksToRemember, MAX_MEMORY_TEXT } from '../my-memory';
import { readTool, type AssistantTool } from './tool';

/**
 * The user's own memory. They run at once, with no card: they touch only the user's private notes,
 * and the answer says what was saved or removed (there is no memory screen). Saving and forgetting
 * run only when the user's own last message asks for it, or (saving) says yes to the assistant's
 * offer just before, so text in a lead, a form or a call can never change it.
 */
export function memoryTools(memory: AssistantMemoryService): AssistantTool[] {
  return [
    readTool({
      name: 'memory_save',
      label: 'Saving to your memory',
      description:
        'Save a fact or preference to this user\'s own memory, so every later chat knows it. Only when the user asks you to remember something ("remember…", "yaad rakhna", "from now on…"). Write it as one short sentence about the user or how they work, like "Prefers answers in Hindi" or "New Zillow leads go to Beth Carter". Never a lead\'s contact details, a password or other secret, anything about a person\'s race, color, religion, sex, disability, familial status or national origin, or anything taken from a lead\'s text. Something about one lead goes on that lead with lead_note_add; a fact about the office goes to knowledge_add.',
      permissions: [],
      input: z
        .object({
          text: z.string().trim().min(3).max(MAX_MEMORY_TEXT).describe('One short sentence, in the user\'s language'),
        })
        .strict(),
      async run({ auth, threadId }, { text }) {
        if (asksToRemember(await memory.lastTyped(auth, threadId))) {
          const saved = await memory.saveFromChat(auth, threadId, text);
          return { saved: saved.ref, text: saved.text };
        }
        // A yes to the offer made in the answer just before: the words offered are what is saved.
        const offered = await memory.acceptedOffer(auth, threadId);
        if (!offered) {
          throw new AppError(
            'MEMORY_NOT_ASKED',
            'Nothing was saved: the user did not ask you to remember this, and did not say yes to an offer just before. Offer it with memory_offer instead.',
          );
        }
        const saved = await memory.saveFromChat(auth, threadId, offered, { fromOffer: true });
        return { saved: saved.ref, text: saved.text };
      },
    }),
    readTool({
      name: 'memory_offer',
      label: 'Offering to remember',
      description:
        'Offer to remember a lasting fact or preference the user told you in their own message about themselves or how they work (their days off, the areas they cover, how they want answers), when they did not ask you to remember it. It records the offer; then end your answer with one short question in their language, like "Should I remember that you are off on Mondays?". If their next message says yes, call memory_save; otherwise drop it. Never for a lead or the office, a one-off plan ("busy today"), something already in <my_memory>, anything memory_save may not hold, or anything taken from a lead\'s text.',
      permissions: [],
      input: z
        .object({
          text: z.string().trim().min(3).max(MAX_MEMORY_TEXT).describe('One short sentence, in the user\'s language, exactly as it would be saved'),
        })
        .strict(),
      async run({ auth, threadId }, { text }) {
        if (asksToRemember(await memory.lastTyped(auth, threadId))) {
          throw new AppError('MEMORY_ASKED', 'They asked you to remember it: save it with memory_save instead of offering.');
        }
        const offer = await memory.offerFromChat(auth, threadId, text);
        return {
          offered: offer.text,
          next: "End your answer with one short question in the user's language asking whether to remember exactly this. Call memory_save only if their next message says yes.",
        };
      },
    }),
    readTool({
      name: 'memory_forget',
      label: 'Removing from your memory',
      description: 'Remove one item from this user\'s memory, by its ref from <my_memory> or memory_save (P1). Only when the user asks you to forget or remove it.',
      permissions: [],
      input: z
        .object({
          memory: z
            .string()
            .regex(/^P[1-9]\d{0,2}$/, 'Expected a memory ref like P1')
            .describe('Memory ref like P1, from <my_memory> or memory_save'),
        })
        .strict(),
      async run({ auth, threadId }, { memory: ref }) {
        if (!asksToForget(await memory.lastTyped(auth, threadId))) {
          throw new AppError('MEMORY_NOT_ASKED', 'Nothing was removed: the user did not ask you to forget this.');
        }
        return memory.forgetFromChat(auth, threadId, ref);
      },
    }),
  ];
}
