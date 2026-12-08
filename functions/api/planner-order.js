import { plannerCheckoutData } from '../../lib/planner.js';
import { json, readJson, stripe } from '../../lib/stripe.js';
import { PLANNER_MAX_QUANTITY, plannerShippingOptions, validPlannerQuantity } from '../../static/planner-order.js';
import planner from '../../static/planner.json' with { type: 'json' };

export async function onRequestPost({ request, env }) {
  let country, quantity, shippingMethod;
  try {
    ({ country, quantity = 1, shippingMethod } = await readJson(request));
  } catch {
    return json({ error: 'Choose a shipping destination and try again.' }, 400);
  }
  if (!validPlannerQuantity(quantity)) return json({ error: `Choose a quantity from 1 to ${PLANNER_MAX_QUANTITY}.` }, 400);
  const rates = plannerShippingOptions(country, quantity);
  if (!rates.length) return json({ error: 'Shipping is unavailable for that destination.' }, 400);
  if (shippingMethod !== undefined && !rates.some(rate => rate.id === shippingMethod)) {
    return json({ error: 'Choose a shipping method available for this order.' }, 400);
  }
  if (!planner.checkout.enabled) return json({ error: 'Planner checkout is temporarily unavailable.' }, 503);

  try {
    const origin = new URL(request.url).origin;
    const environment = env.SITE_ENVIRONMENT === 'production' ? 'production' : 'staging';
    const data = plannerCheckoutData(planner.checkout.stripePriceId, country, origin, environment, quantity, shippingMethod);
    const session = await stripe(env, 'checkout/sessions', data);
    const url = new URL(session.url);
    if (url.protocol !== 'https:' || url.hostname !== 'checkout.stripe.com') throw new Error('Invalid checkout URL');
    return json({ url: url.href });
  } catch {
    return json({ error: 'Could not open Stripe. Please try again.' }, 502);
  }
}
