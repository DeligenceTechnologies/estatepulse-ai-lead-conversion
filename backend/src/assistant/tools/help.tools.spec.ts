import { describe, expect, it } from 'vitest';
import { HELP_ARTICLES, type HelpArticle } from '../help/articles';
import { helpTools, searchHelp } from './help.tools';

const article = (id: string, title: string, keywords: string[], where: string, body: string): HelpArticle => ({ id, title, keywords, who: 'Owners', where, body });

const ARTICLES = [
  article('calendar', 'How do I connect my calendar?', ['calendly', 'booking', 'meetings'], 'Settings > Calendar', 'Open Settings, pick the Calendar tab and click Connect.'),
  article('voice', 'How do I change the AI voice?', ['voice', 'accent', 'sound'], 'AI Agent > Voice & calls', 'Open AI Agent, then Voice & calls, and pick a voice.'),
  article('no-call', 'Why did the AI not call a lead?', ['no call', 'not calling', 'skipped', 'quiet hours', 'consent'], 'Lead details > Flow', 'The Flow bar on the lead shows what is holding outreach back.'),
];

describe('searchHelp', () => {
  it('finds the article a question is about, by title, keyword or page', () => {
    expect(searchHelp('connect calendly', ARTICLES).map((a) => a.id)[0]).toBe('calendar');
    expect(searchHelp('change voice accent', ARTICLES).map((a) => a.id)[0]).toBe('voice');
    expect(searchHelp('why is the AI not calling my lead', ARTICLES).map((a) => a.id)[0]).toBe('no-call');
  });

  it('matches word forms: "calendars", "connecting"', () => {
    expect(searchHelp('connecting calendars', ARTICLES).map((a) => a.id)).toContain('calendar');
  });

  it('returns nothing rather than a poor match, so the model says it is not sure', () => {
    expect(searchHelp('refund my invoice', ARTICLES)).toEqual([]);
    expect(searchHelp('how do I', ARTICLES)).toEqual([]);
  });

  it('returns at most three', () => {
    const many = Array.from({ length: 6 }, (_, i) => article(`a${i}`, `Voice setting ${i}`, ['voice'], 'AI Agent', 'Voice.'));
    expect(searchHelp('voice', many)).toHaveLength(3);
  });
});

describe('help_search tool', () => {
  it('needs no permission and says plainly when nothing matches', async () => {
    const [tool] = helpTools();
    expect(tool.name).toBe('help_search');
    expect(tool.permissions).toEqual([]);
    const result = (await tool.run({} as any, { query: 'zzzz qqqq' })) as { articles: unknown[]; note?: string };
    expect(result.articles).toEqual([]);
    expect(result.note).toContain('Do not guess');
  });
});

describe('the real help articles', () => {
  it('are well formed: unique ids, a page to go to, and short enough to read in a chat', () => {
    const ids = HELP_ARTICLES.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of HELP_ARTICLES) {
      expect(a.where.length, a.id).toBeGreaterThan(0);
      expect(a.body.length, a.id).toBeLessThanOrEqual(600);
      expect(a.keywords.length, a.id).toBeGreaterThan(0);
    }
  });

  it.each([
    ['connect calendly', 'connect-calendar'],
    ['why did the ai not call my lead', 'why-ai-did-not-contact-lead'],
    ['change plan', 'plans-billing'],
    ['pause outreach for a lead', 'pause-resume-outreach'],
    ['invite agent', 'add-team-member'],
    ['change ai voice', 'ai-agent-voice'],
    ['calling hours', 'outreach-hours'],
    ['lead replied stop', 'lead-opted-out-stop'],
    ['import csv', 'import-file'],
    ['approve imported leads', 'approve-review-lead'],
    ['primary sync', 'primary-sync'],
    ['connect tally form', 'connect-form-or-webhook'],
    ['take over chat', 'take-over-chat'],
    ['make you forget something', 'assistant-memory'],
    ['upload excel file', 'import-file'],
    ['saved only leads', 'saved-only-leads'],
    ['outreach page', 'outreach-page'],
    ['add a lead by hand', 'add-lead-manually'],
    ['consent needed', 'consent-review'],
    ['edit lead phone', 'edit-lead-details'],
    ['which countries can the ai call', 'contact-countries'],
    ['call recordings', 'ai-call-recordings'],
    ['connect telnyx phone number', 'connect-telnyx'],
    ['change my working hours', 'my-availability'],
    ['remove team member', 'edit-remove-team-member'],
    ['what does the dashboard show', 'dashboard'],
    ['ai usage tokens', 'ai-usage'],
    ['change password', 'change-password'],
    ['connect slack', 'slack-alerts'],
    ['contact support', 'help-support-guide'],
    ['dark mode', 'appearance'],
  ])('"%s" finds %s first', (query, id) => {
    expect(searchHelp(query)[0]?.id).toBe(id);
  });

  it('finds nothing for a question about the office itself, which belongs to Knowledge', () => {
    expect(searchHelp('commission split')).toEqual([]);
  });
});
