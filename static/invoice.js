(function () {
  'use strict';
  const element = id => document.getElementById(id);
  const token = location.hash.slice(1);
  const refresh = element('invoice-refresh');
  const pay = element('invoice-pay');
  const pdf = element('invoice-pdf');
  let checking = false;
  function safeUrl(value) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['invoice.stripe.com', 'pay.stripe.com', 'files.stripe.com'].includes(url.hostname) || url.username || url.password) throw new Error('Secure checkout is unavailable. Please contact Muzzammil.');
    return url.href;
  }
  async function check() {
    if (checking) return;
    checking = true;
    refresh.disabled = true;
    pay.hidden = true;
    pdf.hidden = true;
    element('payment-help').hidden = true;
    const badge = element('invoice-status');
    badge.textContent = 'Checking';
    badge.classList.remove('paid');
    element('invoice-message').textContent = 'Checking the current invoice balance…';
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      element('invoice-message').textContent = 'Open the complete private invoice link you received, including the part after #.';
      badge.textContent = 'Private link required';
      checking = false;
      return;
    }
    try {
      const response = await fetch('/api/invoice', { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
      const invoice = await response.json();
      if (!response.ok) throw new Error(invoice.error || 'Invoice unavailable. Please try again.');
      const money = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: invoice.currency }).format(value / 100);
      element('invoice-number').textContent = invoice.reference;
      element('invoice-date').textContent = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(invoice.created * 1000));
      element('invoice-description').textContent = invoice.description;
      element('invoice-client').textContent = invoice.clientName || '';
      element('invoice-client-field').hidden = !invoice.clientName;
      element('invoice-hours').textContent = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(invoice.hours);
      element('invoice-rate').textContent = money(invoice.hourlyRate);
      element('invoice-amount').textContent = money(invoice.amount);
      const currency = invoice.currency.toUpperCase();
      element('invoice-total').textContent = `${money(invoice.amount)} ${currency}`;
      element('invoice-remaining').textContent = `${money(invoice.remaining)} ${currency}`;
      element('invoice-contact').href = `mailto:smm321@gmail.com?subject=${encodeURIComponent(`Invoice ${invoice.reference}`)}`;
      pdf.href = safeUrl(invoice.pdfUrl);
      pdf.hidden = false;
      const open = invoice.status === 'open';
      badge.textContent = invoice.paid ? 'Paid' : open ? 'Payment due' : invoice.status === 'void' ? 'Voided' : invoice.status === 'uncollectible' ? 'Closed' : 'Contact Muzzammil';
      badge.classList.toggle('paid', invoice.paid);
      element('invoice-message').textContent = invoice.paid ? 'Thank you. Your payment is confirmed and this invoice is settled.' : open ? `Payment of ${money(invoice.remaining)} ${currency} is due. If you just paid, check again shortly while the payment is confirmed.` : 'Online payment is closed for this invoice. Contact Muzzammil with any questions.';
      if (open && invoice.paymentUrl) {
        pay.href = safeUrl(invoice.paymentUrl);
        pay.textContent = `Pay ${money(invoice.remaining)} ${currency} securely`;
        pay.hidden = false;
        element('payment-help').hidden = false;
      }
      element('invoice-details').hidden = false;
      refresh.hidden = false;
    } catch (error) {
      badge.textContent = 'Status unavailable';
      element('invoice-message').textContent = error.message || 'Invoice unavailable. Please try again.';
      element('invoice-details').hidden = true;
      refresh.hidden = false;
    } finally { checking = false; refresh.disabled = false; }
  }
  element('invoice-print').addEventListener('click', () => window.print());
  refresh.addEventListener('click', check);
  window.addEventListener('pageshow', event => { if (event.persisted) check(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  check();
})();
