import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

process.loadEnvFile('.env');
const reference = 'SUP-20261119-001';
const file = `.admin/invoices/${reference}.json`;
const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
function save() { fs.writeFileSync(file, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 }); }
async function stripe(path, data, key) {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      ...(data ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(key ? { 'Idempotency-Key': `${reference}-renumber-${key}` } : {}) },
    body: data ? new URLSearchParams(data) : undefined,
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`Stripe ${response.status}: ${result.error?.message || 'Request failed'}`);
  return result;
}
const account = await stripe('account');
if (account.id !== 'acct_1TdOdAJfRoNnQ3sF') throw new Error('Wrong Stripe account');
if (!saved.renumber) {
  saved.renumber = { previousInvoiceId: saved.invoiceId, previousNumber: saved.number, number: saved.displayReference || `MM-${randomBytes(4).toString('hex').toUpperCase()}` };
  save();
}
const state = saved.renumber;
let previous = await stripe(`invoices/${state.previousInvoiceId}`);
if (previous.amount_paid !== 0 || previous.total !== 20000 || !['open', 'void'].includes(previous.status)) throw new Error('Only the original unpaid invoice may be replaced');
if (!state.invoiceId) {
  const invoice = await stripe('invoices', {
    customer: saved.customerId, number: state.number,
    collection_method: 'charge_automatically', auto_advance: 'false', pending_invoice_items_behavior: 'exclude',
    description: 'Virus removal and general computer assistance. 4 hours at $50 per hour.',
    footer: `Thank you. Questions? smm321@gmail.com. Reference: ${state.number}.`,
    'payment_settings[payment_method_types][0]': 'card', 'payment_settings[payment_method_types][1]': 'cashapp',
    'metadata[site]': 'muzzammil.us', 'metadata[environment]': 'production',
    'metadata[kind]': 'computer_support', 'metadata[reference]': reference,
    'metadata[hours]': '4', 'metadata[replaces_invoice]': previous.id
  }, 'draft-v1');
  state.invoiceId = invoice.id; save();
}
let invoice = await stripe(`invoices/${state.invoiceId}`);
if (invoice.status === 'draft') {
  if (!state.itemId) {
    const item = await stripe('invoiceitems', {
      customer: saved.customerId, invoice: state.invoiceId, currency: 'usd', quantity: '4', unit_amount_decimal: '5000',
      description: 'Computer support — virus removal and general computer assistance', 'metadata[reference]': reference
    }, 'item-v1');
    state.itemId = item.id; save();
  }
  invoice = await stripe(`invoices/${state.invoiceId}`);
  if (invoice.total !== 20000 || invoice.currency !== 'usd' || invoice.number !== state.number || invoice.lines.data.length !== 1 || invoice.lines.data[0].quantity !== 4) throw new Error('Replacement invoice validation failed');
  // Void the unpaid original before making the replacement payable.
  previous = await stripe(`invoices/${state.previousInvoiceId}`);
  if (previous.status === 'open' && previous.amount_paid === 0) previous = await stripe(`invoices/${previous.id}/void`, {}, 'void-v1');
  if (previous.status !== 'void') throw new Error('Original must be void before finalizing replacement');
  invoice = await stripe(`invoices/${invoice.id}/finalize`, { auto_advance: 'false' }, 'finalize-v1');
}
if (!['open', 'paid'].includes(invoice.status) || invoice.total !== 20000 || invoice.number !== state.number) throw new Error('Replacement not ready');
saved.invoiceId = invoice.id; saved.itemId = state.itemId;
saved.number = invoice.number; saved.displayReference = invoice.number;
saved.hostedInvoiceUrl = invoice.hosted_invoice_url; saved.pdfUrl = invoice.invoice_pdf;
save();
console.log(JSON.stringify({ number: invoice.number, status: invoice.status, originalStatus: previous.status, amount: invoice.total }));
