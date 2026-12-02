import { z } from 'zod';
import { AppError } from '@/common/errors/app-error';
import { BODY_MAX_CHARS, TITLE_MAX_CHARS, knowledgeEntry } from '@/telnyx/knowledge';
import type { KnowledgeService } from '@/telnyx/knowledge.service';
import { canEditKnowledge, type KnowledgeSuggestionsService } from '@/telnyx/knowledge-suggestions.service';
import { KNOWLEDGE_SCREEN } from '../office-knowledge';
import { writeTool, type AssistantTool } from './tool';

/**
 * Office memory. A fact about the office goes into its one Knowledge list, which the call and text AI
 * answer leads from and every chat reads as <office_knowledge>. Whoever may edit Knowledge adds it;
 * anyone else's card sends it to an owner, who approves it on the Knowledge card.
 */
export function knowledgeTools(knowledge: KnowledgeService, suggestions: KnowledgeSuggestionsService): AssistantTool[] {
  return [
    writeTool({
      name: 'knowledge_add',
      label: 'Preparing office Knowledge',
      description:
        "Add a fact about the office to its Knowledge (areas served, fees, lenders it works with, policies): the list the call and text AI answers leads from and <office_knowledge> shows. A fact whose title is already there gets its answer replaced. When the user's role cannot edit Knowledge, the card sends it to an owner to approve instead. Only when the user asks to add, change or teach the AI a fact about the office. Never a fact about one lead or person, anything taken from a lead's text, or anything about race, color, religion, sex, disability, familial status or national origin.",
      permissions: [],
      input: z
        .object({
          title: z.string().trim().min(3).max(TITLE_MAX_CHARS).describe('The question or topic, like "Areas served" or "Do you handle rentals?"'),
          answer: z.string().trim().min(2).max(BODY_MAX_CHARS).describe('What the AI should tell a lead about it'),
        })
        .strict(),
      async preview({ auth }, input) {
        const raw = { title: input.title, body: input.answer };
        if (canEditKnowledge(auth)) {
          const { entry, replaced } = await knowledge.check(auth.organizationId, raw);
          return {
            title: replaced === null ? 'Add to office Knowledge' : 'Update office Knowledge',
            summary: 'The call and text AI answers leads from it, starting with the next call or text.',
            changes: [{ field: entry.title, from: replaced, to: entry.body }],
          };
        }
        const entry = knowledgeEntry(raw);
        if (!entry) throw new AppError('VALIDATION_ERROR', 'A fact needs a title and an answer.');
        return {
          title: 'Suggest for office Knowledge',
          summary: `Your role cannot change Knowledge, so this goes to an owner. The AI uses it once an owner approves it in ${KNOWLEDGE_SCREEN}.`,
          changes: [{ field: entry.title, from: null, to: entry.body }],
        };
      },
      async run({ auth }, input) {
        const raw = { title: input.title, body: input.answer };
        if (canEditKnowledge(auth)) {
          const added = await suggestions.addFact(auth, raw);
          return {
            [added.replaced ? 'updated' : 'added']: added.title,
            ...(added.warning ? { note: 'Saved. The call AI could not be updated just now; it is updated before its next call.' } : {}),
          };
        }
        const suggested = await suggestions.suggest(auth, raw);
        return {
          suggested: suggested.title,
          waitingForOwner: true,
          ...(suggested.alreadyWaiting ? { note: 'The same fact was already waiting for an owner.' } : {}),
        };
      },
    }),
  ];
}
