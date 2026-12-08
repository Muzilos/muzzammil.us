import { json, stripe } from '../../lib/stripe.js';
import { invoiceRecords } from '../../lib/invoice-records.js';
import { serviceRecord } from '../../lib/service-invoices.js';

function reply(body, status = 200) {
  const response = json(body, status);
  response.headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}

function stripeUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !['invoice.stripe.com', 'pay.stripe.com', 'files.stripe.com'].includes(url.hostname) || url.username || url.password) throw new Error('Invalid invoice URL');
  return url.href;
}

export async function onRequestGet({ request, env }) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('Authorization') || '')?.[1];
  if (!token) return reply({ error: 'Open the complete private invoice link you received.' }, 404);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  try {
    let record = invoiceRecords.find(invoice => invoice.tokenHash === hash);
    if (!record && env.ARTWORKS_DB) {
      const row = await env.ARTWORKS_DB.prepare("SELECT * FROM service_invoices WHERE token_hash = ? AND status != 'creating'").bind(hash).first();
      if (row) record = serviceRecord(row);
    }
    if (!record) return reply({ error: 'This invoice link is not valid.' }, 404);
    const invoice = await stripe(env, `invoices/${record.invoiceId}`);
    if (invoice.id !== record.invoiceId || invoice.metadata?.site !== 'muzzammil.us' || invoice.metadata?.reference !== record.reference || invoice.total !== record.amount || invoice.currency !== record.currency || !['open', 'paid', 'void', 'uncollectible'].includes(invoice.status)) throw new Error('Unexpected invoice');
    const paid = invoice.status === 'paid' && invoice.amount_remaining === 0 && invoice.amount_paid === record.amount;
    return reply({
      reference: record.displayReference || invoice.number, number: invoice.number,
      created: invoice.created, status: invoice.status, paid,
      amount: invoice.total, remaining: invoice.amount_remaining, currency: invoice.currency,
      description: record.description,
      hours: record.hours, hourlyRate: record.hourlyRate,
      clientName: record.clientName || undefined,
      paymentUrl: invoice.status === 'open' && invoice.amount_remaining > 0 ? stripeUrl(invoice.hosted_invoice_url) : null,
      pdfUrl: stripeUrl(invoice.invoice_pdf)
    });
  } catch {
    return reply({ error: 'The invoice could not be checked. Please try again or contact smm321@gmail.com.' }, 502);
  }
}

export function onRequest(context) {
  if (context.request.method === 'GET') return onRequestGet(context);
  const response = reply({ error: 'Method not allowed.' }, 405);
  response.headers.set('Allow', 'GET');
  return response;
}
