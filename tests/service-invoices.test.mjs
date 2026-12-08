import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import vm from 'node:vm';
import { onRequest as admin } from '../functions/api/admin/[[path]].js';
import { onRequestGet as publicInvoice } from '../functions/api/invoice.js';
import { invoiceAmount, invoiceInput } from '../static/invoice-input.js';
import { hash, now, decryptSecret } from '../lib/admin-auth.js';

const origin = 'https://muzzammil.us';
const secret = 'c'.repeat(64);
const cookie = `__Host-artwork_admin=${secret}`;
const payload = () => ({ requestId: crypto.randomUUID(), description: 'Computer cleanup and antivirus installation', hours: '3.5', rate: '50', clientName: 'Example client', clientEmail: 'client@example.com' });
async function fixture() {
  const sql = new DatabaseSync(':memory:');
  for (const name of fs.readdirSync(new URL('../migrations/', import.meta.url)).filter(name => name.endsWith('.sql')).sort()) sql.exec(fs.readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
  const db = { prepare(query) {
    let args = [];
    const statement = {
      bind(...values) { args = values; return statement; },
      async first() { return sql.prepare(query).get(...args) || null; },
      async all() { return { results: sql.prepare(query).all(...args) }; },
      async run() { return { meta: { changes: Number(sql.prepare(query).run(...args).changes) } }; }
    };
    return statement;
  } };
  sql.prepare('INSERT INTO admin_sessions(hash,expires) VALUES(?,?)').run(await hash(secret), now() + 3600);
  return { sql, env: { ARTWORKS_DB: db, ADMIN_ENCRYPTION_KEY: '12'.repeat(32), STRIPE_SECRET_KEY: 'test-placeholder', SITE_ENVIRONMENT: 'production' } };
}
function call(env, path = 'invoices', method = 'GET', body, headers = {}) {
  const url = new URL(`${origin}/api/admin/${path}`);
  return admin({ env, params: { path: url.pathname.replace('/api/admin/', '').split('/') }, request: new Request(url, {
    method, headers: { Cookie: cookie, Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined
  }) });
}
function stripeMock(t, { loseResponse, holdAccount } = {}) {
  const invoices = new Map(), customers = new Map(), items = new Map(), keys = new Map(), calls = [];
  let lost = false;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    assert.ok(String(url).startsWith('https://api.stripe.com/v1/'));
    const path = String(url).replace('https://api.stripe.com/v1/', '');
    const data = options.body;
    calls.push({ path, method: options.method, data });
    const reply = value => new Response(JSON.stringify(value));
    if (path === 'account') {
      if (holdAccount) await holdAccount();
      return reply({ id: 'acct_1TdOdAJfRoNnQ3sF', charges_enabled: true });
    }
    const key = options.headers?.['Idempotency-Key'];
    if (data) assert.ok(key, `Missing idempotency key: ${path}`);
    if (key && keys.has(key)) {
      assert.equal(keys.get(key).body, data.toString());
      return reply(keys.get(key).value);
    }
    let value;
    if (path === 'customers' && data) {
      value = { id: `cus_${customers.size + 1}` }; customers.set(value.id, value);
    } else if (path === 'invoices' && data) {
      assert.equal(data.get('auto_advance'), 'false');
      assert.equal(data.get('collection_method'), 'charge_automatically');
      assert.equal(data.get('pending_invoice_items_behavior'), 'exclude');
      assert.equal(data.get('automatic_tax[enabled]'), 'false');
      assert.equal(data.get('payment_settings[payment_method_types][1]'), 'cashapp');
      value = { id: `in_${invoices.size + 1}`, number: data.get('number'), total: 0, currency: 'usd', amount_remaining: 0, amount_paid: 0, auto_advance: false, status: 'draft', created: now(),
        metadata: { site: data.get('metadata[site]'), reference: data.get('metadata[reference]') }, lines: { data: [] }, customer_email: 'private@example.com' };
      invoices.set(value.id, value);
    } else if (path === 'invoiceitems' && data) {
      const invoice = invoices.get(data.get('invoice'));
      const amount = Number(data.get('unit_amount_decimal'));
      value = { id: `ii_${items.size + 1}` }; items.set(value.id, value);
      invoice.total += amount; invoice.amount_remaining += amount;
      invoice.lines.data.push({ id: value.id, amount, quantity: Number(data.get('quantity')), description: data.get('description') });
    } else if (/^invoices\/in_\d+\/finalize$/.test(path)) {
      value = invoices.get(path.split('/')[1]); value.status = 'open';
      value.invoice_pdf = 'https://pay.stripe.com/invoice/example/pdf'; value.hosted_invoice_url = 'https://invoice.stripe.com/i/example';
    } else if (/^invoices\/in_\d+$/.test(path)) value = invoices.get(path.split('/')[1]);
    else throw new Error(`Unexpected Stripe endpoint: ${path}`);
    if (key) keys.set(key, { body: data.toString(), value: structuredClone(value) });
    if (!lost && loseResponse?.(path)) { lost = true; throw new Error('Connection lost after Stripe accepted the operation'); }
    return reply(value);
  });
  return { invoices, customers, items, calls };
}

test('invoice arithmetic uses decimal cents and rejects unsupported fields and invalid values', () => {
  assert.deepEqual(invoiceAmount('3.5', '50'), { hoursHundredths: 350, hourlyRate: 5000, amount: 17500 });
  assert.equal(invoiceAmount('1.25', '49.99').amount, 6249);
  for (const [hours, rate] of [['0', '50'], ['-1', '50'], ['1e3', '50'], ['1.234', '50'], ['1', 'NaN'], ['10000', '10000'], ['.01', '.01']]) assert.throws(() => invoiceAmount(hours, rate));
  assert.throws(() => invoiceInput({ ...payload(), amount: 1 }), /Unsupported/);
  assert.throws(() => invoiceInput({ ...payload(), clientEmail: 'bad email' }), /email/);
  assert.throws(() => invoiceInput({ ...payload(), description: '' }), /Describe/);
});

test('invoice creation and listing require authentication and same-origin JSON writes', async t => {
  const { env } = await fixture();
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected Stripe request'); });
  assert.equal((await call(env, 'invoices', 'GET', undefined, { Cookie: '' })).status, 401);
  assert.equal((await call(env, 'invoices', 'POST', payload(), { Cookie: '' })).status, 401);
  assert.equal((await call(env, 'invoices', 'POST', payload(), { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(env, 'invoices', 'POST', payload(), { 'Content-Type': 'text/plain' })).status, 400);
  assert.equal((await call(env, 'invoices', 'POST', { ...payload(), hours: -3 })).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test('an authenticated invoice is finalized once with correct hours, price, private link and PDF', async t => {
  const { env, sql } = await fixture(); const stripe = stripeMock(t);
  const input = payload();
  const response = await call(env, 'invoices', 'POST', input);
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const { invoice } = await response.json();
  assert.match(invoice.reference, /^MM-[A-F0-9]{12}$/);
  assert.equal(invoice.amount, 17500); assert.equal(invoice.hours, 3.5); assert.equal(invoice.hourlyRate, 5000);
  assert.equal(invoice.status, 'open'); assert.equal(invoice.pdfUrl, 'https://pay.stripe.com/invoice/example/pdf');
  const token = new URL(invoice.url).hash.slice(1); assert.equal(token.length, 43);
  const row = sql.prepare('SELECT * FROM service_invoices').get();
  assert.equal(row.token_hash, await hash(token)); assert.notEqual(row.token_encrypted, token);
  assert.equal(await decryptSecret(env, row.token_encrypted), token);
  assert.match(stripe.invoices.values().next().value.lines.data[0].description, /3.5 hours at \$50.00\/hour/);
  const count = stripe.calls.length;
  const retry = await call(env, 'invoices', 'POST', input);
  assert.equal((await retry.json()).invoice.reference, invoice.reference);
  assert.equal(stripe.calls.length, count);
  assert.equal(stripe.customers.size, 1); assert.equal(stripe.invoices.size, 1); assert.equal(stripe.items.size, 1);
  assert.equal((await call(env, 'invoices', 'POST', { ...input, hours: '4' })).status, 409);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM service_invoices').get().n, 1);
});

for (const stage of ['invoiceitems', '/finalize']) test(`a lost ${stage} response resumes safely without duplicate financial records`, async t => {
  const { env, sql } = await fixture(); const stripe = stripeMock(t, { loseResponse: path => path.includes(stage) });
  const response = await call(env, 'invoices', 'POST', payload()); assert.equal(response.status, 502);
  const row = sql.prepare('SELECT * FROM service_invoices').get(); assert.equal(row.status, 'creating'); assert.equal(row.lock_token, null);
  const result = await call(env, `invoices/${row.reference}/retry`, 'POST', {}); assert.equal(result.status, 200);
  assert.equal((await result.json()).invoice.status, 'open');
  assert.equal(stripe.customers.size, 1); assert.equal(stripe.invoices.size, 1); assert.equal(stripe.items.size, 1);
  assert.equal(stripe.invoices.values().next().value.total, 17500);
});

test('simultaneous duplicate submissions have one creation worker', async t => {
  const { env, sql } = await fixture();
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const stripe = stripeMock(t, { holdAccount: async () => { entered(); await held; } });
  const input = payload(); const first = call(env, 'invoices', 'POST', input);
  await waiting;
  const second = await call(env, 'invoices', 'POST', input); assert.equal(second.status, 409);
  assert.equal((await second.json()).code, 'invoice_in_progress');
  release(); assert.equal((await first).status, 201);
  assert.equal(stripe.invoices.size, 1); assert.equal(sql.prepare('SELECT count(*) AS n FROM service_invoices').get().n, 1);
});

test('a database invoice is accessible only by its private token and never exposes client email', async t => {
  const { env, sql } = await fixture(); stripeMock(t);
  const { invoice } = await (await call(env, 'invoices', 'POST', payload())).json();
  const request = new Request(origin + '/api/invoice', { headers: { Authorization: `Bearer ${new URL(invoice.url).hash.slice(1)}` } });
  const response = await publicInvoice({ request, env }); assert.equal(response.status, 200);
  const body = await response.json(); assert.equal(body.amount, 17500); assert.equal(body.hours, 3.5); assert.equal(body.clientName, 'Example client');
  assert.equal(JSON.stringify(body).includes('client@example.com'), false); assert.equal(JSON.stringify(body).includes('private@example.com'), false);
  assert.equal((await publicInvoice({ request: new Request(origin + '/api/invoice', { headers: { Authorization: `Bearer ${'z'.repeat(43)}` } }), env })).status, 404);
  sql.exec("UPDATE service_invoices SET status='creating'");
  assert.equal((await publicInvoice({ request, env })).status, 404);
});

test('refresh trusts the Stripe balance and validates the invoice identity before saving', async t => {
  const { env, sql } = await fixture(); const stripe = stripeMock(t);
  const { invoice } = await (await call(env, 'invoices', 'POST', payload())).json();
  const remote = stripe.invoices.values().next().value;
  remote.status = 'paid'; remote.amount_remaining = 0; remote.amount_paid = 17500;
  const response = await call(env, `invoices/${invoice.reference}/refresh`, 'POST', {});
  assert.equal(response.status, 200); assert.equal((await response.json()).invoice.status, 'paid');
  assert.equal(sql.prepare('SELECT remaining_cents FROM service_invoices').get().remaining_cents, 0);
  remote.total = 1;
  assert.equal((await call(env, `invoices/${invoice.reference}/refresh`, 'POST', {})).status, 500);
  assert.equal(sql.prepare('SELECT amount_cents FROM service_invoices').get().amount_cents, 17500);
});

test('unfinished invoices outside Stripe idempotency retention cannot be silently recreated', async t => {
  const { env, sql } = await fixture(); const stripe = stripeMock(t, { loseResponse: path => path === 'customers' });
  await call(env, 'invoices', 'POST', payload());
  const row = sql.prepare('SELECT * FROM service_invoices').get();
  sql.prepare('UPDATE service_invoices SET created_at = ?').run(now() - 24 * 3600);
  const before = stripe.calls.length;
  const response = await call(env, `invoices/${row.reference}/retry`, 'POST', {});
  assert.equal(response.status, 409); assert.equal((await response.json()).code, 'invoice_needs_review'); assert.equal(stripe.calls.length, before);
});

test('invoice history has stable pagination when records have the same creation time', async t => {
  const { env, sql } = await fixture(); stripeMock(t);
  await call(env, 'invoices', 'POST', payload());
  const row = sql.prepare('SELECT * FROM service_invoices').get();
  for (let n = 1; n <= 51; n++) {
    const copy = { ...row, reference: `MM-${n.toString(16).toUpperCase().padStart(12, '0')}`, request_id: crypto.randomUUID(), token_hash: await hash(String(n)), stripe_invoice_id: `in_copy_${n}` };
    const columns = Object.keys(copy);
    sql.prepare(`INSERT INTO service_invoices (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...columns.map(key => copy[key]));
  }
  const first = await (await call(env)).json(); assert.equal(first.invoices.length, 50); assert.ok(first.nextCursor);
  const second = await (await call(env, `invoices?before=${encodeURIComponent(first.nextCursor)}`)).json(); assert.equal(second.invoices.length, 2); assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.invoices, ...second.invoices].map(invoice => invoice.reference)).size, 52);
});

function dashboard(api) {
  const nodes = new Map();
  function element() {
    return { value: '', textContent: '', hidden: false, disabled: false, children: [], listeners: {}, classList: { toggle() {} }, append(...children) { this.children.push(...children); }, replaceChildren(...children) { this.children = children; }, addEventListener(type, handler) { this.listeners[type] = handler; } };
  }
  const get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const form = get('create-invoice');
  form.elements = Object.fromEntries(['description', 'hours', 'rate', 'clientName', 'clientEmail'].map(key => [key, element()]));
  form.elements.rate.value = '50';
  form.reset = () => { for (const field of Object.values(form.elements)) field.value = ''; form.elements.rate.value = '50'; };
  let source = fs.readFileSync(new URL('../admin/invoices.js', import.meta.url), 'utf8').replace(/^import .*\n/, '').replace('export function initializeInvoices', 'function initializeInvoices');
  const context = { document: { getElementById: get, createElement: element }, invoiceAmount, Intl, Date, crypto, navigator: { clipboard: { writeText: async () => {} } }, window: { prompt() {} }, api };
  vm.runInNewContext(source + '\nresult = initializeInvoices({api});', context);
  return { get, form, controller: context.result };
}

test('dashboard calculates totals, creates an invoice and clears private data on sign-out', async () => {
  const calls = [];
  const ui = dashboard(async (path, method, input) => {
    calls.push({ path, method, input });
    return { invoice: { reference: 'MM-ABCDEF123456', requestId: input.requestId, description: input.description, hours: 3.5, hourlyRate: 5000, amount: 17500, remaining: 17500, clientName: input.clientName, clientEmail: '', created: now(), status: 'open', url: origin + '/invoice/#example', pdfUrl: 'https://pay.stripe.com/invoice/example/pdf' } };
  });
  Object.assign(ui.form.elements.description, { value: 'Cleanup' }); ui.form.elements.hours.value = '3.5';
  ui.form.listeners.input(); assert.equal(ui.get('invoice-estimate').textContent, '$175.00 USD'); assert.equal(ui.controller.hasDraft(), true);
  await ui.form.listeners.submit({ preventDefault() {} });
  assert.equal(calls[0].path, 'invoices'); assert.equal(calls[0].input.hours, '3.5'); assert.equal(calls[0].input.rate, '50');
  assert.match(ui.get('invoice-create-message').textContent, /ready/);
  assert.equal(ui.get('invoice-list').children.length, 1); assert.equal(ui.form.elements.description.value, '');
  ui.controller.clear(); assert.equal(ui.controller.hasDraft(), false); assert.equal(ui.get('invoice-list').children[0].textContent, 'Your invoices will appear here after you create one.');
});

test('dashboard retry reuses the same request ID after an uncertain network failure', async () => {
  const ids = []; let attempts = 0;
  const ui = dashboard(async (path, method, input) => {
    if (method !== 'POST') return { invoices: [], nextCursor: null };
    ids.push(input.requestId); attempts++;
    if (attempts === 1) throw new Error('Network interrupted');
    return { invoice: { reference: 'MM-ABCDEF123456', requestId: input.requestId, description: 'Cleanup', hours: 3.5, hourlyRate: 5000, amount: 17500, remaining: 17500, created: now(), status: 'open', url: origin + '/invoice/#example' } };
  });
  ui.form.elements.description.value = 'Cleanup'; ui.form.elements.hours.value = '3.5';
  await ui.form.listeners.submit({ preventDefault() {} });
  await ui.form.listeners.submit({ preventDefault() {} });
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
});

test('imported invoices keep their original Stripe metadata reference while displaying the neutral number', async t => {
  const { env, sql } = await fixture(); const stripe = stripeMock(t);
  const { invoice } = await (await call(env, 'invoices', 'POST', payload())).json();
  sql.prepare('UPDATE service_invoices SET stripe_reference = ?').run('SUP-LEGACY-REFERENCE');
  stripe.invoices.values().next().value.metadata.reference = 'SUP-LEGACY-REFERENCE';
  const refreshed = await call(env, `invoices/${invoice.reference}/refresh`, 'POST', {});
  assert.equal(refreshed.status, 200);
  assert.equal((await refreshed.json()).invoice.reference, invoice.reference);
  const response = await publicInvoice({ env, request: new Request(origin + '/api/invoice', { headers: { Authorization: `Bearer ${new URL(invoice.url).hash.slice(1)}` } }) });
  assert.equal(response.status, 200); assert.equal((await response.json()).reference, invoice.reference);
});

test('an invoice creation response arriving after sign-out cannot restore private links', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = dashboard(async () => waiting);
  ui.form.elements.description.value = 'Cleanup'; ui.form.elements.hours.value = '3.5';
  const submission = ui.form.listeners.submit({ preventDefault() {} });
  ui.controller.clear();
  release({ invoice: { reference: 'MM-ABCDEF123456', description: 'Cleanup', hours: 3.5, hourlyRate: 5000, amount: 17500, remaining: 17500, created: now(), status: 'open', url: origin + '/invoice/#private-link' } });
  await submission;
  assert.equal(ui.controller.hasDraft(), false);
  assert.equal(ui.get('invoice-list').children[0].textContent, 'Your invoices will appear here after you create one.');
  assert.equal(ui.get('invoice-create-message').textContent, '');
});
