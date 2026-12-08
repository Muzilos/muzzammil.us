import { invoiceAmount } from '/static/invoice-input.js?v=20261125-invoices-1';

export function initializeInvoices({ api }) {
  const $ = id => document.getElementById(id);
  const form = $('create-invoice');
  const money = amount => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount / 100);
  let invoices = [], cursor = null, pendingSubmission = null, busy = false, generation = 0;
  const notify = (id, text, error = false) => { $(id).textContent = text; $(id).classList.toggle('error', error); };
  function estimate() {
    try { $('invoice-estimate').textContent = `${money(invoiceAmount(form.elements.hours.value, form.elements.rate.value).amount)} USD`; }
    catch { $('invoice-estimate').textContent = 'Enter valid hours and rate'; }
  }
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function render() {
    $('invoice-count').textContent = `${invoices.length} loaded`;
    $('invoice-load-more').hidden = !cursor;
    $('invoice-list').replaceChildren(...invoices.map(invoice => {
      const card = node('article', undefined, 'invoice-record card');
      const heading = node('div', undefined, 'invoice-list-heading');
      heading.append(node('h3', invoice.reference), node('span', invoice.status === 'creating' ? 'Needs completion' : invoice.status === 'paid' ? 'Paid' : invoice.status === 'open' ? 'Payment due' : invoice.status === 'void' ? 'Voided' : 'Closed', `invoice-status ${invoice.status}`));
      card.append(heading, node('p', invoice.description), node('p', `${invoice.clientName || 'Client not specified'}${invoice.clientEmail ? ` · ${invoice.clientEmail}` : ''}`, 'note'));
      card.append(node('p', `${invoice.hours} hours × ${money(invoice.hourlyRate)} · ${money(invoice.amount)} USD`, 'invoice-record-total'));
      const date = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(invoice.created * 1000));
      card.append(node('p', `Issued ${date}${invoice.remaining !== null ? ` · Remaining ${money(invoice.remaining)}` : ''}`, 'note'));
      if (invoice.lastError) card.append(node('p', invoice.lastError, 'error'));
      if (invoice.status === 'creating' && !invoice.canRetry) card.append(node('p', 'This unfinished invoice needs review in Stripe before it can be retried.', 'note'));
      const actions = node('div', undefined, 'actions');
      const action = (text, handler) => {
        const button = node('button', text, 'secondary'); button.type = 'button';
        button.addEventListener('click', async () => {
          button.disabled = true;
          try { await handler(); }
          catch (error) { notify('invoice-list-message', error.message, true); }
          finally { button.disabled = false; }
        });
        actions.append(button);
      };
      if (invoice.status !== 'creating') {
        const link = node('a', 'Open invoice'); link.href = invoice.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; actions.append(link);
        if (invoice.pdfUrl) {
          const pdf = node('a', 'Download PDF'); pdf.href = invoice.pdfUrl; pdf.target = '_blank'; pdf.rel = 'noopener noreferrer'; actions.append(pdf);
        }
        action('Copy private link', async () => {
          try { await navigator.clipboard.writeText(invoice.url); notify('invoice-list-message', `Private link copied for ${invoice.reference}.`); }
          catch { window.prompt('Copy this private invoice link:', invoice.url); }
        });
        action('Check payment status', async () => {
          const result = await api(`invoices/${invoice.reference}/refresh`, 'POST', {});
          invoices = invoices.map(row => row.reference === invoice.reference ? result.invoice : row); render();
          notify('invoice-list-message', `Updated ${invoice.reference}.`);
        });
      } else if (invoice.canRetry) {
        action('Finish creating invoice', async () => {
          notify('invoice-list-message', `Finishing ${invoice.reference}…`);
          const result = await api(`invoices/${invoice.reference}/retry`, 'POST', {});
          if (pendingSubmission?.requestId === result.invoice.requestId) { pendingSubmission = null; form.reset(); estimate(); }
          invoices = invoices.map(row => row.reference === invoice.reference ? result.invoice : row); render();
          notify('invoice-list-message', `${invoice.reference} is ready to share.`);
        });
      }
      card.append(actions);
      return card;
    }));
    if (!invoices.length) $('invoice-list').append(node('p', 'Your invoices will appear here after you create one.', 'note'));
  }
  async function load(append = false) {
    const current = generation;
    const result = await api(`invoices${append && cursor ? `?before=${encodeURIComponent(cursor)}` : ''}`);
    if (current !== generation) return;
    invoices = append ? [...invoices, ...result.invoices.filter(row => !invoices.some(existing => existing.reference === row.reference))] : result.invoices;
    cursor = result.nextCursor; render();
    if (pendingSubmission && invoices.some(row => row.requestId === pendingSubmission.requestId && row.status !== 'creating')) {
      pendingSubmission = null; form.reset(); estimate();
    }
  }
  form.addEventListener('input', estimate);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const details = Object.fromEntries(['description', 'hours', 'rate', 'clientName', 'clientEmail'].map(key => [key, form.elements[key].value]));
    if (pendingSubmission && JSON.stringify(details) !== JSON.stringify(pendingSubmission.details)) {
      notify('invoice-create-message', 'A previous creation request may still be in progress. Refresh the invoice list and finish that invoice before changing these details.', true);
      return;
    }
    pendingSubmission ||= { requestId: crypto.randomUUID(), details };
    const current = generation;
    busy = true; $('invoice-create-button').disabled = true;
    notify('invoice-create-message', 'Creating your invoice…');
    try {
      const result = await api('invoices', 'POST', { requestId: pendingSubmission.requestId, ...details });
      if (current !== generation) return;
      pendingSubmission = null; form.reset(); estimate();
      invoices = [result.invoice, ...invoices.filter(row => row.reference !== result.invoice.reference)]; render();
      notify('invoice-create-message', `${result.invoice.reference} is ready. Copy its private link from Your invoices.`);
    } catch (error) {
      if (current !== generation) return;
      if (error.status === 400) pendingSubmission = null;
      notify('invoice-create-message', error.message, true);
      try { await load(); } catch { /* Keep the form and original request available for a safe retry. */ }
    } finally { if (current === generation) { busy = false; $('invoice-create-button').disabled = false; } }
  });
  $('invoice-load-more').addEventListener('click', async () => {
    $('invoice-load-more').disabled = true;
    try { await load(true); } catch (error) { notify('invoice-list-message', error.message, true); }
    finally { $('invoice-load-more').disabled = false; }
  });
  $('invoice-refresh-list').addEventListener('click', async () => {
    $('invoice-refresh-list').disabled = true;
    notify('invoice-list-message', 'Checking payment statuses…');
    try {
      await load();
      const queue = invoices.filter(row => row.status !== 'creating');
      const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (queue.length) {
          const row = queue.shift();
          const result = await api(`invoices/${row.reference}/refresh`, 'POST', {});
          invoices = invoices.map(invoice => invoice.reference === row.reference ? result.invoice : invoice);
        }
      });
      await Promise.all(workers); render(); notify('invoice-list-message', 'Payment statuses updated.');
    } catch (error) { notify('invoice-list-message', error.message, true); }
    finally { $('invoice-refresh-list').disabled = false; }
  });
  return {
    load,
    hasDraft() { return Boolean(pendingSubmission || ['description', 'hours', 'clientName', 'clientEmail'].some(key => form.elements[key].value.trim())); },
    clear() { generation++; busy = false; $('invoice-create-button').disabled = false; invoices = []; cursor = null; pendingSubmission = null; form.reset(); estimate(); render(); notify('invoice-create-message', ''); notify('invoice-list-message', ''); }
  };
}
