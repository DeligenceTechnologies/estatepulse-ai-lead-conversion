import type { ContactTopic } from '@prisma/client';

/** The website Contact us form's topics. */
export const CONTACT_TOPICS = ['demo', 'pricing', 'setup', 'partnership', 'support', 'other'] as const satisfies readonly ContactTopic[];
