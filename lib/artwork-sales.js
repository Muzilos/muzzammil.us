import { hash, now } from './admin-auth.js';
import { stripe } from './stripe.js';

const site = 'muzzammil.us';
const origin = `https://${site}`;
const statuses = ['available', 'sold', 'reserved', 'unavailable'];
const paymentLinkId = /^plink_[A-Za-z0-9]+$/;
const checkoutSessionId = /^cs_(live|test)_[A-Za-z0-9]+$/;

export const artworkSalesEnabled = env => env.SITE_ENVIRONMENT !== 'staging';

function conflict(message, code) {
  return Object.assign(new Error(message), { status: 409, code });
}

export async function artworkSaleSettings(env) {
  if (!artworkSalesEnabled(env)) return { enabled: false, pending: [] };
  const { results } = await env.ARTWORKS_DB.prepare('SELECT file, price, status FROM artwork_sale_updates').all();
  return { enabled: true, pending: results.map(row => ({ ...row, price: JSON.parse(row.price) })) };
}

function isOriginalLink(link, file) {
  return link.metadata?.site === site && link.metadata.kind === 'original' && link.metadata.artwork === file;
}

async function artworkLinks(env, file) {
  const links = [];
  let after;
  do {
    const query = new URLSearchParams({ limit: 100 });
    if (after) query.set('starting_after', after);
    const page = await stripe(env, `payment_links?${query}`);
    links.push(...page.data.filter(link => isOriginalLink(link, file)));
    after = page.has_more ? page.data.at(-1).id : undefined;
  } while (after);
  return links;
}

const hasPurchase = link => link.restrictions?.completed_sessions?.count > 0;

async function readOffer(env, id, artwork) {
  if (!paymentLinkId.test(id)) throw conflict('This artwork needs its Stripe link reviewed before editing its sale details.');
  const link = await stripe(env, `payment_links/${id}?expand[]=line_items`);
  const restriction = link.restrictions?.completed_sessions;
  const lines = link.line_items?.data;
  const price = lines?.[0]?.price;
  if (!isOriginalLink(link, artwork.file) || restriction?.limit !== 1 || !Number.isInteger(restriction.count) ||
      lines?.length !== 1 || lines[0].quantity !== 1 || price?.currency !== 'usd' || price.type !== 'one_time' ||
      (artwork.stripeProductId && price.product !== artwork.stripeProductId)) {
    throw conflict('The existing Stripe offer needs review before this sale can be updated.');
  }
  return { link, price, purchased: hasPurchase(link) };
}

async function openCheckouts(env, links) {
  const byLink = await Promise.all(links.map(async link => {
    const sessions = [];
    const query = new URLSearchParams({ payment_link: link.id, status: 'open', limit: 100 });
    while (true) {
      const page = await stripe(env, `checkout/sessions?${query}`);
      sessions.push(...page.data);
      if (!page.has_more) return sessions;
      query.set('starting_after', page.data.at(-1).id);
    }
  }));
  return byLink.flat();
}

async function hasCompletedCheckout(env, links) {
  const pages = await Promise.all(links.map(link => {
    const query = new URLSearchParams({ payment_link: link.id, status: 'complete', limit: 1 });
    return stripe(env, `checkout/sessions?${query}`);
  }));
  return pages.some(page => page.data.length > 0);
}

function checkoutConflict(count) {
  const detail = count === 1 ? '1 Stripe checkout is open' : `${count} Stripe checkouts are open`;
  return conflict(`${detail} for this original. Wait for them to close or cancel them to save.`, 'open_checkouts');
}

function purchaseConflict() {
  return conflict('Stripe records a completed checkout for this original. Review the payment before offering it for sale again.');
}

async function expireCheckout(env, { id }) {
  if (!checkoutSessionId.test(id)) throw new Error('Stripe returned an invalid checkout ID.');
  const path = `checkout/sessions/${id}`;
  let session;
  try { session = await stripe(env, `${path}/expire`, {}); }
  catch { session = await stripe(env, path); }
  // The buyer or Stripe's timer may finish the session before the expire call.
  if (session.status === 'expired' || session.status === 'complete') return session.status;
  throw new Error('Stripe did not expire the previous checkout.');
}

async function closeOffers(env, links, artwork, buyable, cancelOpenCheckouts) {
  if (!links.length) return;
  const active = links.filter(link => link.active);
  const path = `${origin}/paintings/?artwork=${encodeURIComponent(artwork.slug || artwork.file)}`;
  let completed = false;
  // Block new sessions before checking or expiring the remaining sessions.
  for (const link of active) {
    const disabled = await stripe(env, `payment_links/${link.id}`, {
      active: 'false', inactive_message: `View the artwork and its current availability at ${path}`
    });
    if (disabled.active !== false) throw new Error('Stripe did not close a previous link.');
    completed ||= hasPurchase(disabled);
  }
  if (buyable && completed) throw purchaseConflict();

  const open = await openCheckouts(env, links);
  if (open.length && !cancelOpenCheckouts) {
    const current = await Promise.all(links.map(link => stripe(env, `payment_links/${link.id}`)));
    if (buyable && (current.some(hasPurchase) || await hasCompletedCheckout(env, links))) throw purchaseConflict();
    for (const link of current.filter(link => !hasPurchase(link) && active.some(old => old.id === link.id))) {
      const reopened = await stripe(env, `payment_links/${link.id}`, { active: 'true', inactive_message: 'This original is no longer available.' });
      if (!reopened.active) throw new Error('Stripe did not restore the previous checkout.');
    }
    throw checkoutConflict(open.length);
  }

  for (const session of open) {
    if (await expireCheckout(env, session) === 'complete' && buyable) throw purchaseConflict();
  }
  if (cancelOpenCheckouts && (await openCheckouts(env, links)).length) throw new Error('A previous checkout is still open.');
  if (buyable && await hasCompletedCheckout(env, links)) throw purchaseConflict();
}

async function createPrice(env, artwork, old, amount) {
  const reference = `muzz_original_${(await hash(artwork.file)).slice(0, 20)}`;
  let productId = artwork.stripeProductId || old?.price.product;
  if (!productId) {
    productId = `prod_${reference}`;
    let product;
    try { product = await stripe(env, `products/${productId}`); }
    catch (error) { if (error.stripeStatus !== 404) throw error; }
    product ||= await stripe(env, 'products', {
      id: productId, name: artwork.title, shippable: 'true',
      'metadata[site]': site, 'metadata[kind]': 'original',
      'metadata[reference]': reference, 'metadata[artwork]': artwork.file
    }, `muzz-original-product-${reference}`);
    if (!product.active || product.metadata?.artwork !== artwork.file || product.metadata.site !== site) {
      throw conflict('The Stripe product needs review before this artwork can be offered for sale.');
    }
  }
  if (!/^prod_[A-Za-z0-9_]+$/.test(productId)) throw conflict('The Stripe product ID needs review.');
  const lookup = `${reference}_${(await hash('standard')).slice(0, 20)}_${amount}`;
  const query = new URLSearchParams({ 'lookup_keys[]': lookup });
  const { data } = await stripe(env, `prices?${query}`);
  const taxBehavior = old?.price.tax_behavior || 'unspecified';
  const price = data[0] || await stripe(env, 'prices', {
    product: productId, currency: 'usd', unit_amount: String(amount), tax_behavior: taxBehavior,
    nickname: 'Original', lookup_key: lookup, 'metadata[site]': site, 'metadata[kind]': 'original'
  }, `muzz-original-price-${lookup}`);
  if (!price.active || price.product !== productId || price.currency !== 'usd' || price.type !== 'one_time' ||
      price.unit_amount !== amount || price.tax_behavior !== taxBehavior) {
    throw conflict('The matching Stripe price needs review before this artwork can be repriced.');
  }
  return price;
}

async function createLink(env, artwork, price, operation) {
  const meta = { site, kind: 'original', environment: 'production', artwork: artwork.file,
    reference: `production_${price.lookup_key}`, sale_update: operation.id };
  const body = {
    'line_items[0][price]': price.id, 'line_items[0][quantity]': '1',
    customer_creation: 'always', submit_type: 'pay', 'restrictions[completed_sessions][limit]': '1',
    inactive_message: 'This original is no longer available.', 'after_completion[type]': 'redirect',
    'after_completion[redirect][url]': `${origin}/success.html?session_id={CHECKOUT_SESSION_ID}`
  };
  for (const [key, value] of Object.entries(meta)) {
    body[`metadata[${key}]`] = value;
    body[`payment_intent_data[metadata][${key}]`] = value;
  }
  return stripe(env, 'payment_links', body, `muzz-original-sale-${operation.id}`);
}

function checkoutFields(link, product) {
  const url = new URL(link.url);
  if (!paymentLinkId.test(link.id) || url.protocol !== 'https:' || url.hostname !== 'buy.stripe.com') {
    throw new Error('Stripe did not return a hosted Payment Link.');
  }
  return { purchasePaymentLinkId: link.id, purchasePaymentLink: url.href, stripeProductId: product };
}

async function paymentChanges(env, artwork, amount, status, operation, cancelOpenCheckouts) {
  const buyable = status === 'available' && typeof amount === 'number' && amount > 0;
  const oldId = artwork.purchasePaymentLinkId;
  const links = await artworkLinks(env, artwork.file);
  const replacement = links.find(link => link.metadata.sale_update === operation.id);
  const previous = links.filter(link => link.id !== replacement?.id);
  const currentId = oldId || previous.find(link => link.active)?.id || previous[0]?.id;
  const old = currentId ? await readOffer(env, currentId, artwork) : null;
  const history = old ? [old.link, ...previous.filter(link => link.id !== currentId)] : previous;
  if (buyable && history.some(hasPurchase)) throw purchaseConflict();
  if (replacement) {
    const next = await readOffer(env, replacement.id, artwork);
    if (history.some(link => link.active) || next.price.unit_amount !== amount) throw new Error('The replacement offer needs review.');
    // If this checkout sold before a lost database response, publish Sold.
    if (next.purchased) return { ...checkoutFields(next.link, next.price.product), status: 'sold' };
    if (!next.link.active) throw new Error('The replacement link is inactive.');
    return checkoutFields(next.link, next.price.product);
  }
  const reuse = buyable && old?.price.unit_amount === amount && old.price.active;
  if (reuse && old.link.active && !history.some(link => link.active && link.id !== currentId)) {
    return checkoutFields(old.link, old.price.product);
  }
  if (!cancelOpenCheckouts) {
    const open = await openCheckouts(env, history);
    if (open.length) throw checkoutConflict(open.length);
  }
  const price = buyable && !reuse ? await createPrice(env, artwork, old, amount) : null;
  await closeOffers(env, history, artwork, buyable, cancelOpenCheckouts);
  if (!buyable) return {};
  if (reuse) {
    const link = await stripe(env, `payment_links/${old.link.id}`, { active: 'true' });
    if (!link.active) throw new Error('Stripe did not reopen the original.');
    return checkoutFields(link, old.price.product);
  }
  const link = await createLink(env, artwork, price, operation);
  const next = await readOffer(env, link.id, artwork);
  if (next.price.id !== price.id) throw new Error('Stripe did not use the replacement price.');
  if (!next.link.active && !next.purchased) throw new Error('Stripe did not open the replacement checkout.');
  return { ...checkoutFields(next.link, price.product), ...(next.purchased && { status: 'sold' }) };
}

const loadArtwork = (db, file) => db.prepare('SELECT document, revision FROM artworks WHERE file = ?').bind(file).first();

export async function saveArtworkSale(env, { file, revision, price, status, cancelOpenCheckouts = false }) {
  if (!artworkSalesEnabled(env)) throw Object.assign(new Error('Manage artwork sales on the live website.'), { status: 403 });
  const validPrice = price === 'Inquire' || price === 0 || (Number.isInteger(price) && price >= 50 && price <= 99999999);
  if (typeof file !== 'string' || !Number.isInteger(revision) || !validPrice || !statuses.includes(status) || typeof cancelOpenCheckouts !== 'boolean') {
    throw Object.assign(new Error('Enter a valid price and sale status.'), { status: 400 });
  }
  const db = env.ARTWORKS_DB;
  const clock = now();
  const row = await loadArtwork(db, file);
  if (!row) throw Object.assign(new Error('Artwork not found.'), { status: 404 });
  const amount = JSON.stringify(price);
  await db.prepare(`INSERT INTO artwork_sale_updates (file, id, price, status)
    SELECT file, ?, ?, ? FROM artworks WHERE file = ? AND revision = ? ON CONFLICT(file) DO NOTHING`)
    .bind(crypto.randomUUID(), amount, status, file, revision).run();
  const owner = crypto.randomUUID();
  // Stripe requests time out individually. A crashed worker's lease expires.
  const operation = await db.prepare(`UPDATE artwork_sale_updates SET owner = ?, lease_until = ?, attempts = attempts + 1
    WHERE file = ? AND price = ? AND status = ? AND lease_until <= ?
      AND EXISTS (SELECT 1 FROM artworks WHERE file = ? AND revision = ?) RETURNING *`)
    .bind(owner, clock + 300, file, amount, status, clock, file, revision).first();
  if (!operation) throw conflict('This artwork changed or already has a sale update in progress. Reload before saving.');

  const release = () => db.prepare('DELETE FROM artwork_sale_updates WHERE file = ? AND owner = ?').bind(file, owner);
  try {
    const artwork = JSON.parse((await loadArtwork(db, file)).document);
    const checkout = await paymentChanges(env, artwork, price, status, operation, cancelOpenCheckouts);
    const changes = { price, status, ...checkout };
    const [saved] = await db.batch([
      db.prepare(`UPDATE artworks SET document = json_patch(document, ?), revision = revision + 1, updated_at = ?
        WHERE file = ? AND EXISTS (SELECT 1 FROM artwork_sale_updates WHERE file = ? AND owner = ?)`)
        .bind(JSON.stringify(changes), now(), file, file, owner),
      release()
    ]);
    if (!saved.meta.changes) throw new Error('The catalog sale was not saved.');
    const updated = await loadArtwork(db, file);
    return { ...JSON.parse(updated.document), _revision: updated.revision };
  } catch (error) {
    if (error.status === 409) { await release().run(); throw error; }
    await db.prepare('UPDATE artwork_sale_updates SET lease_until = 0, owner = NULL WHERE file = ? AND owner = ?').bind(file, owner).run();
    throw Object.assign(new Error('The sale update is pending. Save the same price and status again to finish.'), { status: 502 });
  }
}
