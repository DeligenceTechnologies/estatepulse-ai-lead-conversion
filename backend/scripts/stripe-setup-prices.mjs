#!/usr/bin/env node
/**
 * Makes the monthly Stripe Prices for the paid plans, from the plan catalog in the database, and prints
 * the lines for the .env. Safe to run again: a plan whose price already exists in Stripe is reused, and a
 * plan whose price changed in the admin console gets a new Stripe Price (Stripe prices cannot be edited).
 *
 *   node scripts/stripe-setup-prices.mjs            test mode (an sk_test_ key)
 *   node scripts/stripe-setup-prices.mjs --live     live mode, on purpose
 *   node scripts/stripe-setup-prices.mjs --check    only says what it would do
 *
 * Reads STRIPE_SECRET_KEY and DATABASE_URL from the .env. Changes nothing in the database.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import Stripe from 'stripe';

const args = new Set(process.argv.slice(2));
const key = process.env.STRIPE_SECRET_KEY ?? '';
const live = key.startsWith('sk_live_') || key.startsWith('rk_live_');
if (!key) fail('STRIPE_SECRET_KEY is not set in the .env.');
if (live && !args.has('--live')) fail('This is a live Stripe key. Run again with --live if you mean to make real prices.');
if (!live && args.has('--live')) fail('--live was given, but STRIPE_SECRET_KEY is a test key.');

const PAID = ['starter', 'team', 'brokerage'];
const stripe = new Stripe(key, { maxNetworkRetries: 2, timeout: 20_000, appInfo: { name: 'RealtyVA' } });
const prisma = new PrismaClient();
const check = args.has('--check');

try {
  const plans = await prisma.billingPlan.findMany({ where: { key: { in: PAID } }, orderBy: { sortOrder: 'asc' } });
  if (plans.length !== PAID.length) fail(`Expected ${PAID.length} paid plans in billing_plans, found ${plans.length}. Run the migrations first.`);
  console.log(`Stripe ${live ? 'LIVE' : 'test'} mode${check ? ' (check only)' : ''}\n`);
  const lines = [];
  for (const plan of plans) {
    const currency = plan.currency.toLowerCase();
    // One lookup key per plan and amount: a new amount is a new price, the old one stays for whoever pays it.
    const lookupKey = `realtyva_${plan.key}_monthly_${plan.priceCents}_${currency}`;
    const found = (await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 })).data[0];
    let price = found;
    if (!price && !check) {
      const productId = `realtyva_plan_${plan.key}`;
      const product = await stripe.products.retrieve(productId).catch((e) => (e?.code === 'resource_missing' ? null : Promise.reject(e)));
      if (!product) await stripe.products.create({ id: productId, name: `RealtyVA ${plan.name}`, metadata: { plan: plan.key } });
      else if (!product.active) await stripe.products.update(productId, { active: true });
      price = await stripe.prices.create(
        { product: productId, currency, unit_amount: plan.priceCents, recurring: { interval: 'month', interval_count: 1 }, lookup_key: lookupKey, nickname: `${plan.name} monthly`, metadata: { plan: plan.key } },
        { idempotencyKey: `price:${lookupKey}` },
      );
    }
    const amount = `$${(plan.priceCents / 100).toFixed(2)}/month`;
    console.log(`${plan.name.padEnd(10)} ${amount.padEnd(16)} ${price ? `${price.id}${found ? '  (already there)' : '  (created)'}` : 'would be created'}`);
    if (price) lines.push(`STRIPE_${plan.key.toUpperCase()}_MONTHLY_PRICE_ID=${price.id}`);
  }
  if (lines.length) console.log(`\nPut these in backend/.env, with BILLING_CURRENCY=usd and BILLING_CHECKOUT_ENABLED=1, then restart the backend:\n\n${lines.join('\n')}\n`);
} catch (error) {
  fail(error?.message ?? String(error));
} finally {
  await prisma.$disconnect();
}

function fail(message) {
  console.error(`stripe-setup-prices: ${message}`);
  process.exit(1);
}
