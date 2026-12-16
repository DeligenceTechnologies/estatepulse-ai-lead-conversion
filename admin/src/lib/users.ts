import type {OrgStatus, Suspension} from './organizations';

/** GET /api/admin/users/:id */
export interface UserDetail {
  id: string;
  name: string | null;
  email: string;
  phone: string | null;
  timezone: string;
  source: string;
  status: OrgStatus;
  verified: boolean;
  emailVerifiedAt: string | null;
  passwordChangedAt: string | null;
  lastLoginAt: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  acceptsLiveTransfers: boolean;
  serviceAreas: string[];
  owner: boolean;
  onlyOwner: boolean;
  roles: string[];
  organization: {id: string; name: string; status: OrgStatus};
  suspension: Suspension | null;
  suspensionHistory: Suspension[];
  work: {
    texts30d: number;
    transfersOffered30d: number;
    transfersTaken30d: number;
    meetingsUpcoming: number;
  };
  sessions: {
    id: string;
    device: 'desktop' | 'mobile' | 'tablet';
    browser: string;
    os: string;
    keepSignedIn: boolean;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
  }[];
  activity: {id: string; action: string; entityType: string; actorType: string; actor: string | null; bySelf: boolean; at: string}[];
}
