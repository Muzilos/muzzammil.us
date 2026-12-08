import fs from 'node:fs';
import { stripe } from '../lib/stripe.js';
import { PLANNER_AMOUNT, PLANNER_PRICE_LOOKUP, PLANNER_REFERENCE, isPlannerPrice } from '../lib/planner.js';

process.loadEnvFile('.env');
const file = 'static/planner.json';
const planner = JSON.parse(fs.readFileSync(file, 'utf8'));
if (planner.id !== 'planner-2027' || planner.amount !== PLANNER_AMOUNT || planner.currency !== 'USD') throw new Error('Expected the $17 USD planner.');
const account = await stripe(process.env, 'account');
if (account.id !== 'acct_1TdOdAJfRoNnQ3sF' || !account.charges_enabled) throw new Error('Expected active artwork Stripe account.');

const [product, tax] = await Promise.all([
  stripe(process.env, `products/${planner.checkout.stripeProductId}`),
  stripe(process.env, 'tax/settings')
]);
if (!product.active || product.tax_code !== 'txcd_37060003' || product.metadata?.reference !== PLANNER_REFERENCE) {
  throw new Error('Expected the active planner product.');
}
if (tax.status !== 'active') throw new Error('Stripe Tax must be active for the inclusive checkout.');

const prices = await stripe(process.env, `prices?lookup_keys[]=${PLANNER_PRICE_LOOKUP}&limit=100`);
let price = prices.data.find(candidate => isPlannerPrice(candidate, product.id));
if (!price) price = await stripe(process.env, 'prices', {
  product: product.id, currency: 'usd', unit_amount: String(PLANNER_AMOUNT),
  tax_behavior: 'inclusive', lookup_key: PLANNER_PRICE_LOOKUP,
  'metadata[site]': 'muzzammil.us', 'metadata[kind]': 'planner'
}, `muzz-planner-landforms-2027-price-${PLANNER_AMOUNT}-usd-inclusive-v1`);
if (!isPlannerPrice(price, product.id) || !price.livemode) throw new Error('Unexpected live planner price.');

planner.checkout.enabled = true;
planner.checkout.stripePriceId = price.id;
fs.writeFileSync(file, JSON.stringify(planner, null, 2) + '\n');
console.log(JSON.stringify({ productId: product.id, priceId: price.id, amount: price.unit_amount, chargesMade: 0 }));
