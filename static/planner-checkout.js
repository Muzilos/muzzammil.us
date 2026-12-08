import { PLANNER_AMOUNT, PLANNER_MAX_QUANTITY, plannerShippingOptions, SHIPPING_COUNTRIES, validPlannerQuantity } from './planner-order.js?v=20261202-delivery';

const form = document.getElementById('planner-checkout');
const destination = document.getElementById('planner-country');
const quantity = document.getElementById('planner-quantity');
const less = document.getElementById('planner-less');
const more = document.getElementById('planner-more');
const shipping = document.getElementById('planner-shipping');
const rates = document.getElementById('planner-rates');
const quote = document.getElementById('planner-quote');
const subtotal = document.getElementById('planner-subtotal');
const shippingPrice = document.getElementById('planner-shipping-price');
const total = document.getElementById('planner-total');
const status = document.getElementById('planner-checkout-status');
const submit = form.querySelector('button[type="submit"]');
const countryNames = new Intl.DisplayNames('en', { type: 'region' });
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const formatMoney = cents => currency.format(cents / 100);
const orderKey = 'planner-checkout-order';
let options = [], selectedRate, busy = false, previous = {};
try { previous = JSON.parse(window.sessionStorage.getItem(orderKey)) || {}; } catch { /* Storage is optional. */ }
let method = previous.shippingMethod;

const countries = SHIPPING_COUNTRIES.map(code => ({ code, name: countryNames.of(code) }));
countries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
for (const { code, name } of countries) destination.add(new Option(name, code));
destination.value = SHIPPING_COUNTRIES.includes(previous.country) ? previous.country : 'US';
quantity.max = String(PLANNER_MAX_QUANTITY);
quantity.value = validPlannerQuantity(previous.quantity) ? String(previous.quantity) : '1';

function showQuote() {
  quote.hidden = !selectedRate;
  if (!selectedRate) return;
  const items = PLANNER_AMOUNT * quantity.valueAsNumber;
  subtotal.textContent = formatMoney(items);
  shippingPrice.textContent = formatMoney(selectedRate.amount);
  total.textContent = formatMoney(items + selectedRate.amount);
}

function updateControls() {
  const count = quantity.valueAsNumber;
  destination.disabled = quantity.disabled = shipping.disabled = busy;
  less.disabled = busy || count <= 1;
  more.disabled = busy || count >= PLANNER_MAX_QUANTITY;
  submit.disabled = busy || !selectedRate;
  if (busy) form.setAttribute('aria-busy', 'true');
  else form.removeAttribute('aria-busy');
}

function updateOrder() {
  options = plannerShippingOptions(destination.value, quantity.valueAsNumber);
  selectedRate = options.find(rate => rate.id === method) || options[0];
  if (selectedRate) method = selectedRate.id;
  shipping.hidden = !selectedRate;
  const hasChoice = options.length > 1;
  rates.replaceChildren(...options.map(rate => {
    const row = document.createElement(hasChoice ? 'label' : 'div');
    row.className = 'planner-rate';
    if (hasChoice) {
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'shippingMethod';
      radio.value = rate.id;
      radio.checked = rate.id === method;
      row.append(radio);
    }
    const label = document.createElement('span');
    label.textContent = rate.label;
    const price = document.createElement('strong');
    price.textContent = formatMoney(rate.amount);
    row.append(label, price);
    return row;
  }));
  showQuote();
  updateControls();
  status.textContent = selectedRate ? '' : `Choose a quantity from 1 to ${PLANNER_MAX_QUANTITY}.`;
}

function stepQuantity(step) {
  const count = Math.trunc(quantity.valueAsNumber || 0);
  quantity.value = String(Math.min(PLANNER_MAX_QUANTITY, Math.max(1, count + step)));
  updateOrder();
}

destination.addEventListener('change', updateOrder);
quantity.addEventListener('input', updateOrder);
less.addEventListener('click', () => stepQuantity(-1));
more.addEventListener('click', () => stepQuantity(1));
rates.addEventListener('change', event => {
  const rate = options.find(option => option.id === event.target.value);
  if (!rate) return;
  selectedRate = rate;
  method = rate.id;
  status.textContent = '';
  showQuote();
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !selectedRate) return;
  const order = { country: destination.value, quantity: quantity.valueAsNumber, shippingMethod: selectedRate.id };
  const body = JSON.stringify(order);
  try { window.sessionStorage.setItem(orderKey, body); } catch { /* Checkout still works. */ }
  busy = true;
  updateControls();
  status.textContent = 'Opening Stripe…';
  try {
    const response = await fetch('/api/planner-order', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    window.location.assign(result.url);
  } catch (error) {
    status.textContent = error instanceof Error && error.message && !/fetch|json/i.test(error.message)
      ? error.message
      : 'Could not open Stripe. Please try again.';
    busy = false;
    updateControls();
  }
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  busy = false;
  updateOrder();
});

updateOrder();
form.hidden = false;
