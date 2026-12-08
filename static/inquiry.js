import { contactErrors } from './inquiry-contact.js?v=20261020-contact-choice';

(async function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const selected = params.get('artwork');
  if (selected && params.get('offer') === 'print') {
    location.replace(`/prints/?artwork=${encodeURIComponent(selected)}`);
    return;
  }
  const form = document.getElementById('inquiry-form');
  const status = document.getElementById('inquiry-status');
  const reference = crypto.randomUUID();
  const email = form.elements.email;
  const phone = form.elements.phone;
  const button = form.querySelector('button');
  const plannerBulk = !selected && params.get('topic') === 'planner-bulk';
  const buttonLabel = plannerBulk ? 'Request quote' : button.textContent;
  if (plannerBulk) {
    const order = document.getElementById('inquiry-planner-bulk');
    order.hidden = false;
    order.disabled = false;
    document.getElementById('inquiry-title').textContent = 'Request a bulk planner quote';
    document.getElementById('inquiry-message-label').textContent = 'Additional details (optional)';
    form.elements.message.required = false;
    form.elements.message.maxLength = 1700;
    button.textContent = buttonLabel;
  }
  function validateContact() {
    const errors = contactErrors(email.value.trim(), phone.value.trim());
    email.setCustomValidity(errors.email);
    phone.setCustomValidity(errors.phone);
  }
  for (const input of [email, phone]) {
    input.addEventListener('input', validateContact);
    input.addEventListener('change', validateContact);
  }
  let artwork;
  if (selected) {
    button.disabled = true;
    try {
      const response = await fetch('/api/artworks', { cache: 'no-cache' });
      if (!response.ok) throw new Error();
      const catalog = await response.json();
      artwork = catalog.artworks.find(a => a.listed !== false && (a.file === selected || a.slug === selected));
      if (!artwork) throw new Error();
      const title = document.getElementById('inquiry-artwork');
      title.textContent = artwork.title;
      title.hidden = false;
    } catch {
      status.textContent = 'Artwork could not be loaded. You can include its name in your message.';
    }
    button.disabled = false;
  }
  let sending = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (sending) return;
    validateContact();
    if (!form.reportValidity()) return;
    sending = true;
    button.disabled = true;
    button.textContent = 'Sending…';
    status.textContent = '';
    try {
      const { plannerQuantity, plannerCountry, plannerPostalCode, ...values } = Object.fromEntries(new FormData(form));
      if (plannerBulk) {
        values.message = [
          'Bulk quote for the 2027 pocket planner',
          `Quantity: ${Number(plannerQuantity)}`,
          `Delivery country: ${plannerCountry.trim()}`,
          ...(plannerPostalCode.trim() ? [`Delivery ZIP or postal code: ${plannerPostalCode.trim()}`] : []),
          ...(values.message.trim() ? ['', values.message.trim()] : [])
        ].join('\n');
      }
      const response = await fetch('/api/inquiry', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, reference, ...(artwork ? { artwork: artwork.file } : {}) })
      });
      const result = await response.json();
      if (!response.ok || !result.received) throw new Error(result.error || 'Please try again.');
      form.hidden = true;
      status.textContent = plannerBulk ? 'Thank you. Your bulk quote request has been received.' : 'Thank you. Your inquiry has been received.';
    } catch (error) {
      status.textContent = error.message || 'Please try again, or email smm321@gmail.com.';
      button.disabled = false;
      button.textContent = buttonLabel;
      sending = false;
    }
  });
})();
