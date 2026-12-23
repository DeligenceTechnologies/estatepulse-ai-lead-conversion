/**
 * Creates a RealtyVA staff admin: someone who signs in on the RealtyVA website and is sent on to
 * the admin console. Use it for the first admin; after that, admins can add each other from the
 * console (POST /api/admin/admins).
 *
 *   npm run admin          (reads ADMIN_EMAIL, ADMIN_FIRST_NAME, ADMIN_LAST_NAME, ADMIN_PASSWORD from .env)
 *   npm run admin:create -- --email rohit@realtyva.ai --first Rohit --last Yadav
 *   npm run admin:create -- --email rohit@realtyva.ai --first Rohit --last Yadav --password 'S0me-Strong-Pass'
 *
 * Password: --password, else ADMIN_PASSWORD from the environment, else a strong one is generated
 * and printed once.
 *
 * What it changes (no schema change, no migration): the first time, one organization "RealtyVA
 * Staff" with one role "Admin" (permission platform.admin); then one user in it holding that role.
 * An email that already has an account is refused: a customer is never turned into an admin.
 * Safe to re-run: an existing admin is left as it is.
 */
import 'dotenv/config';
import { randomBytes, randomInt, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';

// Keep in step with src/admin/platform-admin.ts.
const PLATFORM_ADMIN_PERMISSION = 'platform.admin';
const PLATFORM_ORG_NAME = 'RealtyVA Staff';
const PLATFORM_ADMIN_ROLE = {
  name: 'Admin',
  description: 'RealtyVA staff: signs in to the admin console.',
  isSystem: false,
  permissions: [PLATFORM_ADMIN_PERMISSION],
};

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function readArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) fail(`${key} needs a value.`);
    out[key.slice(2)] = value;
    i += 1;
  }
  return out;
}

const scrypt = promisify(scryptCb);

/** Same format as src/common/utils/password.ts, so the normal login accepts it. */
async function hashPassword(password) {
  const salt = randomBytes(12);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function generatePassword(length = 16) {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '@#$%&*!?'];
  const all = sets.join('');
  const chars = sets.map((set) => set[randomInt(set.length)]);
  while (chars.length < length) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  const email = (args.email ?? process.env.ADMIN_EMAIL ?? '').trim().toLowerCase();
  const firstName = (args.first ?? process.env.ADMIN_FIRST_NAME ?? '').trim();
  const lastName = (args.last ?? process.env.ADMIN_LAST_NAME ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Set ADMIN_EMAIL in .env, or pass a valid --email.');
  if (!firstName || !lastName) fail('Set ADMIN_FIRST_NAME and ADMIN_LAST_NAME in .env, or pass --first and --last.');
  if (firstName.length > 100 || lastName.length > 100) fail('Names are at most 100 characters.');

  const given = args.password || process.env.ADMIN_PASSWORD || undefined;
  const password = given ?? generatePassword();
  if (password.length < 8 || password.length > 128) fail('The password must be 8 to 128 characters.');

  if (!process.env.DATABASE_URL) fail('DATABASE_URL is not set.');
  const prisma = new PrismaClient();
  try {
    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true, roles: { select: { role: { select: { permissions: true } } } } },
    });
    if (existing) {
      const isAdmin = existing.roles.some(({ role }) => role.permissions.includes(PLATFORM_ADMIN_PERMISSION));
      if (isAdmin) {
        console.log(`\n✔ ${email} is already an admin. Nothing changed.\n`);
        return;
      }
      fail(`${email} already has a RealtyVA account. Use a different email for the admin.`);
    }

    const passwordHash = await hashPassword(password);
    const { orgCreated } = await prisma.$transaction(async (tx) => {
      let role = await tx.role.findFirst({
        where: { permissions: { has: PLATFORM_ADMIN_PERMISSION } },
        select: { id: true, orgId: true },
        orderBy: { createdAt: 'asc' },
      });
      let orgCreated = false;
      if (!role) {
        const organization = await tx.organization.create({
          data: { name: PLATFORM_ORG_NAME, settings: { create: {} } },
        });
        role = await tx.role.create({
          data: { ...PLATFORM_ADMIN_ROLE, orgId: organization.id },
          select: { id: true, orgId: true },
        });
        orgCreated = true;
      }
      await tx.user.create({
        data: {
          orgId: role.orgId,
          email,
          firstName,
          lastName,
          password: passwordHash,
          emailVerifiedAt: new Date(),
          roles: { create: [{ roleId: role.id }] },
        },
      });
      return { orgCreated };
    });

    console.log(`\n✔ Admin created${orgCreated ? ` (and the "${PLATFORM_ORG_NAME}" organization)` : ''}.`);
    console.log(`  Email    : ${email}`);
    if (!given) console.log(`  Password : ${password}   ← shown only now, save it`);
    console.log('\n  Sign in on the RealtyVA website; you will be taken to the admin console.\n');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
