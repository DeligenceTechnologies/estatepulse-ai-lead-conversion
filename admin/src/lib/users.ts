import type {OrgStatus, Suspension, SuspensionReason} from './organizations';

export type UserStatusTab = 'all' | 'active' | 'suspended' | 'never_signed_in' | 'unverified';
export type UserRoleFilter = 'all' | 'owner' | 'member';
export type UserSort = 'newest' | 'oldest' | 'name' | 'active' | 'leads';

/** GET /api/admin/users */
export interface UserListPage {
  items: {
    id: string;
    name: string | null;
    email: string;
    status: OrgStatus;
    verified: boolean;
    owner: boolean;
    roles: string[];
    organization: {id: string; name: string; status: OrgStatus};
    openLeads: number;
    sessions: number;
    suspensionReason: SuspensionReason | null;
    lastLoginAt: string | null;
    lastActiveAt: string | null;
    createdAt: string;
  }[];
  page: number;
  pageSize: number;
  total: number;
  pages: number;
  counts: Record<UserStatusTab, number>;
  summary: {total: number; active24h: number; active7d: number; new30d: number; signedInNow: number};
}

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
  maxActiveLeads: number;
  serviceAreas: string[];
  owner: boolean;
  onlyOwner: boolean;
  roles: string[];
  organization: {id: string; name: string; status: OrgStatus};
  suspension: Suspension | null;
  suspensionHistory: Suspension[];
  work: {
    openLeads: number;
    assigned: number;
    assigned30d: number;
    texts30d: number;
    notes30d: number;
    transfersOffered30d: number;
    transfersTaken30d: number;
    meetingsUpcoming: number;
  };
  sessions: {
    id: string;
    device: 'desktop' | 'mobile' | 'tablet';
    browser: string;
    os: string;
    ip: string | null;
    keepSignedIn: boolean;
    createdAt: string;
    lastSeenAt: string;
    expiresAt: string;
  }[];
  activity: {id: string; action: string; entityType: string; actorType: string; actor: string | null; bySelf: boolean; at: string}[];
}
