import { stripe } from './stripe.js';
import { hash, encryptSecret, decryptSecret, now } from './admin-auth.js';
import { invoiceInput } from '../static/invoice-input.js';

const accountId = 'acct_1TdOdAJfRoNnQ3sF';
export const invoiceError = (message, status = 400, code) => Object.assign(new Error(message), { status, code });
const referencePattern = /^MM-[A-F0-9]{8,12}$/;
const validStatuses = ['open', 'paid', 'void', 'uncollectible'];
function pdfUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !['invoice.stripe.com', 'pay.stripe.com', 'files.stripe.com'].includes(url.hostname) || url.username || url.password) throw new Error('Unexpected PDF URL');
  return url.href;
}

export function serviceRecord(row) {
  return {
    reference: row.stripe_reference || row.reference, displayReference: row.reference, invoiceId: row.stripe_invoice_id,
    amount: row.amount_cents, currency: 'usd', hours: row.hours_hundredths / 100,
    hourlyRate: row.hourly_rate_cents, description: row.description,
    clientName: row.client_name || ''
  };
}

export function checkedInvoice(invoice, record) {
  if (invoice.id !== record.invoiceId || invoice.metadata?.site !== 'muzzammil.us'
      || invoice.metadata?.reference !== record.reference || invoice.total !== record.amount
      || invoice.currency !== record.currency || !validStatuses.includes(invoice.status)) throw new Error('Unexpected invoice');
  return invoice;
}

export async function adminInvoice(row, env, origin) {
  return {
    ...serviceRecord(row), reference: row.reference, clientEmail: row.client_email, status: row.status,
    requestId: row.request_id, pdfUrl: row.pdf_url ? pdfUrl(row.pdf_url) : null,
    remaining: row.remaining_cents, created: row.created_at, checkedAt: row.checked_at,
    lastError: row.last_error,
    canRetry: row.status === 'creating' && now() - row.created_at < 23 * 3600,
    url: `${origin}/invoice/#${await decryptSecret(env, row.token_encrypted)}`
  };
}

export async function listServiceInvoices(env, origin, cursor) {
  let values = [], where = '';
  if (cursor) {
    const match = /^(\d{1,12}):(MM-[A-F0-9]{8,12})$/.exec(cursor);
    if (!match) throw invoiceError('Invalid invoice page.');
    where = 'WHERE created_at < ? OR (created_at = ? AND reference < ?)';
    values = [Number(match[1]), Number(match[1]), match[2]];
  }
  const { results } = await env.ARTWORKS_DB.prepare(`SELECT * FROM service_invoices ${where} ORDER BY created_at DESC, reference DESC LIMIT 51`).bind(...values).all();
  const rows = results.slice(0, 50);
  return {
    invoices: await Promise.all(rows.map(row => adminInvoice(row, env, origin))),
    nextCursor: results.length > 50 ? `${rows.at(-1).created_at}:${rows.at(-1).reference}` : null
  };
}

export async function newServiceInvoice(env, body) {
  let input;
  try { input = invoiceInput(body); } catch (error) { throw invoiceError(error.message); }
  const fingerprint = await hash(JSON.stringify(input));
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...tokenBytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const reference = `MM-${crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
  await env.ARTWORKS_DB.prepare(`INSERT INTO service_invoices
    (reference, request_id, fingerprint, token_hash, token_encrypted, description, hours_hundredths,
     hourly_rate_cents, amount_cents, client_name, client_email, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(request_id) DO NOTHING`)
    .bind(reference, input.requestId, fingerprint, await hash(token), await encryptSecret(env, token),
      input.description, input.hoursHundredths, input.hourlyRate, input.amount, input.clientName, input.clientEmail, now(), now()).run();
  const row = await env.ARTWORKS_DB.prepare('SELECT * FROM service_invoices WHERE request_id = ?').bind(input.requestId).first();
  if (!row || row.fingerprint !== fingerprint) throw invoiceError('That creation request already belongs to different invoice details. Reload the invoice list before trying again.', 409);
  return finishServiceInvoice(env, row.reference);
}

export async function finishServiceInvoice(env, reference) {
  if (!referencePattern.test(reference)) throw invoiceError('Invoice not found.', 404);
  let row = await env.ARTWORKS_DB.prepare('SELECT * FROM service_invoices WHERE reference = ?').bind(reference).first();
  if (!row) throw invoiceError('Invoice not found.', 404);
  if (row.status !== 'creating') return row;
  if (now() - row.created_at >= 23 * 3600) throw invoiceError('This unfinished invoice needs review in Stripe before it can be retried. Open Stripe and look up its reference.', 409, 'invoice_needs_review');
  const lock = crypto.randomUUID();
  const claimed = await env.ARTWORKS_DB.prepare(`UPDATE service_invoices SET lock_token = ?, lock_expires = ?
    WHERE reference = ? AND status = 'creating' AND (lock_token IS NULL OR lock_expires <= ?) RETURNING *`)
    .bind(lock, now() + 180, reference, now()).first();
  if (!claimed) throw invoiceError('This invoice is being created. Refresh its status in a moment.', 409, 'invoice_in_progress');
  row = claimed;
  const update = async fields => {
    const result = await env.ARTWORKS_DB.prepare(`UPDATE service_invoices SET ${Object.keys(fields).map(key => `${key} = ?`).join(', ')}, updated_at = ? WHERE reference = ? AND lock_token = ?`)
      .bind(...Object.values(fields), now(), reference, lock).run();
    if (!result.meta.changes) throw new Error('Invoice lock expired');
    Object.assign(row, fields);
  };
  const key = stage => `service-invoice-${reference}-${stage}-v1`;
  try {
    const account = await stripe(env, 'account');
    if (account.id !== accountId || !account.charges_enabled) throw new Error('Wrong or inactive Stripe account');
    if (!row.customer_id) {
      const customer = await stripe(env, 'customers', {
        ...(row.client_name ? { name: row.client_name } : {}),
        ...(row.client_email ? { email: row.client_email } : {}),
        description: `Service invoice ${reference}`,
        'metadata[site]': 'muzzammil.us', 'metadata[reference]': reference
      }, key('customer'));
      await update({ customer_id: customer.id });
    }
    if (!row.stripe_invoice_id) {
      const invoice = await stripe(env, 'invoices', {
        customer: row.customer_id, number: reference,
        collection_method: 'charge_automatically', auto_advance: 'false', pending_invoice_items_behavior: 'exclude',
        'automatic_tax[enabled]': 'false',
        description: row.description,
        footer: `Thank you. Questions? smm321@gmail.com. Reference: ${reference}.`,
        'payment_settings[payment_method_types][0]': 'card', 'payment_settings[payment_method_types][1]': 'cashapp',
        'metadata[site]': 'muzzammil.us', 'metadata[environment]': env.SITE_ENVIRONMENT || 'production',
        'metadata[kind]': 'service_invoice', 'metadata[reference]': reference,
        'metadata[hours]': String(row.hours_hundredths / 100), 'metadata[hourly_rate_cents]': String(row.hourly_rate_cents)
      }, key('invoice'));
      await update({ stripe_invoice_id: invoice.id });
    }
    let invoice = await stripe(env, `invoices/${row.stripe_invoice_id}`);
    if (invoice.status === 'draft') {
      if (!row.stripe_item_id) {
        const rate = (row.hourly_rate_cents / 100).toFixed(2);
        const item = await stripe(env, 'invoiceitems', {
          customer: row.customer_id, invoice: row.stripe_invoice_id, currency: 'usd', quantity: '1',
          unit_amount_decimal: String(row.amount_cents),
          description: `${row.description} — ${row.hours_hundredths / 100} hours at $${rate}/hour`,
          'metadata[reference]': reference
        }, key('line'));
        await update({ stripe_item_id: item.id });
      }
      invoice = await stripe(env, `invoices/${row.stripe_invoice_id}`);
      if (invoice.metadata?.reference !== reference || invoice.metadata?.site !== 'muzzammil.us'
          || invoice.number !== reference || invoice.total !== row.amount_cents || invoice.currency !== 'usd'
          || invoice.lines?.data?.length !== 1 || invoice.lines.data[0].amount !== row.amount_cents
          || invoice.lines.data[0].quantity !== 1 || invoice.auto_advance) throw new Error('Draft invoice validation failed');
      invoice = await stripe(env, `invoices/${row.stripe_invoice_id}/finalize`, { auto_advance: 'false' }, key('finalize'));
    }
    checkedInvoice(invoice, serviceRecord(row));
    await update({ status: invoice.status, remaining_cents: invoice.amount_remaining, pdf_url: pdfUrl(invoice.invoice_pdf), last_error: null, checked_at: now() });
    return row;
  } catch {
    await update({ last_error: 'Creation could not finish. Retry this invoice to continue without creating another one.' });
    throw invoiceError('Creation could not finish. Reload the invoice list and retry this invoice.', 502, 'invoice_creation_failed');
  } finally {
    await env.ARTWORKS_DB.prepare('UPDATE service_invoices SET lock_token = NULL, lock_expires = NULL WHERE reference = ? AND lock_token = ?').bind(reference, lock).run();
  }
}

export async function refreshServiceInvoice(env, reference) {
  if (!referencePattern.test(reference)) throw invoiceError('Invoice not found.', 404);
  const row = await env.ARTWORKS_DB.prepare('SELECT * FROM service_invoices WHERE reference = ?').bind(reference).first();
  if (!row) throw invoiceError('Invoice not found.', 404);
  if (row.status === 'creating') return row;
  const invoice = checkedInvoice(await stripe(env, `invoices/${row.stripe_invoice_id}`), serviceRecord(row));
  const pdf = pdfUrl(invoice.invoice_pdf);
  await env.ARTWORKS_DB.prepare('UPDATE service_invoices SET status = ?, remaining_cents = ?, pdf_url = ?, checked_at = ?, updated_at = ? WHERE reference = ?')
    .bind(invoice.status, invoice.amount_remaining, pdf, now(), now(), reference).run();
  return { ...row, status: invoice.status, remaining_cents: invoice.amount_remaining, pdf_url: pdf, checked_at: now() };
}
