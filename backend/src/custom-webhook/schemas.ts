import { z } from 'zod';
import type { CustomAuth } from './auth';
import { MAX_CUSTOM_NAME, MAX_PATH_CHARS } from './constants';
import { TARGETS, type MappingField } from './mapping';

/** An HTTP header name. Stored lowercase: that is how Express hands headers back. */
const headerName = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9-]{1,64}$/, 'A header name is letters, digits and dashes')
  .transform((s) => s.toLowerCase());

/** Headers an auth or delivery-id header may not be: the transport owns them. */
const RESERVED = new Set(['content-type', 'content-length', 'host', 'connection', 'transfer-encoding', 'cookie', 'user-agent']);
const ownHeader = headerName.refine((h) => !RESERVED.has(h), 'Choose a header of your own (e.g. X-Webhook-Secret)');

export const authSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('none') }),
  z.object({ mode: z.literal('header_secret'), headerName: ownHeader }),
  z.object({
    mode: z.literal('hmac'),
    headerName: ownHeader,
    algorithm: z.enum(['sha256', 'sha1']).default('sha256'),
    encoding: z.enum(['hex', 'base64']).default('hex'),
    prefix: z.string().trim().max(16).optional(),
  }),
  z.object({ mode: z.literal('basic'), username: z.string().trim().min(1).max(100).regex(/^[^:]+$/, 'A username cannot contain ":"') }),
]);

/** custom_webhooks.auth as stored; null when unreadable (callers fail closed). */
export function parseAuth(raw: unknown): CustomAuth | null {
  const parsed = authSchema.safeParse(raw);
  return parsed.success ? (parsed.data as CustomAuth) : null;
}

export const createSchema = z.object({
  name: z.string().trim().min(1, 'Give the webhook a name').max(100),
  // A secret unless the caller asks for none: a URL alone, once leaked, lets anyone create leads the AI then calls.
  auth: authSchema.default({ mode: 'header_secret', headerName: 'x-webhook-secret' }),
  deliveryIdHeader: ownHeader.optional(),
});
export type CreateBody = z.infer<typeof createSchema>;

export const updateSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  auth: authSchema.optional(),
  /** null clears it. */
  deliveryIdHeader: ownHeader.nullable().optional(),
  /** Mint a new secret for the current auth mode; the old one keeps working for the grace window. */
  rotateSecret: z.boolean().optional(),
});
export type UpdateBody = z.infer<typeof updateSchema>;

const field = z.object({
  path: z.string().trim().min(1).max(MAX_PATH_CHARS),
  target: z.enum(TARGETS),
  customName: z.string().trim().min(1).max(MAX_CUSTOM_NAME).optional(),
});

export const fieldsSchema = z.array(field).min(1, 'Map at least one field').max(100);

export const saveMappingSchema = z.object({ fields: fieldsSchema });
export type SaveMappingBody = z.infer<typeof saveMappingSchema>;

/** A dry run: with `fields`, the draft on screen; without, the saved mapping. */
export const testSchema = z.object({ fields: fieldsSchema.optional() });
export type TestBody = z.infer<typeof testSchema>;

/** custom_webhooks.mapping as stored. */
const storedMappingSchema = z.object({ fields: z.array(field) });

/** The saved fields; [] when nothing (readable) is saved. */
export function parseMapping(raw: unknown): MappingField[] {
  const parsed = storedMappingSchema.safeParse(raw);
  return parsed.success ? parsed.data.fields : [];
}
