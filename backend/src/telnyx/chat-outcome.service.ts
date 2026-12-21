import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { LeadStatus, SequenceTrigger } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { CHAT_ANSWERED_REVIEW, FollowupService } from '@/followup/followup.service';
import { callbackPending, OUTCOME_STATUSES } from '@/lead/lead-status';
import { EngineService } from './engine.service';
import { STRANGER_REVIEW } from './inbound-sms.service';
import { LeadMemoryService, type ChatRead } from './lead-memory.service';
import { assistantScore, scoreLead, type Extraction } from './lead-scoring';
import { endingOutcome, LeadScoringService } from './lead-scoring.service';
import { OutcomeService } from './tools/outcome.service';

/** Statuses a text chat no longer moves: booked, closed, or ended. A hot lead can still say no. */
const SETTLED: LeadStatus[] = OUTCOME_STATUSES.filter((s) => s !== LeadStatus.interested);

/**
 * What a lead said in a text chat with the AI, acted on once the chat has gone
 * quiet, as the call scoring acts on a call:
 * - asked not to be contacted, wrong number or a clear no: the outreach ends;
 * - ready to talk to an agent (scored hot, asked for a person or a meeting
 *   that was not booked): the lead becomes hot, its sequences end and the
 *   office is alerted;
 * - asked for a call with no callback set: the "call me back later" route;
 * - a lead in the no-answer follow-up who told the AI what they are looking
 *   for (a timeline, a budget, an area, financing, why they are moving, or
 *   was plainly engaged): no longer someone who does not answer. They move to
 *   the sequence for their score (warm or cold), as a scored call moves them;
 * - anything else (questions, small talk, "ok thanks"): nothing moves. The sequence the
 *   lead is in goes on with its next step once the chat is quiet, and a lead
 *   with no sequence and no new-lead run is flagged for an agent instead of
 *   being left alone.
 * The intent check of each text (InboundSmsService) already caught a STOP or a
 * plain no the moment it came; this is the net for the whole chat. A chat a
 * person holds (taken over, or the AI is off) is theirs to act on.
 */
@Injectable()
export class ChatOutcomeService implements OnModuleInit {
  private readonly logger = new Logger(ChatOutcomeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly memory: LeadMemoryService,
    private readonly scoring: LeadScoringService,
    private readonly engine: EngineService,
    private readonly followup: FollowupService,
    private readonly outcomes: OutcomeService,
  ) {}

  onModuleInit(): void {
    this.memory.onChatRead((read) => this.apply(read));
  }

  async apply({ orgId, leadId, extraction: x, chatFrom }: ChatRead): Promise<void> {
    const lead = await this.prisma.lead.findFirst({
      where: { id: leadId, orgId },
      select: {
        status: true,
        dncStatus: true,
        takenOverById: true,
        automationPaused: true,
        callbackAt: true,
        score: true,
        temperature: true,
        reviewReasons: true,
      },
    });
    if (!lead || lead.dncStatus || lead.takenOverById || lead.automationPaused) return;

    if (x.do_not_contact) {
      await this.outcomes.record({ orgId, leadId, callId: null }, { outcome: 'do_not_contact', note: 'Found when the text chat was read' });
      return;
    }
    if (SETTLED.includes(lead.status)) return;
    const said = x.summary.trim();
    const ended = endingOutcome(x);
    if (ended) {
      await this.engine.setStatus(orgId, leadId, ended, `${ended === LeadStatus.invalid ? 'Wrong number' : 'Not interested'}, from the text chat: ${said}`.slice(0, 2000), {
        source: 'sms_chat',
      });
      return;
    }
    // A hot lead is an agent's now; whatever else was said, they reach out.
    if (lead.status === LeadStatus.interested) return;

    const { thresholds, points } = await this.scoring.getSettings(orgId);
    const scored = assistantScore(x, thresholds) ?? scoreLead(x, thresholds, points);
    const neverScored = lead.score === null;
    // A lead never scored on a call gets the chat's score; one that was keeps it (a few texts say less than a call).
    if (neverScored) await this.prisma.lead.update({ where: { id: leadId }, data: { score: scored.score, temperature: scored.temperature } });

    if (scored.temperature === 'hot' || x.human_requested || x.appointment_requested) {
      const why = x.human_requested ? 'asked for a person' : x.appointment_requested ? 'asked for a meeting' : `scored ${scored.score}`;
      await this.engine.qualified(orgId, leadId, 'hot', `HOT by text (${why}). ${said}`.trim().slice(0, 2000), { source: 'sms_chat' });
      if (!neverScored) await this.prisma.lead.update({ where: { id: leadId }, data: { score: scored.score } });
      this.logger.log(`lead ${leadId} is hot from the text chat (${why})`);
      return;
    }
    if (x.callback_requested && !callbackPending(lead) && !(await this.callbackSetSince(leadId, chatFrom))) {
      // The AI did not set a time (it would have, with one): the callback route asks them again later.
      const temperature = neverScored ? scored.temperature : (lead.temperature ?? scored.temperature);
      await this.engine.qualified(orgId, leadId, temperature, `Asked by text to be called back. ${said}`.trim().slice(0, 2000), {
        callbackRequested: true,
        source: 'sms_chat',
      });
      return;
    }
    const live = await this.followup.liveEnrollment(orgId, leadId);
    // In the office's no-answer sequence, and now they have talked about their move: the route for
    // what they said. (Their reply already made them engaged, so the sequence says where they are.)
    if (live && engaged(x) && live.sequence.code === (await this.followup.sequenceForTrigger(orgId, SequenceTrigger.follow_up_no_answer))) {
      const temperature = neverScored ? scored.temperature : (lead.temperature ?? scored.temperature);
      await this.engine.qualified(orgId, leadId, temperature, `Answered by text (${temperature}). ${said}`.trim().slice(0, 2000), { source: 'sms_chat' });
      this.logger.log(`lead ${leadId} answered the no-answer follow-up by text; moved to the ${temperature} route`);
      return;
    }
    // Nothing that changes the route: the sequence, or the new-lead run, goes on.
    if (live) return;
    if (await this.engine.inStrategy(orgId, leadId)) return;
    if (lead.reviewReasons.includes(STRANGER_REVIEW)) return;
    await this.followup.flagForPerson(leadId, CHAT_ANSWERED_REVIEW);
  }

  /** A callback set (by the AI's tool) during this chat already answers the request. */
  private async callbackSetSince(leadId: string, since: Date): Promise<boolean> {
    const set = await this.prisma.leadEvent.findFirst({ where: { leadId, type: 'callback_scheduled', createdAt: { gte: since } }, select: { id: true } });
    return set !== null;
  }
}

/**
 * The chat said something about the lead's move, not only "ok" or "thanks": enough that they are no
 * longer a lead who does not answer.
 */
export function engaged(x: Extraction): boolean {
  return (
    x.high_engagement ||
    x.timeline !== 'unknown' ||
    x.budget_identified ||
    x.location_identified ||
    x.pre_approved ||
    Boolean(x.motivation?.trim())
  );
}
