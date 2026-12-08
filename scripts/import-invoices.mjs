import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { execute, quote } from './catalog-db.mjs';
import { invoiceRecords } from '../lib/invoice-records.js';
import { stripe } from '../lib/stripe.js';
import { checkedInvoice } from '../lib/service-invoices.js';
import { hash, encryptSecret, now } from '../lib/admin-auth.js';

const { values } = parseArgs({ options: { environment: { type: 'string' } } });
if (!['production', 'staging'].includes(values.environment)) throw new Error('Use --environment production or staging.');
process.loadEnvFile('.env');
const env = JSON.parse(fs.readFileSync(`.admin/${values.environment}-key.json`, 'utf8'));
const account = await stripe(process.env, 'account');
if (account.id !== 'acct_1TdOdAJfRoNnQ3sF') throw new Error('Unexpected Stripe account');
const statements = [];
for (const record of invoiceRecords) {
  const saved = JSON.parse(fs.readFileSync(`.admin/invoices/${record.reference}.json`, 'utf8'));
  if (await hash(saved.token) !== record.tokenHash) throw new Error('Private invoice token does not match');
  const invoice = checkedInvoice(await stripe(process.env, `invoices/${record.invoiceId}`), record);
  const row = {
    reference: record.displayReference, request_id: `legacy-${record.reference}`, fingerprint: await hash(`legacy-${record.reference}`),
    token_hash: record.tokenHash, token_encrypted: await encryptSecret(env, saved.token),
    description: record.description, hours_hundredths: Math.round(record.hours * 100), hourly_rate_cents: record.hourlyRate,
    amount_cents: record.amount, client_name: '', client_email: '', customer_id: typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id || null,
    stripe_invoice_id: invoice.id, stripe_reference: record.reference, stripe_item_id: saved.itemId || null,
    pdf_url: invoice.invoice_pdf, status: invoice.status, remaining_cents: invoice.amount_remaining,
    created_at: invoice.created, updated_at: now(), checked_at: now()
  };
  const literal = value => value === null ? 'NULL' : typeof value === 'number' ? String(value) : quote(value);
  statements.push(`INSERT INTO service_invoices (${Object.keys(row).join(',')}) VALUES (${Object.values(row).map(literal).join(',')}) ON CONFLICT(reference) DO NOTHING;`);
}
execute(`muzzammil-artworks-${values.environment}`, statements.join('\n'), true);
console.log(`Imported ${statements.length} existing invoices into ${values.environment}; existing invoice records were preserved.`);
