import { SetMetadata } from '@nestjs/common';

export const ALLOW_WITHOUT_ACCESS_KEY = 'allowWithoutAccess';

/**
 * A change that still works after an organization's free trial ended: signing in and out, support,
 * booking a demo, and switching things off (disconnect, pause, cancel, delete). Every other route
 * that changes something is locked by AccessGuard unless it says this, so a new route is locked
 * without anyone having to remember it.
 */
export const AllowWithoutAccess = () => SetMetadata(ALLOW_WITHOUT_ACCESS_KEY, true);
