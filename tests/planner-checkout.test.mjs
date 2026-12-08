import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost as oldCheckout } from '../functions/api/planner-checkout.js';
import { onRequestPost as checkout } from '../functions/api/planner-order.js';
import { isPlannerPrice, plannerCheckoutData } from '../lib/planner.js';
import { plannerShippingOptions, SHIPPING_COUNTRIES } from '../static/planner-order.js';

const price = { id: 'price_planner', product: 'prod_planner', active: true, type: 'one_time', currency: 'usd', unit_amount: 1700, tax_behavior: 'inclusive' };
const origin = 'https://muzzammil.us';

test('planner checkout keeps the $17 tax-inclusive price and uses each destination’s shipping rate', () => {
  for (const [country, shipping] of [['US', 300], ['CA', 1940], ['GB', 2305], ['DE', 2180], ['JP', 2415]]) {
    const data = plannerCheckoutData(price.id, country, origin, 'production');
    assert.equal(data['line_items[0][price]'], price.id);
    assert.equal(data['line_items[0][quantity]'], '1');
    assert.equal(data['automatic_tax[enabled]'], 'true');
    assert.equal(data['shipping_address_collection[allowed_countries][0]'], country);
    assert.equal(data['shipping_options[0][shipping_rate_data][fixed_amount][amount]'], String(shipping));
    assert.equal(data['shipping_options[1][shipping_rate_data][fixed_amount][amount]'], country === 'US' ? '900' : undefined);
    if (country === 'US') {
      assert.match(data['shipping_options[0][shipping_rate_data][display_name]'], /flat mail \(untracked\)/);
      assert.match(data['shipping_options[1][shipping_rate_data][display_name]'], /Ground Advantage \(tracked\)/);
    }
    assert.equal(data['metadata[kind]'], 'planner');
    assert.equal(data['payment_intent_data[metadata][preorder]'], 'true');
    assert.equal(data['metadata[reference]'], 'muzz_planner_2027_landforms_1700_usd_inclusive');
    assert.equal(data.success_url, `${origin}/success.html?session_id={CHECKOUT_SESSION_ID}`);
  }
  assert.equal(new Set(SHIPPING_COUNTRIES).size, SHIPPING_COUNTRIES.length);
  assert.deepEqual(plannerShippingOptions('HT'), []);
});

test('multi-copy planner shipping uses tracked domestic parcels and international weight bands', () => {
  for (const [country, quantity, amount] of [['US', 2, 1365], ['US', 5, 2315], ['US', 24, 4925], ['CA', 2, 2600], ['CA', 8, 4760], ['CA', 9, 6700], ['GB', 17, 15155]]) {
    const data = plannerCheckoutData(price.id, country, origin, 'production', quantity);
    assert.equal(data['line_items[0][quantity]'], String(quantity));
    assert.equal(data['metadata[quantity]'], String(quantity));
    assert.equal(data['payment_intent_data[metadata][quantity]'], String(quantity));
    assert.equal(data['shipping_options[0][shipping_rate_data][fixed_amount][amount]'], String(amount));
    assert.equal(data['shipping_options[1][shipping_rate_data][fixed_amount][amount]'], undefined);
    if (country === 'US') assert.match(data['shipping_options[0][shipping_rate_data][display_name]'], /Ground Advantage \(tracked\)/);
  }
});

test('planner price sync rejects exclusive taxes, changed prices and recurring or inactive offers', () => {
  assert.equal(isPlannerPrice(price, price.product), true);
  for (const change of [{ tax_behavior: 'exclusive' }, { unit_amount: 1200 }, { unit_amount: 1701 }, { active: false }, { type: 'recurring' }, { currency: 'cad' }, { product: 'prod_other' }]) {
    assert.equal(isPlannerPrice({ ...price, ...change }, price.product), false);
  }
});

function order(payload, requestOrigin = origin) {
  return new Request(`${origin}/api/planner-order`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: requestOrigin },
    body: JSON.stringify(payload)
  });
}

test('planner checkout rejects unsupported destinations and cross-origin requests before Stripe', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected Stripe request'); });
  assert.equal((await checkout({ request: order({ country: 'ZZ' }), env: {} })).status, 400);
  assert.equal((await checkout({ request: order({ country: 'US' }, 'https://other.example'), env: {} })).status, 400);
  for (const quantity of [null, 0, 1.5, '2', 25]) {
    assert.equal((await checkout({ request: order({ country: 'US', quantity }), env: {} })).status, 400);
  }
  for (const [country, quantity, shippingMethod] of [['US', 2, 'flat-mail'], ['CA', 1, 'ground-advantage'], ['US', 1, 'unknown'], ['US', 1, null]]) {
    assert.equal((await checkout({ request: order({ country, quantity, shippingMethod }), env: {} })).status, 400);
  }
  assert.equal((await oldCheckout()).status, 410);
  assert.equal(fetch.mock.callCount(), 0);
});

test('the planner order uses server-side shipping and returns the hosted checkout URL', async t => {
  const url = 'https://checkout.stripe.com/c/pay/cs_test_planner';
  const fetch = t.mock.method(globalThis, 'fetch', (endpoint, options) => {
    assert.equal(endpoint, 'https://api.stripe.com/v1/checkout/sessions');
    assert.equal(options.body.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '2905');
    assert.equal(options.body.get('line_items[0][quantity]'), '3');
    assert.equal(options.body.get('shipping_address_collection[allowed_countries][0]'), 'CA');
    return Response.json({ url });
  });
  const response = await checkout({ request: order({ country: 'CA', quantity: 3, shippingAmount: 0 }), env: { STRIPE_SECRET_KEY: 'mock' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { url });
  assert.equal(fetch.mock.callCount(), 1);
});

test('Stripe receives only the selected shipping method at its server-calculated rate', async t => {
  const url = 'https://checkout.stripe.com/c/pay/cs_test_tracked';
  const fetch = t.mock.method(globalThis, 'fetch', (endpoint, options) => {
    assert.equal(endpoint, 'https://api.stripe.com/v1/checkout/sessions');
    assert.equal(options.body.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]'), '900');
    assert.equal(options.body.get('shipping_options[0][shipping_rate_data][display_name]'), 'USPS Ground Advantage (tracked)');
    assert.equal(options.body.has('shipping_options[1][shipping_rate_data][display_name]'), false);
    assert.equal(options.body.get('metadata[shipping_method]'), 'ground-advantage');
    assert.equal(options.body.get('payment_intent_data[metadata][shipping_method]'), 'ground-advantage');
    return Response.json({ url });
  });
  const response = await checkout({ request: order({ country: 'US', quantity: 1, shippingMethod: 'ground-advantage', shippingAmount: 1 }), env: { STRIPE_SECRET_KEY: 'mock' } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { url });
  assert.equal(fetch.mock.callCount(), 1);
});
