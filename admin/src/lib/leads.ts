export type LeadStage = 'all' | 'new' | 'working' | 'booked' | 'lost' | 'review';
export type LeadTemp = 'all' | 'hot' | 'warm' | 'cold';
export type LeadFlag = 'all' | 'not_contacted' | 'opted_out' | 'paused' | 'taken_over' | 'callback';
export type LeadSort = 'newest' | 'oldest' | 'last_contact' | 'score';

/** GET /api/admin/leads */
export interface LeadListPage {
  items: {
    id: string;
    name: string | null;
    email: string | null;
    /** Masked: "•••• 0123". */
    phone: string | null;
    status: string;
    temperature: string | null;
    score: number | null;
    flags: {needsReview: boolean; optedOut: boolean; paused: boolean; takenOver: boolean; callbackAt: string | null};
    organization: {id: string; name: string};
    source: {name: string | null; provider: string} | null;
    agent: string | null;
    firstContactAt: string | null;
    lastContactAt: string | null;
    createdAt: string;
  }[];
  page: number;
  pageSize: number;
  total: number;
  pages: number;
  counts: Record<LeadStage, number>;
  organization: {id: string; name: string} | null;
}

/** GET /api/admin/leads/summary */
export interface LeadSummary {
  days: number;
  leads: number;
  changePct: number | null;
  contacted: number;
  contactedPct: number | null;
  within60Pct: number | null;
  medianSecondsToContact: number | null;
  booked: number;
  bookedPct: number | null;
  hotOpen: number;
  needsReview: number;
  optedOut: number;
}

/** GET /api/admin/leads/:id */
export interface LeadDetail {
  id: string;
  name: string | null;
  email: string | null;
  emailValid: boolean;
  phone: string | null;
  phoneValid: boolean;
  timezone: string | null;
  status: string;
  followUpReason: string | null;
  temperature: string | null;
  score: number | null;
  aiSummary: string | null;
  memorySummary: string | null;
  lostReason: string | null;
  qualification: {
    buyingIntent: string | null;
    timeline: string | null;
    minBudget: number | null;
    maxBudget: number | null;
    financing: string | null;
    location: string | null;
    bedrooms: number | null;
    motivation: string | null;
  };
  consent: {status: string; source: string | null; at: string | null};
  flags: {optedOut: boolean; paused: boolean; needsReview: boolean; reviewReasons: string[]; inImportReview: boolean};
  callbackAt: string | null;
  textBackAt: string | null;
  utm: {source: string | null; medium: string | null; campaign: string | null};
  organization: {id: string; name: string; status: string};
  source: {id: string; name: string; provider: string} | null;
  agent: {id: string; name: string | null; email: string} | null;
  assignedAt: string | null;
  assignmentType: string | null;
  takenOverBy: {id: string; name: string | null} | null;
  mergedInto: {id: string; name: string | null} | null;
  mergedAt: string | null;
  firstContactAt: string | null;
  firstResponseAt: string | null;
  lastContactAt: string | null;
  secondsToFirstContact: number | null;
  submissionCount: number;
  createdAt: string;
  updatedAt: string;
  counts: {calls: number; texts: number; submissions: number; notes: number};
  calls: {
    id: string;
    direction: string;
    status: string;
    disposition: string | null;
    startedAt: string | null;
    endedAt: string | null;
    durationSeconds: number | null;
    aiSummary: string | null;
    handoffRequested: boolean;
    dncDetected: boolean;
    recorded: boolean;
    createdAt: string;
  }[];
  messages: {id: string; direction: 'inbound' | 'outbound'; channel: string; sender: 'ai' | 'lead' | 'user'; senderName: string | null; body: string; status: string; createdAt: string}[];
  enrollments: {
    id: string;
    sequence: string;
    status: string;
    step: number;
    nextActionAt: string | null;
    lastError: string | null;
    enrolledAt: string;
    endedAt: string | null;
    stoppedReason: string | null;
  }[];
  events: {id: string; type: string; fromStatus: string | null; toStatus: string | null; reason: string | null; channel: string | null; source: string; actorType: string; at: string}[];
  meetings: {id: string; title: string; startsAt: string; status: string}[];
}
