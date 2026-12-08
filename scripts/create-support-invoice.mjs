import fs from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';

process.loadEnvFile('.env');
const directory = '.admin/invoices';
const reference = 'SUP-20261119-001';
const privateFile = `${directory}/${reference}.json`;
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const saved = fs.existsSync(privateFile) ? JSON.parse(fs.readFileSync(privateFile, 'utf8')) : {};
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
function save() { fs.writeFileSync(privateFile, JSON.stringify(saved, null, 2) + '\n', { mode: 0o600 }); }
const account = await stripe('account');
if (account.id !== 'acct_1TdOdAJfRoNnQ3sF' || !account.charges_enabled) throw new Error('Expected the existing active Stripe account.');
if (!saved.token) { saved.token = randomBytes(32).toString('base64url'); save(); }
if (!saved.customerId) {
  const customer = await stripe('customers', {
    description: `Recipient not specified — computer support invoice ${reference}`,
    'metadata[site]': 'muzzammil.us', 'metadata[reference]': reference
  }, 'customer-v1');
  saved.customerId = customer.id; save();
}
if (!saved.invoiceId) {
  const invoice = await stripe('invoices', {
    // No recipient email was supplied. Keep collection manual with auto_advance
    // disabled; the customer pays through the hosted page without an email send.
    customer: saved.customerId, collection_method: 'charge_automatically',
    auto_advance: 'false', pending_invoice_items_behavior: 'exclude',
    description: 'Virus removal and general computer assistance. 4 hours at $50 per hour. Client details not provided.',
    ...(saved.displayReference ? { number: saved.displayReference } : {}),
    footer: `Thank you. Questions? smm321@gmail.com. Reference: ${saved.displayReference || reference}.`,
    'custom_fields[0][name]': 'Service reference', 'custom_fields[0][value]': saved.displayReference || reference,
    'payment_settings[payment_method_types][0]': 'card',
    'payment_settings[payment_method_types][1]': 'cashapp',
    'metadata[site]': 'muzzammil.us', 'metadata[environment]': 'production',
    'metadata[kind]': 'computer_support', 'metadata[reference]': reference,
    'metadata[hours]': '4'
  }, 'invoice-v2');
  saved.invoiceId = invoice.id; save();
}
let invoice = await stripe(`invoices/${saved.invoiceId}`);
if (invoice.status === 'draft') {
  if (!saved.itemId) {
    const item = await stripe('invoiceitems', {
      customer: saved.customerId, invoice: saved.invoiceId, currency: 'usd',
      quantity: '4', unit_amount_decimal: '5000',
      description: 'Computer support — virus removal and general computer assistance',
      'metadata[reference]': reference
    }, 'line-v1');
    saved.itemId = item.id; save();
  }
  invoice = await stripe(`invoices/${saved.invoiceId}`);
  if (invoice.total !== 20000 || invoice.currency !== 'usd' || invoice.lines.data.length !== 1 || invoice.lines.data[0].quantity !== 4) throw new Error('Invoice must total exactly $200 for four hours before finalizing.');
  invoice = await stripe(`invoices/${saved.invoiceId}/finalize`, { auto_advance: 'false' }, 'finalize-v1');
}
if (invoice.total !== 20000 || invoice.currency !== 'usd' || !['open', 'paid'].includes(invoice.status) || !invoice.hosted_invoice_url || !invoice.invoice_pdf) throw new Error('Invoice not ready.');
saved.number = invoice.number;
saved.url = `https://muzzammil.us/invoice/#${saved.token}`;
saved.hostedInvoiceUrl = invoice.hosted_invoice_url;
saved.pdfUrl = invoice.invoice_pdf;
save();
fs.writeFileSync('lib/support-invoice-record.js', '// The access token is held privately in .admin/invoices, never in public assets.\nexport const supportInvoice = ' + JSON.stringify({
  reference, invoiceId: invoice.id, tokenHash: createHash('sha256').update(saved.token).digest('hex'), amount: 20000, currency: 'usd',
  ...(saved.displayReference ? { displayReference: saved.displayReference } : {}),
  hours: 4, hourlyRate: 5000, description: 'Virus removal and general computer assistance'
}, null, 2) + ';\n');
fs.mkdirSync('production/invoices', { recursive: true });
const pdf = await fetch(invoice.invoice_pdf, { signal: AbortSignal.timeout(20000) });
if (!pdf.ok) throw new Error('Invoice created; PDF download failed. Rerun to retry.');
const bytes = Buffer.from(await pdf.arrayBuffer());
if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('Expected a PDF.');
fs.writeFileSync(`production/invoices/${invoice.number}.pdf`, bytes);
console.log(JSON.stringify({ reference, invoiceId: invoice.id, number: invoice.number, amount: invoice.total, status: invoice.status, websiteUrl: saved.url, pdfFile: `production/invoices/${invoice.number}.pdf`, emailed: false }));
