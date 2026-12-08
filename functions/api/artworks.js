import { databaseCatalog } from '../../lib/catalog.js';
import { json } from '../../lib/stripe.js';

export async function onRequest({ request, env }) {
  if (!['GET', 'HEAD'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);
  try {
    const response = json(await databaseCatalog(env));
    return request.method === 'HEAD' ? new Response(null, response) : response;
  } catch { return json({ error: 'The artwork catalog is temporarily unavailable.' }, 503); }
}
