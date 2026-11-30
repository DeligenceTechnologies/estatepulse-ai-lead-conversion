import { z } from 'zod';
import { HELP_ARTICLES, type HelpArticle } from '../help/articles';
import { readTool, type AssistantTool } from './tool';

/** How many articles one search returns: enough to cover a near miss, few enough to stay cheap. */
const TOP = 3;

/** Words that say nothing about which article is meant. */
const STOP = new Set(
  'a an and are can do does for from get how i in into is it me my of on or our see set the this to up us we what when where which who why will with you your'.split(' '),
);

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9& ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));

/** "calendars" and "calendar", "connecting" and "connect", "replied" and "reply". */
const stem = (w: string): string => w.replace(/(ing|ied|ies|ed|es|s)$/, '');

interface Indexed {
  article: HelpArticle;
  title: Set<string>;
  keywords: Set<string>;
  where: Set<string>;
  body: Set<string>;
}

const index = (a: HelpArticle): Indexed => ({
  article: a,
  title: new Set(words(a.title).map(stem)),
  keywords: new Set(a.keywords.flatMap(words).map(stem)),
  where: new Set(words(a.where).map(stem)),
  body: new Set(words(a.body).map(stem)),
});

/**
 * The articles that best match a question, best first. Each query word scores where it appears:
 * a title or keyword says what the article is about, a page name where it is, the body only that it
 * comes up. No match at all returns nothing rather than the least bad article.
 */
export function searchHelp(query: string, articles: readonly HelpArticle[] = HELP_ARTICLES, top = TOP): HelpArticle[] {
  const terms = [...new Set(words(query).map(stem))];
  if (terms.length === 0) return [];
  const scored = articles.map(index).map((i) => {
    let score = 0;
    for (const t of terms) score += i.title.has(t) || i.keywords.has(t) ? 3 : i.where.has(t) ? 2 : i.body.has(t) ? 1 : 0;
    return { article: i.article, score: score / terms.length };
  });
  return scored
    .filter((s) => s.score >= 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, top)
    .map((s) => s.article);
}

export function helpTools(): AssistantTool[] {
  return [
    readTool({
      name: 'help_search',
      label: 'Looking it up in the help',
      description:
        'Searches the EstatePulse help: how to do something in the app, where a page or setting is, who may change it, and why the AI did or did not contact a lead. Use it for any "how do I", "where is" or "why did the AI" question, and name pages and buttons only as an article does.',
      permissions: [],
      input: z
        .object({ query: z.string().trim().min(2).max(200).describe('The question in a few words, in English, e.g. "connect calendly" or "why no call"') })
        .strict(),
      async run(_ctx, { query }) {
        const found = searchHelp(query);
        if (found.length === 0) {
          return { articles: [], note: 'No help article covers this. Say you are not sure, and suggest asking an owner or EstatePulse support. Do not guess a page or a setting.' };
        }
        return { articles: found.map((a) => ({ title: a.title, where: a.where, who: a.who, answer: a.body })) };
      },
    }),
  ];
}
