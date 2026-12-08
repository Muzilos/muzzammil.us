import { PLANNER_AMOUNT, plannerShippingOptions } from '../static/planner-order.js';

export { PLANNER_AMOUNT };
export const PLANNER_REFERENCE = 'muzz_planner_2027_landforms';
export const PLANNER_PRICE_LOOKUP = `${PLANNER_REFERENCE}_${PLANNER_AMOUNT}_usd_inclusive`;

export function isPlannerPrice(price, productId) {
  return price.active && price.product === productId && price.type === 'one_time' &&
    price.currency === 'usd' && price.unit_amount === PLANNER_AMOUNT && price.tax_behavior === 'inclusive';
}

export function plannerCheckoutData(priceId, country, siteUrl, environment, quantity = 1, shippingMethod) {
  const shipping = plannerShippingOptions(country, quantity).filter(rate => shippingMethod === undefined || rate.id === shippingMethod);
  if (!shipping.length) throw new Error('Unsupported planner shipping destination.');
  const data = {
    mode: 'payment', customer_creation: 'always', submit_type: 'pay',
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': String(quantity),
    'automatic_tax[enabled]': 'true',
    'adaptive_pricing[enabled]': 'false',
    'shipping_address_collection[allowed_countries][0]': country,
    'custom_text[submit][message]': 'You will be notified when your order is ready to ship.',
    success_url: `${siteUrl}/success.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${siteUrl}/merch/`
  };
  for (const [index, { amount, service }] of shipping.entries()) {
    const rate = `shipping_options[${index}][shipping_rate_data]`;
    data[`${rate}[type]`] = 'fixed_amount';
    data[`${rate}[display_name]`] = service;
    data[`${rate}[fixed_amount][currency]`] = 'usd';
    data[`${rate}[fixed_amount][amount]`] = String(amount);
    data[`${rate}[tax_code]`] = 'txcd_92010001';
    data[`${rate}[tax_behavior]`] = 'exclusive';
  }
  const metadata = {
    site: 'muzzammil.us', environment, kind: 'planner', preorder: 'true',
    reference: PLANNER_PRICE_LOOKUP, quantity: String(quantity), fulfillment: 'manual', pricing: 'shipping_separate',
    ...(shippingMethod && { shipping_method: shippingMethod })
  };
  for (const [key, value] of Object.entries(metadata)) {
    data[`metadata[${key}]`] = value;
    data[`payment_intent_data[metadata][${key}]`] = value;
  }
  return data;
}
