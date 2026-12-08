import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { onRequest as admin } from '../functions/api/admin/[[path]].js';
import { onRequest as publicCatalog } from '../functions/api/artworks.js';
import { onRequest as publicAnnouncement } from '../functions/api/announcement.js';
import { catalogFor } from '../lib/stripe.js';
import { hash, totp, now, decryptSecret } from '../lib/admin-auth.js';
import { applyArtworkChanges } from '../lib/catalog.js';
import { onRequestPost as checkout } from '../functions/api/checkout.js';
import { orderedFeaturedArtworks, moveArtwork, reconcileOrder } from '../static/artwork-order.js';

const origin = 'https://muzzammil.us';
function database() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(fs.readFileSync(new URL('../migrations/0001_artwork_admin.sql',import.meta.url),'utf8'));
  sql.exec(fs.readFileSync(new URL('../migrations/0002_admin_devices.sql',import.meta.url),'utf8'));
  sql.exec(fs.readFileSync(new URL('../migrations/0003_catalog_layout.sql',import.meta.url),'utf8'));
  sql.exec(fs.readFileSync(new URL('../migrations/0004_admin_pairing_links.sql',import.meta.url),'utf8'));
  sql.exec(fs.readFileSync(new URL('../migrations/0006_site_announcement.sql',import.meta.url),'utf8'));
  sql.exec(fs.readFileSync(new URL('../migrations/0007_artwork_sale_updates.sql',import.meta.url),'utf8'));
  const db = { prepare(query) {
    let args=[];
    const statement = { bind(...values) { args=values; return statement; }, async first() { return sql.prepare(query).get(...args) || null; }, async all() { const results=sql.prepare(query).all(...args); return {results,meta:{changes:sql.prepare('SELECT changes() AS n').get().n}}; }, async run() { const result=sql.prepare(query).run(...args); return {meta:{changes:Number(result.changes)}}; } };
    return statement;
  }, async batch(statements) {
    sql.exec('BEGIN');
    try {
      const results=[];
      for (const statement of statements) results.push(await statement.all());
      sql.exec('COMMIT');return results;
    } catch(error) { sql.exec('ROLLBACK');throw error; }
  } };
  sql.prepare('INSERT INTO catalog_meta(id,currency) VALUES(1,?)').run('USD');
  sql.prepare('INSERT INTO artworks(file,document,position) VALUES(?,?,0)').run('art.jpg',JSON.stringify({ file:'art.jpg',title:'Original',price:47500,purchasePaymentLinkId:'plink_original',printOptions:[{amount:3000}],featured:true }));
  return {db,sql};
}
function call(env,path,method='GET',body,cookie,extra={}) {
  return admin({ env,params:{path:path.split('/')},request:new Request(`${origin}/api/admin/${path}`,{
    method,headers:{Origin:origin,...(body?{'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{}),...extra},body:body?JSON.stringify(body):undefined
  }) });
}
async function fixture() {
  const {db,sql}=database();
  const env={ARTWORKS_DB:db,ADMIN_ENCRYPTION_KEY:'12'.repeat(32)};
  sql.prepare('INSERT INTO admin_identity(id,setup_hash,setup_expires) VALUES(1,?,?)').run(await hash('setup-test-token'),now()+3600);
  return {env,sql};
}
async function enroll(env) {
  const result=await call(env,'setup','POST',{token:'setup-test-token'});
  assert.equal(result.status,200);
  const {secret}=await result.json();
  const response=await call(env,'setup','POST',{token:'setup-test-token',code:await totp(secret,Math.floor(now()/30))});
  assert.equal(response.status,200);
  return {secret,cookie:response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')};
}

function artworkStripe(t, env, sql, { loseResponse = false, omitOffer = false } = {}) {
  env.STRIPE_SECRET_KEY = 'mock';
  const row = sql.prepare('SELECT document FROM artworks WHERE file = ?').get('art.jpg');
  const artwork = JSON.parse(row.document);
  artwork.status = 'available';
  artwork.stripeProductId = 'prod_Original';
  artwork.purchasePaymentLinkId = 'plink_Original';
  artwork.purchasePaymentLink = 'https://buy.stripe.com/original';
  if (omitOffer) {
    artwork.price = 'Inquire';
    for (const key of ['stripeProductId', 'purchasePaymentLinkId', 'purchasePaymentLink']) delete artwork[key];
  }
  sql.prepare('UPDATE artworks SET document = ? WHERE file = ?').run(JSON.stringify(artwork), artwork.file);
  const oldPrice = { id: 'price_Original', active: true, type: 'one_time', currency: 'usd', product: 'prod_Original', unit_amount: 47500, tax_behavior: 'unspecified' };
  const oldLink = { id: 'plink_Original', url: 'https://buy.stripe.com/original', active: true,
    metadata: { site: 'muzzammil.us', kind: 'original', artwork: artwork.file },
    restrictions: { completed_sessions: { limit: 1, count: 0 } }, line_items: { data: [{ quantity: 1, price: oldPrice }] } };
  const offers = new Map(omitOffer ? [] : [[oldLink.id, oldLink]]);
  const prices = new Map();
  const sessions = new Map();
  const expireOutcomes = new Map();
  const expirationAttempts = [];
  let replacements = 0;
  t.mock.method(globalThis, 'fetch', async (endpoint, options) => {
    const url = new URL(endpoint);
    const [, , resource, id, sessionId, action] = url.pathname.split('/');
    const body = options.body;
    if (resource === 'checkout' && id === 'sessions') {
      if (!sessionId) {
        const matching = [...sessions.values()].filter(session => session.status === url.searchParams.get('status') && session.payment_link === url.searchParams.get('payment_link'));
        const start = matching.findIndex(session => session.id === url.searchParams.get('starting_after')) + 1;
        return Response.json({ data: matching.slice(start, start + 1), has_more: matching.length > start + 1 });
      }
      const session = sessions.get(sessionId);
      if (action === 'expire') {
        assert.equal(options.method, 'POST');
        assert.equal(offers.get(session.payment_link).active, false);
        expirationAttempts.push(sessionId);
        if (expireOutcomes.has(sessionId)) {
          session.status = expireOutcomes.get(sessionId);
          expireOutcomes.delete(sessionId);
          return Response.json({}, { status: 400 });
        }
        session.status = 'expired';
      }
      return Response.json(session);
    }
    if (resource === 'products') {
      if (!body) return Response.json({}, { status: 404 });
      return Response.json({ id: body.get('id'), active: true, metadata: { site: body.get('metadata[site]'), artwork: body.get('metadata[artwork]') } });
    }
    if (resource === 'prices') {
      if (!body) return Response.json({ data: [...prices.values()].filter(price => price.lookup_key === url.searchParams.get('lookup_keys[]')) });
      const price = { ...oldPrice, id: `price_Updated${prices.size}`, product: body.get('product'), lookup_key: body.get('lookup_key'), unit_amount: Number(body.get('unit_amount')) };
      prices.set(price.id, price);
      return Response.json(price);
    }
    assert.equal(resource, 'payment_links');
    if (id) {
      const link = offers.get(id);
      if (body) link.active = body.get('active') === 'true';
      return Response.json(link);
    }
    if (!body) return Response.json({ data: [...offers.values()], has_more: false });
    assert.equal(body.get('restrictions[completed_sessions][limit]'), '1');
    assert.equal(body.get('line_items[0][quantity]'), '1');
    const link = { ...oldLink, id: `plink_Replacement${++replacements}`, url: `https://buy.stripe.com/new${replacements}`, active: true,
      restrictions: { completed_sessions: { limit: 1, count: 0 } },
      metadata: { ...oldLink.metadata, sale_update: body.get('metadata[sale_update]') },
      line_items: { data: [{ quantity: 1, price: prices.get(body.get('line_items[0][price]')) }] } };
    offers.set(link.id, link);
    if (loseResponse) { loseResponse = false; throw new Error('Stripe response lost after creating a link'); }
    return Response.json(link);
  });
  const addSession = (id, link = oldLink) => {
    const session = { id, status: 'open', payment_link: link.id };
    sessions.set(id, session);
    return session;
  };
  return { oldLink, offers, replacements: () => replacements, addSession, expireOutcomes, expirationAttempts };
}

test('admin repricing and sold status propagate to the catalog, original checkout, and existing direct links', async t => {
  const { env, sql } = await fixture();
  const service = artworkStripe(t, env, sql);
  const { cookie } = await enroll(env);
  const sale = { file: 'art.jpg', revision: 1, price: 63050, status: 'available' };
  const edit = payload => call(env, 'artwork-sale', 'PATCH', payload, cookie);
  const read = async () => (await (await publicCatalog({ request: new Request(`${origin}/api/artworks`), env })).json()).artworks[0];
  const buy = () => checkout({ request: new Request(`${origin}/api/checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"artwork":"art.jpg"}' }), env });
  assert.equal((await call(env, 'artwork-sale', 'PATCH', sale)).status, 401);
  assert.equal((await call(env, 'artwork-sale', 'PATCH', sale, cookie, { Origin: 'https://other.example' })).status, 403);
  assert.equal((await edit({ ...sale, price: 49 })).status, 400);
  assert.equal((await edit({ ...sale, revision: 0 })).status, 409);
  const first = service.addSession('cs_live_First');
  const second = service.addSession('cs_live_Second');
  const archived = { ...service.oldLink, id: 'plink_Archived', active: false };
  const print = { ...service.oldLink, id: 'plink_Print', metadata: { ...service.oldLink.metadata, kind: 'print' } };
  for (const link of [archived, print]) service.offers.set(link.id, link);
  const previous = service.addSession('cs_live_Archived', archived);
  const printSession = service.addSession('cs_live_Print', print);
  const blocked = await edit(sale);
  assert.equal(blocked.status, 409);
  assert.deepEqual(await blocked.json(), {
    error: '3 Stripe checkouts are open for this original. Wait for them to close or cancel them to save.',
    code: 'open_checkouts'
  });
  assert.equal((await edit({ ...sale, cancelOpenCheckouts: 'true' })).status, 400);
  assert.equal((await edit({ ...sale, revision: 0, cancelOpenCheckouts: true })).status, 409);
  assert.equal(service.oldLink.active, true);
  assert.equal(service.replacements(), 0);
  assert.deepEqual(service.expirationAttempts, []);
  service.expireOutcomes.set(second.id, 'expired');
  const repriced = await edit({ ...sale, cancelOpenCheckouts: true });
  assert.equal(repriced.status, 200);
  assert.deepEqual([first.status, second.status, previous.status, printSession.status], ['expired', 'expired', 'expired', 'open']);
  assert.deepEqual(service.expirationAttempts, [first.id, second.id, previous.id]);
  const { artwork } = await repriced.json();
  assert.equal((await read()).price, 63050);
  assert.deepEqual(artwork.printOptions, [{ amount: 3000 }]);
  const offer = service.offers.get(artwork.purchasePaymentLinkId);
  assert.equal(offer.line_items.data[0].price.unit_amount, 63050);
  assert.equal(service.oldLink.active, false);
  assert.deepEqual(await (await buy()).json(), { url: offer.url });

  assert.equal((await edit({ ...sale, revision: 2, status: 'sold' })).status, 200);
  assert.equal((await read()).status, 'sold');
  assert.equal(offer.active, false);
  assert.equal((await buy()).status, 404);
  assert.equal((await edit({ ...sale, revision: 3 })).status, 200);
  assert.equal(offer.active, true);
  assert.equal(service.replacements(), 1);
  offer.restrictions.completed_sessions.count = 1;
  offer.active = false;
  assert.equal((await edit({ ...sale, revision: 4, status: 'sold' })).status, 200);
  assert.equal((await edit({ ...sale, revision: 5 })).status, 409);
  assert.equal((await read()).status, 'sold');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM artwork_sale_updates').get().n, 0);
});

test('a buyer completing checkout during cancellation blocks the replacement offer', async t => {
  const { env, sql } = await fixture();
  const service = artworkStripe(t, env, sql);
  const { cookie } = await enroll(env);
  const session = service.addSession('cs_live_PurchaseRace');
  service.expireOutcomes.set(session.id, 'complete');
  const sale = { file: 'art.jpg', revision: 1, price: 49000, status: 'available', cancelOpenCheckouts: true };
  const response = await call(env, 'artwork-sale', 'PATCH', sale, cookie);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /completed checkout/);
  const retry = await call(env, 'artwork-sale', 'PATCH', sale, cookie);
  assert.equal(retry.status, 409);
  assert.match((await retry.json()).error, /completed checkout/);
  assert.equal(service.oldLink.active, false);
  assert.equal(service.replacements(), 0);
  assert.equal(sql.prepare('SELECT revision FROM artworks WHERE file = ?').get('art.jpg').revision, 1);
});

test('retrying a partial cancellation expires the remaining open checkout before repricing', async t => {
  const { env, sql } = await fixture();
  const service = artworkStripe(t, env, sql);
  const { cookie } = await enroll(env);
  const first = service.addSession('cs_live_ExpiredOnFirstAttempt');
  const second = service.addSession('cs_live_RetryExpiration');
  service.expireOutcomes.set(second.id, 'open');
  const sale = { file: 'art.jpg', revision: 1, price: 49000, status: 'available' };
  const edit = cancelOpenCheckouts => call(env, 'artwork-sale', 'PATCH', { ...sale, cancelOpenCheckouts }, cookie);
  assert.equal((await edit(true)).status, 502);
  assert.equal(first.status, 'expired');
  assert.equal(second.status, 'open');
  assert.equal(service.oldLink.active, false);
  assert.equal(service.replacements(), 0);
  const blocked = await edit(false);
  assert.equal((await blocked.json()).code, 'open_checkouts');
  assert.equal((await edit(true)).status, 200);
  assert.equal(second.status, 'expired');
  assert.deepEqual(service.expirationAttempts, [first.id, second.id, second.id]);
  assert.equal(service.replacements(), 1);
});

test('retrying an interrupted price update adopts the Stripe link created by the first attempt', async t => {
  const { env, sql } = await fixture();
  const service = artworkStripe(t, env, sql, { loseResponse: true });
  const { cookie } = await enroll(env);
  const sale = { file: 'art.jpg', revision: 1, price: 49000, status: 'available' };
  assert.equal((await call(env, 'artwork-sale', 'PATCH', sale, cookie)).status, 502);
  assert.equal(service.oldLink.active, false);
  assert.deepEqual((await (await call(env, 'artwork-sale', 'GET', undefined, cookie)).json()).pending, [{ file: 'art.jpg', price: 49000, status: 'available' }]);
  assert.equal((await call(env, 'artwork-sale', 'PATCH', { ...sale, price: 52000 }, cookie)).status, 409);
  const resumed = await call(env, 'artwork-sale', 'PATCH', sale, cookie);
  assert.equal(resumed.status, 200);
  assert.equal((await resumed.json()).artwork.price, 49000);
  assert.equal(service.replacements(), 1);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM artwork_sale_updates').get().n, 0);
});

test('available inquiry-only originals can start taking payment through the sale editor', async t => {
  const { env, sql } = await fixture();
  const service = artworkStripe(t, env, sql, { omitOffer: true });
  const { cookie } = await enroll(env);
  const sale = { file: 'art.jpg', revision: 1, price: 30000, status: 'available' };
  assert.equal((await call({ ...env, SITE_ENVIRONMENT: 'staging' }, 'artwork-sale', 'PATCH', sale, cookie)).status, 403);
  const response = await call(env, 'artwork-sale', 'PATCH', sale, cookie);
  assert.equal(response.status, 200);
  const { artwork } = await response.json();
  assert.match(artwork.stripeProductId, /^prod_muzz_original_/);
  assert.equal(service.offers.get(artwork.purchasePaymentLinkId).line_items.data[0].price.product, artwork.stripeProductId);
});
test('announcements start hidden and authenticated edits immediately update the public banner', async () => {
  const { env } = await fixture();
  const read = () => publicAnnouncement({ request: new Request(`${origin}/api/announcement`), env });
  const draft = { enabled: true, message: 'Open studio this weekend', link: '/paintings/', backgroundColor: '#D1A544', revision: 1 };
  assert.deepEqual(await (await read()).json(), { announcement: null });
  assert.equal((await call(env, 'announcement', 'GET')).status, 401);
  assert.equal((await call(env, 'announcement', 'PATCH', draft)).status, 401);
  const { cookie } = await enroll(env);
  assert.equal((await call(env, 'announcement', 'PATCH', draft, cookie, { Origin: 'https://elsewhere.example' })).status, 403);
  for (const changes of [{ message: ' ' }, { link: '//elsewhere.example' }, { link: '/\\elsewhere.example' }, { link: 'javascript:alert(1)' }, { backgroundColor: 'red' }]) {
    assert.equal((await call(env, 'announcement', 'PATCH', { ...draft, ...changes }, cookie)).status, 400);
  }
  assert.equal((await call(env, 'announcement', 'PATCH', draft, cookie)).status, 200);
  assert.equal((await call(env, 'announcement', 'PATCH', draft, cookie)).status, 409);
  const visible = await read();
  assert.equal(visible.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await visible.json(), { announcement: { message: draft.message, link: draft.link, backgroundColor: '#d1a544' } });
  assert.equal((await call(env, 'announcement', 'PATCH', { ...draft, enabled: false, revision: 2 }, cookie)).status, 200);
  assert.deepEqual(await (await read()).json(), { announcement: null });
  const saved = await (await call(env, 'announcement', 'GET', undefined, cookie)).json();
  assert.deepEqual(saved.announcement, { ...draft, enabled: false, backgroundColor: '#d1a544', revision: 3 });
});
test('TOTP matches RFC 6238 SHA1 vectors and standard six-digit truncation',async()=>{
  const secret='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [time,code] of [[59,'94287082'],[1111111109,'07081804'],[1111111111,'14050471'],[1234567890,'89005924'],[2000000000,'69279037']]) {
    assert.equal(await totp(secret,Math.floor(time/30),8),code);
    assert.equal(await totp(secret,Math.floor(time/30)),code.slice(-6));
  }
});
test('unenrolled access is closed and setup requires an unexpired owner token',async()=>{
  const {env,sql}=await fixture();
  assert.equal((await call(env,'artworks')).status,401);
  assert.equal((await call(env,'setup','POST',{token:'wrong'})).status,403);
  sql.exec('UPDATE admin_identity SET setup_expires=0');
  assert.equal((await call(env,'setup','POST',{token:'setup-test-token'})).status,403);
});
test('enrollment encrypts the seed, consumes bootstrap access, rejects replay, and creates a secure session',async()=>{
  const {env,sql}=await fixture();
  const {secret,cookie}=await enroll(env);
  const identity=sql.prepare('SELECT * FROM admin_identity').get();
  assert.notEqual(identity.secret,secret);
  assert.equal(await decryptSecret(env,identity.secret),secret);
  assert.equal(identity.setup_hash,null);
  assert.equal(identity.enabled,1);
  assert.equal((await call(env,'setup','POST',{token:'setup-test-token'})).status,403);
  assert.equal((await call(env,'login','POST',{code:await totp(secret,Math.floor(now()/30))},cookie)).status,401);
  assert.deepEqual(await (await call(env,'session','GET',undefined,cookie)).json(),{authenticated:true});
  const fresh=await call(env,'login','POST',{code:await totp(secret,Math.floor(now()/30)+1)},cookie);
  assert.equal(fresh.status,200);
  assert.match(fresh.headers.get('Set-Cookie'),/HttpOnly; Secure; SameSite=Strict; Max-Age=3600/);
  assert.equal(fresh.headers.get('Cache-Control'),'no-store');
  assert.equal((await call(env,'logout','POST',{},cookie)).status,200);
  assert.equal((await call(env,'artworks','GET',undefined,cookie)).status,401);
});
test('OTP consumption allows only one concurrent login',async()=>{
  const {env}=await fixture();const {secret,cookie}=await enroll(env);
  const code=await totp(secret,Math.floor(now()/30)+1);
  // Stagger at the verification boundary; both requests may read the old step.
  const responses=await Promise.all([call(env,'login','POST',{code},cookie),call(env,'login','POST',{code},cookie)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,401]);
});
test('cross-origin writes, forged cookies and expired sessions are rejected',async()=>{
  const {env,sql}=await fixture();const {cookie}=await enroll(env);
  assert.equal((await call(env,'logout','POST',{},cookie,{Origin:'https://elsewhere.example'})).status,403);
  assert.equal((await call(env,'artworks','GET',undefined,`__Host-artwork_admin=${'f'.repeat(64)}`)).status,401);
  sql.exec('UPDATE admin_sessions SET expires=0');
  assert.equal((await call(env,'artworks','GET',undefined,cookie)).status,401);
});
test('a fresh OTP signs in from any browser without a pairing cookie',async()=>{
  const {env,sql}=await fixture();const {secret,cookie}=await enroll(env);
  const encrypted=sql.prepare('SELECT secret FROM admin_identity').get().secret;
  const response=await call(env,'login','POST',{code:await totp(secret,Math.floor(now()/30)+1)});
  assert.equal(response.status,200);
  assert.equal(response.headers.getSetCookie().length,1);
  assert.match(response.headers.get('Set-Cookie'),/^__Host-artwork_admin=/);
  const secondCookie=response.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await call(env,'artworks','GET',undefined,secondCookie)).status,200);
  assert.equal((await call(env,'artworks','GET',undefined,cookie)).status,200);
  assert.equal(sql.prepare('SELECT secret FROM admin_identity').get().secret,encrypted);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM admin_devices').get().n,0);
  assert.deepEqual(await(await call(env,'session','GET',undefined,secondCookie)).json(),{authenticated:true});
});

test('five attempts per IP are admitted and the next is blocked before OTP verification',async t=>{
  const clock=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>clock);
  const {env,sql}=await fixture();const {secret}=await enroll(env);
  for(let i=0;i<5;i++)assert.equal((await call(env,'login','POST',{code:'bad'})).status,401);
  const response=await call(env,'login','POST',{code:await totp(secret,Math.floor(now()/30)+1)});
  assert.equal(response.status,429);assert.equal(response.headers.get('Retry-After'),'900');
  assert.equal((await response.json()).code,'rate_limited');
  assert.equal(sql.prepare("SELECT count FROM admin_attempts WHERE key='otp:login:account'").get().count,5);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM admin_sessions').get().n,1);
});

test('the account limit prevents distributed IPs from bypassing OTP throttling',async t=>{
  const clock=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>clock);
  const {env}=await fixture();await enroll(env);
  for(let i=0;i<10;i++)assert.equal((await call(env,'login','POST',{code:'bad'},undefined,{'CF-Connecting-IP':`198.51.100.${i}`})).status,401);
  const response=await call(env,'login','POST',{code:'bad'},undefined,{'CF-Connecting-IP':'203.0.113.1'});
  assert.equal(response.status,429);assert.equal(response.headers.get('Retry-After'),'900');
});

test('blocked IP retries do not consume other browsers account quota',async()=>{
  const {env,sql}=await fixture();const {secret}=await enroll(env);
  for(let i=0;i<5;i++)assert.equal((await call(env,'login','POST',{code:'bad'})).status,401);
  for(let i=0;i<5;i++)assert.equal((await call(env,'login','POST',{code:'bad'})).status,429);
  assert.equal(sql.prepare("SELECT count FROM admin_attempts WHERE key='otp:login:account'").get().count,5);
  assert.equal((await call(env,'login','POST',{code:await totp(secret,Math.floor(now()/30)+1)},undefined,{'CF-Connecting-IP':'203.0.113.2'})).status,200);
});

test('attempt windows survive clock boundaries and expire with an accurate retry delay',async t=>{
  const start=Math.floor(Date.now()/900000)*900000+899000;let clock=start;t.mock.method(Date,'now',()=>clock);
  const {env}=await fixture();const {secret}=await enroll(env);
  for(let i=0;i<5;i++)assert.equal((await call(env,'login','POST',{code:'bad'})).status,401);
  clock+=2000;
  const blocked=await call(env,'login','POST',{code:'bad'});assert.equal(blocked.status,429);assert.equal(blocked.headers.get('Retry-After'),'898');
  clock=start+900000;
  assert.equal((await call(env,'login','POST',{code:await totp(secret,Math.floor(now()/30))})).status,200);
});

test('simultaneous requests cannot exceed the IP attempt limit',async()=>{
  const {env,sql}=await fixture();await enroll(env);
  const responses=await Promise.all(Array.from({length:8},()=>call(env,'login','POST',{code:'bad'})));
  assert.equal(responses.filter(r=>r.status===401).length,5);
  assert.equal(responses.filter(r=>r.status===429).length,3);
  assert.equal(sql.prepare("SELECT count FROM admin_attempts WHERE key='otp:login:account'").get().count,5);
});

test('bootstrap attempts are limited separately from regular login',async()=>{
  const {env}=await fixture();
  for(let i=0;i<5;i++)assert.equal((await call(env,'setup','POST',{token:'wrong'})).status,403);
  assert.equal((await call(env,'setup','POST',{token:'setup-test-token'})).status,429);
  assert.equal((await call(env,'login','POST',{code:'bad'})).status,403);
});

test('session insertion failure rolls back code consumption and allows a retry',async()=>{
  const {env,sql}=await fixture();const {secret}=await enroll(env);
  const before=sql.prepare('SELECT last_step FROM admin_identity').get().last_step;
  sql.exec("CREATE TRIGGER reject_session BEFORE INSERT ON admin_sessions BEGIN SELECT RAISE(ABORT,'test failure'); END;");
  const code=await totp(secret,Math.floor(now()/30)+1);
  assert.equal((await call(env,'login','POST',{code})).status,500);
  assert.equal(sql.prepare('SELECT last_step FROM admin_identity').get().last_step,before);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM admin_sessions').get().n,1);
  sql.exec('DROP TRIGGER reject_session');
  assert.equal((await call(env,'login','POST',{code})).status,200);
});

test('retired pairing endpoints cannot create or bypass a login session',async()=>{
  const {env,sql}=await fixture();await enroll(env);
  for(const route of ['pair','pairing-links'])assert.equal((await call(env,route,'POST',{token:'old-link',code:'000000'})).status,410);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM admin_sessions').get().n,1);
});
test('edits go live immediately, preserve payment fields and record history; stale writes fail',async()=>{
  const {env,sql}=await fixture(); const {cookie}=await enroll(env);
  const save=()=>call(env,'artworks','PATCH',{file:'art.jpg',revision:1,changes:{title:'Updated artwork',description:'New description',listed:false}},cookie);
  assert.equal((await save()).status,200);
  assert.equal((await save()).status,409);
  const result=await publicCatalog({env,request:new Request(origin+'/api/artworks')});
  assert.equal(result.headers.get('Cache-Control'),'no-store');
  assert.deepEqual((await result.json()).artworks,[]);
  const catalog=await catalogFor(new Request(origin),env);
  assert.equal(catalog.artworks[0].title,'Updated artwork');
  assert.equal(catalog.artworks[0].purchasePaymentLinkId,'plink_original');
  assert.equal(sql.prepare('SELECT count(*) AS n FROM artwork_history').get().n,1);
  assert.equal(JSON.parse(sql.prepare('SELECT document FROM artwork_history').get().document).title,'Original');
  const backup=await (await call(env,'artworks','GET',undefined,cookie)).json();
  assert.equal(backup.artworks[0]._revision,2);
});
test('validation blocks payment tampering, script URLs, malformed values and unknown fields',()=>{
  for(const changes of [{price:1},{file:'replace.jpg'},{purchasePaymentLink:'https://bad.example'},{image:'javascript:alert(1)'},{image:'/paintings/../admin/app.js'},{image:'/paintings/%2e%2e/admin/app.js'},{image:'/paintings/test%3fquery.jpg'},{title:''},{featured:'true'},{tags:['a',3]},{featuredPosition:-1},{thumbnailRotation:45}]) {
    assert.throws(()=>applyArtworkChanges({},changes));
  }
});
test('database failures never fall back to the old snapshot',async()=>{
  const response=await publicCatalog({env:{},request:new Request(origin+'/api/artworks')});
  assert.equal(response.status,503);
});

function addArtwork(sql,file,{featured=true,listed=true,...extra}={}) {
  const document={file,title:file,price:47500,status:'available',featured,listed,
    purchasePaymentLinkId:`plink_${file.replace(/\W/g,'')}`,printOptions:[{size:'Small',amount:3000,paymentLink:'https://buy.stripe.com/print',paymentLinkId:'plink_print',priceId:'price_print',productId:'prod_print'}],...extra};
  sql.prepare('INSERT INTO artworks(file,document,position) VALUES(?,?,?)').run(file,JSON.stringify(document),sql.prepare('SELECT count(*) AS n FROM artworks').get().n);
  return document;
}
test('gallery reordering is durable, includes hidden works, and never updates artwork or payment documents',async()=>{
  const {env,sql}=await fixture();const {cookie}=await enroll(env);
  addArtwork(sql,'second.jpg');addArtwork(sql,'hidden.jpg',{listed:false});
  const before=sql.prepare('SELECT * FROM artworks ORDER BY file').all();
  const initial=await(await call(env,'artworks','GET',undefined,cookie)).json();
  assert.deepEqual(initial._layout.gallery.order,['art.jpg','second.jpg','hidden.jpg']);
  const order=['second.jpg','hidden.jpg','art.jpg'];
  const result=await call(env,'order','PATCH',{scope:'gallery',revision:1,files:order},cookie);
  assert.equal(result.status,200);
  const saved=await result.json();assert.equal(saved._layout.gallery.revision,2);assert.deepEqual(saved._layout.gallery.order,order);
  const publicResult=await(await publicCatalog({env,request:new Request(origin+'/api/artworks')})).json();
  assert.deepEqual(publicResult.artworks.map(a=>a.file),['second.jpg','art.jpg']);
  assert.deepEqual(orderedFeaturedArtworks(publicResult).map(a=>a.file),['art.jpg','second.jpg']);
  assert.deepEqual(sql.prepare('SELECT * FROM artworks ORDER BY file').all(),before);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM catalog_layout_history').get().n,1);
  assert.equal((await call(env,'order','PATCH',{scope:'gallery',revision:1,files:['art.jpg','hidden.jpg','second.jpg']},cookie)).status,409);
});
test('featured order is independent of the gallery and newly featured works are appended',async()=>{
  const {env,sql}=await fixture();const {cookie}=await enroll(env);
  addArtwork(sql,'second.jpg');addArtwork(sql,'third.jpg',{featured:false});
  const save=await call(env,'order','PATCH',{scope:'featured',revision:1,files:['second.jpg','art.jpg']},cookie);
  assert.equal(save.status,200);
  const catalog=await(await publicCatalog({env,request:new Request(origin+'/api/artworks')})).json();
  assert.deepEqual(catalog.artworks.map(a=>a.file),['art.jpg','second.jpg','third.jpg']);
  assert.deepEqual(orderedFeaturedArtworks(catalog).map(a=>a.file),['second.jpg','art.jpg']);
  assert.equal((await call(env,'artworks','PATCH',{file:'third.jpg',revision:1,changes:{featured:true}},cookie)).status,200);
  const latest=await(await call(env,'artworks','GET',undefined,cookie)).json();
  assert.deepEqual(latest._layout.featured.order,['second.jpg','art.jpg','third.jpg']);
  assert.equal((await call(env,'order','PATCH',{scope:'featured',revision:2,files:['art.jpg','second.jpg']},cookie)).status,409);
  assert.equal(latest._layout.gallery.revision,1);
});
test('invalid orders and unauthorized or cross-origin reorders cannot change the layout',async()=>{
  const {env,sql}=await fixture();const {cookie}=await enroll(env);addArtwork(sql,'second.jpg');
  const valid={scope:'gallery',revision:1,files:['second.jpg','art.jpg']};
  assert.equal((await call(env,'order','PATCH',valid)).status,401);
  assert.equal((await call(env,'order','PATCH',valid,cookie,{Origin:'https://bad.example'})).status,403);
  for(const data of [{...valid,scope:'gallery_order = NULL;--'},{...valid,files:['art.jpg','art.jpg']},{...valid,files:[3]}]) assert.equal((await call(env,'order','PATCH',data,cookie)).status,400);
  for(const files of [['art.jpg'],['art.jpg','nonexistent.jpg']]) assert.equal((await call(env,'order','PATCH',{...valid,files},cookie)).status,409);
  assert.equal(sql.prepare('SELECT gallery_revision FROM catalog_meta').get().gallery_revision,1);
});
test('single-statement membership guard rejects changes occurring after order validation',async()=>{
  const {env,sql}=await fixture();const {cookie}=await enroll(env);addArtwork(sql,'second.jpg');
  const prepare=env.ARTWORKS_DB.prepare.bind(env.ARTWORKS_DB);
  env.ARTWORKS_DB.prepare=query=>{
    if (query.startsWith('UPDATE catalog_meta SET featured_order')) {
      sql.exec("UPDATE artworks SET document=json_set(document,'$.featured',0) WHERE file='second.jpg'");
    }
    return prepare(query);
  };
  assert.equal((await call(env,'order','PATCH',{scope:'featured',revision:1,files:['second.jpg','art.jpg']},cookie)).status,409);
  assert.equal(sql.prepare('SELECT featured_revision FROM catalog_meta').get().featured_revision,1);
});
test('original checkout and all print offers retain their IDs and amounts after edits and rearrangement',async t=>{
  const {env,sql}=await fixture();env.STRIPE_SECRET_KEY='local-test-key';const {cookie}=await enroll(env);
  const artwork=addArtwork(sql,'checkout.jpg',{printOptions:['Small','Medium','Large'].map((size,i)=>({size,amount:[3000,5000,7500][i],paymentLink:`https://buy.stripe.com/print${i}`,paymentLinkId:`plink_print${i}`,priceId:`price_print${i}`,productId:'prod_print'}))});
  const stripe=t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,`https://api.stripe.com/v1/payment_links/${artwork.purchasePaymentLinkId}`);
    assert.equal(options.method,'GET');return Response.json({active:true,url:'https://buy.stripe.com/original'});
  });
  assert.equal((await call(env,'artworks','PATCH',{file:artwork.file,revision:1,changes:{title:'Edited title',description:'Edited on the website',size:'12 × 12 in',featured:true}},cookie)).status,200);
  assert.equal((await call(env,'order','PATCH',{scope:'gallery',revision:1,files:[artwork.file,'art.jpg']},cookie)).status,200);
  assert.equal((await call(env,'order','PATCH',{scope:'featured',revision:1,files:['art.jpg',artwork.file]},cookie)).status,200);
  const live=await(await publicCatalog({env,request:new Request(origin+'/api/artworks')})).json();
  const updated=live.artworks.find(a=>a.file===artwork.file);
  assert.equal(updated.title,'Edited title');assert.equal(updated.price,artwork.price);assert.equal(updated.purchasePaymentLinkId,artwork.purchasePaymentLinkId);assert.deepEqual(updated.printOptions,artwork.printOptions);
  const request=new Request(origin+'/api/checkout',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({artwork:artwork.file,price:1})});
  const result=await checkout({env,request});assert.equal(result.status,200);assert.deepEqual(await result.json(),{url:'https://buy.stripe.com/original'});assert.equal(stripe.mock.callCount(),1);
});
test('drag and keyboard moves preserve membership and safely reconcile changed selections',()=>{
  assert.deepEqual(moveArtwork(['a','b','c'],'a','c',true),['b','c','a']);
  assert.deepEqual(moveArtwork(['a','b','c'],'c','a',false),['c','a','b']);
  assert.deepEqual(moveArtwork(['a','b'],'missing','b'),['a','b']);
  assert.deepEqual(reconcileOrder(['b','missing','b'],['a','b','c']),['b','a','c']);
});
