import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { onRequest } from '../functions/api/invoice.js';
import { supportInvoice } from '../lib/support-invoice-record.js';
import { cleanupInvoice } from '../lib/cleanup-invoice-record.js';

const token = 'a'.repeat(43);
const cleanupToken = 'b'.repeat(43);
const originalHash = supportInvoice.tokenHash;
const originalCleanupHash = cleanupInvoice.tokenHash;
beforeEach(() => {
  supportInvoice.tokenHash = createHash('sha256').update(token).digest('hex');
  cleanupInvoice.tokenHash = createHash('sha256').update(cleanupToken).digest('hex');
});
afterEach(() => {
  supportInvoice.tokenHash = originalHash;
  cleanupInvoice.tokenHash = originalCleanupHash;
});
const env = { STRIPE_SECRET_KEY: 'local-test-placeholder' };
const request = (authorization = `Bearer ${token}`, method = 'GET') => new Request('https://muzzammil.us/api/invoice', { method, headers: authorization ? { Authorization: authorization } : {} });
const invoice = {
  id: supportInvoice.invoiceId, total: 20000, amount_remaining: 20000, amount_paid: 0,
  currency: 'usd', status: 'open', number: 'SUP-EXAMPLE', created: 1795104000,
  hosted_invoice_url: 'https://invoice.stripe.com/i/example', invoice_pdf: 'https://pay.stripe.com/invoice/example/pdf',
  metadata: { site: 'muzzammil.us', reference: supportInvoice.reference },
  customer_email: 'private@example.com', customer_address: { line1: 'Private address' }
};
const result = data => new Response(JSON.stringify(data));

test('private invoice rejects missing, malformed and wrong tokens before contacting Stripe', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request'); });
  for (const auth of ['', 'Bearer short', `Bearer ${'x'.repeat(43)}`]) {
    assert.equal((await onRequest({ request: request(auth), env })).status, 404);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await onRequest({ request: request(undefined, 'POST'), env })).status, 405);
});

test('invoice exposes only the fixed service summary and verified Stripe links', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, `https://api.stripe.com/v1/invoices/${supportInvoice.invoiceId}`);
    return result(invoice);
  });
  const response = await onRequest({ request: request(), env });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert.match(response.headers.get('X-Robots-Tag'), /noindex/);
  const body = await response.json();
  assert.equal(body.amount, 20000);
  assert.equal(body.hours, 4);
  assert.equal(body.hourlyRate, 5000);
  assert.equal(body.paymentUrl, invoice.hosted_invoice_url);
  assert.equal(body.paid, false);
  assert.equal(body.reference, supportInvoice.displayReference);
  assert.equal(JSON.stringify(body).includes('private@example.com'), false);
  assert.equal(JSON.stringify(body).includes('Private address'), false);
});

test('paid invoices require a fully settled $200 balance and never offer another payment', async t => {
  let value;
  t.mock.method(globalThis, 'fetch', async () => result(value));
  for (const [amount_paid, amount_remaining, paid] of [[0, 0, false], [20000, 1, false], [20000, 0, true]]) {
    value = { ...invoice, status: 'paid', amount_paid, amount_remaining };
    const body = await (await onRequest({ request: request(), env })).json();
    assert.equal(body.paid, paid);
    assert.equal(body.paymentUrl, null);
  }
  for (const status of ['void', 'uncollectible']) {
    value = { ...invoice, status };
    const body = await (await onRequest({ request: request(), env })).json();
    assert.equal(body.paid, false);
    assert.equal(body.paymentUrl, null);
  }
});

test('invoice fails closed on wrong metadata, altered price, unfinalized invoices and unsafe payment links', async t => {
  let value;
  t.mock.method(globalThis, 'fetch', async () => result(value));
  for (const change of [
    { metadata: { ...invoice.metadata, site: 'another-site' } },
    { metadata: { ...invoice.metadata, reference: 'another-invoice' } },
    { total: 1 }, { currency: 'eur' }, { status: 'draft' },
    { hosted_invoice_url: 'https://invoice.stripe.com.evil.example/steal' },
    { invoice_pdf: 'javascript:alert(1)' }
  ]) {
    value = { ...invoice, ...change };
    assert.equal((await onRequest({ request: request(), env })).status, 502);
  }
});

test('Stripe failure keeps the invoice unconfirmed without exposing server details', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('private-server-detail'); });
  const response = await onRequest({ request: request(), env });
  assert.equal(response.status, 502);
  assert.equal(JSON.stringify(await response.json()).includes('private-server-detail'), false);
});

function browser(response, accessToken = token) {
  const elements = new Map();
  const listeners = new Map();
  let resolve;
  const finished = new Promise(r => { resolve = r; });
  const document = {
    hidden: false,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { hidden: true, textContent: '', href: '', classList: { remove() {}, toggle() {} }, addEventListener(event, handler) { listeners.set(`${id}:${event}`, handler); } });
      return elements.get(id);
    },
    addEventListener() {}
  };
  const fetches = [];
  vm.runInNewContext(readFileSync(new URL('../static/invoice.js', import.meta.url), 'utf8'), {
    document, location: { hash: `#${accessToken}` }, URL, Intl, Date,
    window: { addEventListener() {}, print() {} },
    async fetch(url, options) { fetches.push({ url, options }); return { ok: true, async json() { setImmediate(resolve); return response; } }; }
  });
  return { document, fetches, finished };
}

test('invoice browser uses a bearer header, displays verified paid state and hides checkout', async () => {
  const page = browser({ ...invoice, amount: supportInvoice.amount, hours: supportInvoice.hours, hourlyRate: supportInvoice.hourlyRate, paid: true, remaining: 0, reference: supportInvoice.displayReference, paymentUrl: null, pdfUrl: invoice.invoice_pdf });
  await page.finished;
  assert.equal(page.fetches[0].url, '/api/invoice');
  assert.equal(page.fetches[0].options.headers.Authorization, `Bearer ${token}`);
  assert.equal(page.document.getElementById('invoice-status').textContent, 'Paid');
  assert.equal(page.document.getElementById('invoice-pay').hidden, true);
  assert.equal(page.document.getElementById('invoice-remaining').textContent, '$0.00 USD');
  assert.equal(page.document.getElementById('invoice-number').textContent, supportInvoice.displayReference);
  assert.equal(page.document.getElementById('invoice-hours').textContent, '4');
  assert.equal(page.document.getElementById('invoice-rate').textContent, '$50.00');
  assert.equal(page.document.getElementById('invoice-total').textContent, '$200.00 USD');
});

test('public invoice assets contain no private access token', () => {
  assert.equal(createHash('sha256').update(token).digest('hex'), supportInvoice.tokenHash);
  for (const file of ['invoice/index.html', 'static/invoice.js', 'static/invoice.css', 'lib/support-invoice-record.js', 'lib/cleanup-invoice-record.js', 'lib/invoice-records.js']) {
    const content = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.equal(content.includes(token), false);
    assert.equal(content.includes(cleanupToken), false);
  }
});

const cleanup = {
  ...invoice, id: cleanupInvoice.invoiceId, number: cleanupInvoice.displayReference,
  total: 17500, amount_remaining: 17500,
  metadata: { site: 'muzzammil.us', reference: cleanupInvoice.reference }
};

test('the new private token selects only the $175 cleanup and antivirus invoice', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, `https://api.stripe.com/v1/invoices/${cleanupInvoice.invoiceId}`);
    return result(cleanup);
  });
  const response = await onRequest({ request: request(`Bearer ${cleanupToken}`), env });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.reference, cleanupInvoice.displayReference);
  assert.equal(body.number, cleanupInvoice.displayReference);
  assert.equal(body.amount, 17500);
  assert.equal(body.remaining, 17500);
  assert.equal(body.hours, 3.5);
  assert.equal(body.hourlyRate, 5000);
  assert.equal(body.description, 'Computer cleanup and antivirus installation');
  assert.equal(body.paid, false);
  assert.notEqual(body.reference, supportInvoice.displayReference);
});

test('a token cannot return the other invoice or its payment links', async t => {
  let value;
  t.mock.method(globalThis, 'fetch', async () => result(value));
  for (const [accessToken, mismatchedInvoice] of [[token, cleanup], [cleanupToken, invoice]]) {
    value = mismatchedInvoice;
    const response = await onRequest({ request: request(`Bearer ${accessToken}`), env });
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.paymentUrl, undefined);
    assert.equal(body.pdfUrl, undefined);
  }
});

test('the new invoice is only marked paid after its full $175 is settled', async t => {
  let value;
  t.mock.method(globalThis, 'fetch', async () => result(value));
  for (const [amount_paid, amount_remaining, paid] of [[17499, 0, false], [17500, 1, false], [17500, 0, true]]) {
    value = { ...cleanup, status: 'paid', amount_paid, amount_remaining };
    const body = await (await onRequest({ request: request(`Bearer ${cleanupToken}`), env })).json();
    assert.equal(body.paid, paid);
    assert.equal(body.paymentUrl, null);
  }
});

test('the invoice page renders fractional hours and the matching amount from the verified summary', async () => {
  const page = browser({
    ...cleanup, reference: cleanupInvoice.displayReference, hours: 3.5, hourlyRate: 5000,
    amount: 17500, remaining: 17500, paid: false,
    description: cleanupInvoice.description, paymentUrl: cleanup.hosted_invoice_url, pdfUrl: cleanup.invoice_pdf
  }, cleanupToken);
  await page.finished;
  assert.equal(page.fetches[0].options.headers.Authorization, `Bearer ${cleanupToken}`);
  for (const [id, expected] of [
    ['invoice-hours', '3.5'], ['invoice-rate', '$50.00'], ['invoice-amount', '$175.00'],
    ['invoice-total', '$175.00 USD'], ['invoice-remaining', '$175.00 USD'],
    ['invoice-description', 'Computer cleanup and antivirus installation'],
    ['invoice-pay', 'Pay $175.00 USD securely']
  ]) assert.equal(page.document.getElementById(id).textContent, expected);
  assert.equal(page.document.getElementById('invoice-pay').hidden, false);
});
