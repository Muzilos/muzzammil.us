import fs from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';

process.loadEnvFile('.env');
const reference = 'SUP-20261125-CLEANUP';
const hours = 3.5;
const hourlyRate = 5000;
const amount = hours * hourlyRate;
const description = 'Computer cleanup and antivirus installation';
const directory = '.admin/invoices';
const privateFile = `${directory}/${reference}.json`;
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const saved = fs.existsSync(privateFile) ? JSON.parse(fs.readFileSync(privateFile, 'utf8')) : {};
function save() { fs.writeFileSync(privateFile, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 }); }
async function stripe(path, data, key) {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      ...(data ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(key ? { 'Idempotency-Key': `${reference}-${key}` } : {}) },
    body: data ? new URLSearchParams(data) : undefined,
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`Stripe ${response.status}: ${result.error?.message || 'Request failed'}`);
  return result;
}
const account = await stripe('account');
if (account.id !== 'acct_1TdOdAJfRoNnQ3sF' || !account.charges_enabled) throw new Error('Expected the existing active Stripe account.');
if (!saved.token || !saved.displayReference) {
  saved.token ||= randomBytes(32).toString('base64url');
  saved.displayReference ||= `MM-${randomBytes(4).toString('hex').toUpperCase()}`;
  save();
}
if (!saved.customerId) {
  const customer = await stripe('customers', {
    description: `Recipient not specified — computer support invoice ${saved.displayReference}`,
    'metadata[site]': 'muzzammil.us', 'metadata[reference]': reference
  }, 'customer-v1');
  saved.customerId = customer.id; save();
}
if (!saved.invoiceId) {
  const invoice = await stripe('invoices', {
    customer: saved.customerId, number: saved.displayReference,
    // No recipient email or stored payment method; the recipient pays on the hosted page.
    collection_method: 'charge_automatically', auto_advance: 'false', pending_invoice_items_behavior: 'exclude',
    description: `${description}. ${hours} hours at $50 per hour.`,
    footer: `Thank you. Questions? smm321@gmail.com. Reference: ${saved.displayReference}.`,
    'payment_settings[payment_method_types][0]': 'card',
    'payment_settings[payment_method_types][1]': 'cashapp',
    'metadata[site]': 'muzzammil.us', 'metadata[environment]': 'production',
    'metadata[kind]': 'computer_support', 'metadata[reference]': reference,
    'metadata[hours]': String(hours), 'metadata[hourly_rate_cents]': String(hourlyRate)
  }, 'invoice-v1');
  saved.invoiceId = invoice.id; save();
}
let invoice = await stripe(`invoices/${saved.invoiceId}`);
if (invoice.status === 'draft') {
  if (!saved.itemId) {
    // Stripe quantities are whole numbers. Describe the fractional hours explicitly
    // on one service line so the PDF still shows 3.5 hours at the approved rate.
    const item = await stripe('invoiceitems', {
      customer: saved.customerId, invoice: saved.invoiceId, currency: 'usd',
      quantity: '1', unit_amount_decimal: String(amount),
      description: `${description} — ${hours} hours at $50/hour`,
      'metadata[reference]': reference, 'metadata[hours]': String(hours)
    }, 'line-v1');
    saved.itemId = item.id; save();
  }
  invoice = await stripe(`invoices/${saved.invoiceId}`);
  if (invoice.total !== amount || invoice.currency !== 'usd' || invoice.number !== saved.displayReference
      || invoice.lines.data.length !== 1 || invoice.lines.data[0].quantity !== 1
      || invoice.lines.data[0].amount !== amount || !invoice.lines.data[0].description.includes('3.5 hours at $50/hour')) {
    throw new Error('Invoice must total exactly $175 for 3.5 hours at $50/hour before finalizing.');
  }
  invoice = await stripe(`invoices/${saved.invoiceId}/finalize`, { auto_advance: 'false' }, 'finalize-v1');
}
if (invoice.total !== amount || invoice.currency !== 'usd' || invoice.number !== saved.displayReference
    || invoice.metadata?.reference !== reference || invoice.auto_advance
    || !['open', 'paid'].includes(invoice.status) || !invoice.hosted_invoice_url || !invoice.invoice_pdf) {
  throw new Error('Invoice not ready.');
}
saved.number = invoice.number;
saved.url = `https://muzzammil.us/invoice/#${saved.token}`;
saved.hostedInvoiceUrl = invoice.hosted_invoice_url; saved.pdfUrl = invoice.invoice_pdf;
save();
fs.writeFileSync('lib/cleanup-invoice-record.js', '// The access token is held privately in .admin/invoices, never in public assets.\nexport const cleanupInvoice = ' + JSON.stringify({
  reference, invoiceId: invoice.id, tokenHash: createHash('sha256').update(saved.token).digest('hex'),
  amount, currency: 'usd', displayReference: saved.displayReference, hours, hourlyRate, description
}, null, 2) + ';\n');
fs.mkdirSync('production/invoices', { recursive: true });
const pdf = await fetch(invoice.invoice_pdf, { signal: AbortSignal.timeout(20000) });
if (!pdf.ok) throw new Error('Invoice created; PDF download failed. Rerun to retry.');
const bytes = Buffer.from(await pdf.arrayBuffer());
if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('Expected a PDF.');
fs.writeFileSync(`production/invoices/${invoice.number}.pdf`, bytes);
console.log(JSON.stringify({ number: invoice.number, invoiceId: invoice.id, amount: invoice.total, hours, hourlyRate, status: invoice.status, websiteUrl: saved.url, pdfFile: `production/invoices/${invoice.number}.pdf`, emailed: false }));
