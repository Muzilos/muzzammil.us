import { readAnnouncement } from '../../lib/announcement.js';
import { json } from '../../lib/stripe.js';

export async function onRequest({ request, env }) {
  if (!['GET', 'HEAD'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);
  let response;
  try {
    const { enabled, message, link, backgroundColor } = await readAnnouncement(env);
    response = json({ announcement: enabled ? { message, link, backgroundColor } : null });
  } catch {
    response = json({ announcement: null }, 503);
  }
  return request.method === 'HEAD' ? new Response(null, response) : response;
}
