import { readJson } from '../../../lib/stripe.js';
import { applyArtworkChanges, databaseCatalog, saveArtworkOrder } from '../../../lib/catalog.js';
import { adminJson as reply, now, hash, newTotpSecret, encryptSecret, decryptSecret, matchingStep, sessionFor, sameOrigin, cookie, rateLimit, completeAuthentication } from '../../../lib/admin-auth.js';
import { listServiceInvoices, newServiceInvoice, finishServiceInvoice, refreshServiceInvoice, adminInvoice } from '../../../lib/service-invoices.js';
import { readAnnouncement, saveAnnouncement } from '../../../lib/announcement.js';
import { artworkSaleSettings, saveArtworkSale } from '../../../lib/artwork-sales.js';

export async function onRequest({ request, env, params }) {
  if (!env.ARTWORKS_DB || !env.ADMIN_ENCRYPTION_KEY) return reply({ error: 'Admin is not configured.' }, 503);
  const path = Array.isArray(params.path) ? params.path.join('/') : params.path || '';
  if (!['GET', 'POST', 'PATCH'].includes(request.method)) return reply({ error: 'Method not allowed.' }, 405);
  if (request.method !== 'GET' && !sameOrigin(request)) return reply({ error: 'Same-origin requests are required.' }, 403);
  try {
    if (path === 'session' && request.method === 'GET') {
      return reply({ authenticated: Boolean(await sessionFor(request, env)) });
    }
    if (['pair', 'pairing-links'].includes(path)) return reply({ error: 'Browser pairing is no longer required. Sign in at /admin/ with a fresh authenticator code.' }, 410);
    if (['login', 'setup'].includes(path) && request.method === 'POST') {
      const limit = await rateLimit(request, env, path);
      if (!limit.allowed) {
        const response = reply({ code: 'rate_limited', error: `Too many sign-in attempts. Try again in ${Math.ceil(limit.retryAfter / 60)} minutes.` }, 429);
        response.headers.set('Retry-After', String(limit.retryAfter));
        return response;
      }
      let body;
      try { body = await readJson(request); }
      catch { return reply({ error: 'Send a valid JSON request.' }, 400); }
      const identity = await env.ARTWORKS_DB.prepare('SELECT * FROM admin_identity WHERE id = 1').first();
      if (path === 'setup') {
        if (!identity || identity.enabled || identity.setup_expires < now() || typeof body.token !== 'string' || await hash(body.token) !== identity.setup_hash) {
          return reply({ error: 'Setup link is invalid, expired, or already used.' }, 403);
        }
        if (!body.code) {
          const secret = newTotpSecret();
          // The first setup request wins; concurrent visits never rotate the key.
          await env.ARTWORKS_DB.prepare('UPDATE admin_identity SET secret = ? WHERE id = 1 AND enabled = 0 AND secret IS NULL AND setup_hash = ?').bind(await encryptSecret(env, secret), identity.setup_hash).run();
          const pending = await env.ARTWORKS_DB.prepare('SELECT secret FROM admin_identity WHERE id = 1 AND enabled = 0 AND setup_hash = ?').bind(identity.setup_hash).first();
          if (!pending) return reply({ error: 'Setup has already completed.' }, 409);
          const key = await decryptSecret(env, pending.secret);
          return reply({ secret: key, uri: `otpauth://totp/${encodeURIComponent(new URL(request.url).hostname + ':owner')}?secret=${key}&issuer=${encodeURIComponent(new URL(request.url).hostname)}&algorithm=SHA1&digits=6&period=30` });
        }
      } else if (!identity?.enabled) {
        return reply({ code: 'setup_required', error: 'Complete authenticator setup using your owner enrollment link first.' }, 403);
      }
      if (!identity?.secret) return reply({ error: 'Start authenticator setup first.' }, 400);
      const secret = await decryptSecret(env, identity.secret);
      const step = await matchingStep(secret, body.code, identity.last_step);
      if (step === null) {
        const reused = await matchingStep(secret, body.code, -1) !== null;
        return reply({ code: reused ? 'code_reused' : 'code_invalid', error: reused
          ? 'That code was already used. Wait for the next code in your authenticator, then try again.'
          : 'The code did not match. Enter the current six-digit code from your website authenticator account.' }, 401);
      }
      return await completeAuthentication(env, identity, step, { setup: path === 'setup' });
    }
    const session = await sessionFor(request, env);
    if (!session) return reply({ error: 'Sign in to continue.' }, 401);
    if (path === 'logout' && request.method === 'POST') {
      await env.ARTWORKS_DB.prepare('DELETE FROM admin_sessions WHERE hash = ?').bind(session.hash).run();
      const response = reply({ authenticated: false });
      response.headers.set('Set-Cookie', cookie('', 0));
      return response;
    }
    if (path === 'announcement' && request.method === 'GET') return reply({ announcement: await readAnnouncement(env) });
    if (path === 'announcement' && request.method === 'PATCH') {
      let body;
      try { body = await readJson(request); }
      catch { return reply({ error: 'Send a valid JSON request.' }, 400); }
      const result = await saveAnnouncement(env, body);
      return result.error ? reply({ error: result.error }, result.status) : reply(result);
    }
    if (path === 'invoices' && request.method === 'GET') {
      return reply(await listServiceInvoices(env, new URL(request.url).origin, new URL(request.url).searchParams.get('before')));
    }
    if (path === 'invoices' && request.method === 'POST') {
      let body;
      try { body = await readJson(request); }
      catch { return reply({ error: 'Send a valid JSON request.' }, 400); }
      const row = await newServiceInvoice(env, body);
      return reply({ invoice: await adminInvoice(row, env, new URL(request.url).origin) }, 201);
    }
    const invoiceAction = /^invoices\/(MM-[A-F0-9]{8,12})\/(retry|refresh)$/.exec(path);
    if (invoiceAction && request.method === 'POST') {
      try { await readJson(request); }
      catch { return reply({ error: 'Send a valid JSON request.' }, 400); }
      const row = await (invoiceAction[2] === 'retry' ? finishServiceInvoice : refreshServiceInvoice)(env, invoiceAction[1]);
      return reply({ invoice: await adminInvoice(row, env, new URL(request.url).origin) });
    }
    if (path === 'artworks' && request.method === 'GET') return reply(await databaseCatalog(env, { admin: true }));
    if (path === 'artwork-sale' && request.method === 'GET') return reply(await artworkSaleSettings(env));
    if (path === 'artwork-sale' && request.method === 'PATCH') {
      let body;
      try { body = await readJson(request); }
      catch { return reply({ error: 'Send a valid JSON request.' }, 400); }
      return reply({ artwork: await saveArtworkSale(env, body) });
    }
    if (path === 'order' && request.method === 'PATCH') {
      let body;
      try { body = await readJson(request); }
      catch { return reply({ error: 'Send a valid JSON request.' }, 400); }
      const result = await saveArtworkOrder(env, body);
      return result.error ? reply({ error: result.error }, result.status) : reply(result.catalog);
    }
    if (path === 'artworks' && request.method === 'PATCH') {
      let body;
      try { body = await readJson(request); }
      catch { return reply({ error: 'Send a valid JSON request.' }, 400); }
      if (typeof body.file !== 'string' || !Number.isInteger(body.revision)) return reply({ error: 'Artwork and revision are required.' }, 400);
      const row = await env.ARTWORKS_DB.prepare('SELECT * FROM artworks WHERE file = ?').bind(body.file).first();
      if (!row) return reply({ error: 'Artwork not found.' }, 404);
      if (row.revision !== body.revision) return reply({ error: 'This artwork changed in another tab. Reload it before saving.' }, 409);
      let artwork;
      try { artwork = applyArtworkChanges(JSON.parse(row.document), body.changes); }
      catch (error) { return reply({ error: error.message }, 400); }
      const saved = await env.ARTWORKS_DB.prepare('UPDATE artworks SET document = ?, revision = revision + 1, updated_at = ? WHERE file = ? AND revision = ?').bind(JSON.stringify(artwork), now(), body.file, body.revision).run();
      if (!saved.meta.changes) return reply({ error: 'This artwork changed in another tab. Reload it before saving.' }, 409);
      return reply({ artwork: { ...artwork, _revision: body.revision + 1 } });
    }
    return reply({ error: 'Endpoint not found.' }, 404);
  } catch (error) { return reply({ error: error.status ? error.message : 'Request could not be completed. Please try again.', ...(error.code ? { code: error.code } : {}) }, error.status || 500); }
}
