import { json } from '../../lib/stripe.js';

// Retired endpoint for older preorder clients.
export function onRequestPost() {
  return json({ error: 'Buy your planner on the merch page.' }, 410);
}

export const onRequest = onRequestPost;
