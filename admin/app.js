import { initializeInvoices } from './invoices.js?v=20261125-invoices-1';
import { initializeAnnouncement } from './announcement.js?v=1';
const $ = id => document.getElementById(id);
const billing = initializeInvoices({ api });
const announcement = initializeAnnouncement({ api });
let catalog, selected, dirty = false, saleDirty = false, saving = false;
let saleSettings = { enabled: false, pending: [] };
const sections = { artworks: 'studio', invoices: 'billing', announcement: 'announcement' };
const query = new URLSearchParams(location.search);
const requestedSection = query.get('section');
let section = Object.hasOwn(sections, requestedSection) ? requestedSection : 'artworks';
const requestedReturn = query.get('returnTo');
const returnTo = ['/?edit=1','/paintings/?edit=1'].includes(requestedReturn) ? requestedReturn : null;
const fragment = new URLSearchParams(location.hash.slice(1));
let setupToken = fragment.get('setup');
const legacyPairLink = fragment.has('pair');
if (location.hash) history.replaceState(null, '', location.pathname);
// Handle enrollment links pasted into an already-open admin tab.
// Old pairing links now lead to the regular authenticator login.
window.addEventListener('hashchange', () => {
  const next = new URLSearchParams(location.hash.slice(1));
  if (next.has('setup') || next.has('pair')) location.reload();
});
function message(text = '', error = false) { $('message').textContent = text; $('message').classList.toggle('error', error); }
async function api(path, method = 'GET', body) {
  const response = await fetch(`/api/admin/${path}`, { method, credentials: 'same-origin', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !['login', 'setup'].includes(path)) showLogin();
    throw Object.assign(new Error(result.error || 'Request failed.'), { status: response.status, code: result.code });
  }
  return result;
}
function showLogin() {
  for (const id of [...Object.values(sections), 'dashboard-nav','setup','logout']) $(id).hidden = true;
  $('login').hidden = false;
}
function list() {
  const query = $('search').value.toLowerCase();
  const artworks = catalog.artworks.filter(a => `${a.title} ${a.file}`.toLowerCase().includes(query));
  $('count').textContent = `${artworks.length} artworks`;
  $('artwork-list').replaceChildren(...artworks.map(artwork => {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = artwork.title;
    button.setAttribute('aria-current', String(selected?.file === artwork.file));
    const detail = document.createElement('small');
    detail.textContent = `${artwork.listed === false ? 'Hidden' : 'Listed'}${artwork.featured ? ' · Featured' : ''}`;
    button.append(detail);
    button.addEventListener('click', () => {
      if (!saving && (!(dirty || saleDirty) || confirm('Discard your unsaved changes?'))) select(artwork);
    });
    return button;
  }));
}
function updateSaleControls() {
  const pending = saleSettings.pending.some(change => change.file === selected?.file);
  $('sale-save').disabled = saving || !saleSettings.enabled;
  $('sale-cancel-checkouts').disabled = $('sale-save').disabled;
  $('sale-price').disabled = $('sale-status').disabled = $('sale-save').disabled || pending;
  $('save').disabled = saving;
}
function fillSale(artwork) {
  const pending = saleSettings.pending.find(change => change.file === artwork.file);
  const sale = pending || artwork;
  $('sale-price').value = typeof sale.price === 'number' ? (sale.price / 100).toFixed(2) : sale.price || '0.00';
  $('sale-status').value = sale.status || 'available';
  $('sale-cancel-checkouts').hidden = true;
  $('sale-feedback').textContent = pending ? 'Save again to finish the pending update.' : saleSettings.enabled ? '' : 'Manage artwork sales on muzzammil.us.';
  $('sale-feedback').classList.remove('error');
  saleDirty = false;
  updateSaleControls();
}
function select(artwork, { preserveSale = false } = {}) {
  selected = artwork; dirty = false;
  const form = $('editor'); $('artwork-editor').hidden = false;
  for (const key of ['title','description','size','medium','collection']) form.elements[key].value = artwork[key] || '';
  for (const key of ['image','thumbnail']) form.elements[key].value = (artwork[key] || '').replace(/ /g, '%20');
  form.elements.tags.value = (artwork.tags || []).join(', ');
  form.elements.thumbnailRotation.value = artwork.thumbnailRotation || 0;
  form.elements.listed.checked = artwork.listed !== false;
  form.elements.featured.checked = Boolean(artwork.featured);
  $('editor-title').textContent = artwork.title; $('file').textContent = artwork.file;
  $('preview').src = artwork.thumbnail || artwork.image || `/paintings/-/${artwork.file}`;
  if (!preserveSale) fillSale(artwork);
  $('view').href = `/paintings/?artwork=${encodeURIComponent(artwork.slug || artwork.file)}`;
  list();
}
async function load() {
  for (const id of ['login','setup']) $(id).hidden = true;
  $('logout').hidden = $('dashboard-nav').hidden = false;
  for (const [name, id] of Object.entries(sections)) {
    $(id).hidden = section !== name;
    $(`open-${name}`).setAttribute('aria-pressed', String(section === name));
  }
  if (section === 'invoices') { await billing.load(); return; }
  if (section === 'announcement') { await announcement.load(); return; }
  [catalog, saleSettings] = await Promise.all([api('artworks'), api('artwork-sale')]);
  const artwork = catalog.artworks.find(a => a.file === selected?.file) || catalog.artworks[0];
  if (artwork) select(artwork); else list();
}
for (const name of Object.keys(sections)) $(`open-${name}`).addEventListener('click', async () => {
  if (saving || ((dirty || saleDirty) && !confirm('Discard your unsaved artwork changes?'))) return;
  dirty = saleDirty = false; section = name;
  const url = new URL(location.href); url.searchParams.set('section', name); history.replaceState(null, '', url);
  try { await load(); message(); } catch (error) { message(error.message, true); }
});
for (const type of ['login','setup']) $(`${type}-form`).addEventListener('submit', async event => {
  event.preventDefault(); const button = event.target.querySelector('button'); button.disabled = true;
  try {
    await api(type, 'POST', { code: event.target.elements.code.value, ...(type === 'setup' ? { token: setupToken } : {}) });
    const session = await api('session');
    if (!session.authenticated) throw new Error('Your browser did not retain the sign-in cookies. Allow cookies for this website, then enter a fresh authenticator code.');
    setupToken = null; $('setup-key').value = ''; $('authenticator-link').removeAttribute('href'); event.target.reset();
    if (returnTo) { location.replace(returnTo); return; }
    await load(); message('Signed in.');
  } catch (error) { message(error.message, true); }
  finally { button.disabled = false; }
});
$('copy-key').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('setup-key').value); message('Setup key copied.'); } catch { $('setup-key').select(); message('Copy the selected setup key.'); } });
$('logout').addEventListener('click', async () => {
  if (saving || ((dirty || saleDirty || billing.hasDraft() || announcement.hasDraft()) && !confirm('Discard your unsaved changes and sign out?'))) return;
  try { await api('logout','POST',{}); dirty = saleDirty = false; selected = catalog = null; $('editor').reset(); $('sale-editor').reset(); $('preview').removeAttribute('src'); $('artwork-list').replaceChildren(); billing.clear(); announcement.clear(); showLogin(); message('Signed out. Enter a fresh authenticator code to sign in again.'); }
  catch (error) { message(error.message,true); }
});
$('search').addEventListener('input', list);
$('editor').addEventListener('input', () => { dirty = true; });
$('sale-editor').addEventListener('input', () => {
  saleDirty = true;
  if (!$('sale-cancel-checkouts').hidden) {
    $('sale-cancel-checkouts').hidden = true;
    $('sale-feedback').textContent = '';
  }
});
$('reload').addEventListener('click', async () => { if (saving || ((dirty || saleDirty) && !confirm('Discard your unsaved changes?'))) return; try { await load(); message('Loaded the latest catalog.'); } catch (error) { message(error.message,true); } });
$('sale-editor').addEventListener('submit', async event => {
  event.preventDefault();
  if (saving || !saleSettings.enabled) return;
  const feedback = $('sale-feedback');
  const entered = $('sale-price').value.trim();
  const price = /^inquire$/i.test(entered) ? 'Inquire' : /^\d{1,6}(\.\d{1,2})?$/.test(entered) ? Math.round(Number(entered) * 100) : null;
  if (price === null || (typeof price === 'number' && price > 0 && price < 50)) {
    feedback.textContent = 'Enter a price of $0.50 or more, 0, or Inquire.';
    feedback.classList.add('error');
    return;
  }
  const status = $('sale-status').value;
  const { file, _revision: revision } = selected;
  const cancelButton = $('sale-cancel-checkouts');
  const cancelOpenCheckouts = event.submitter === cancelButton && !cancelButton.hidden;
  saving = true;
  updateSaleControls();
  feedback.classList.remove('error');
  feedback.textContent = cancelOpenCheckouts ? 'Canceling open Stripe checkouts and saving…' : 'Updating the gallery and Stripe…';
  try {
    const { artwork } = await api('artwork-sale', 'PATCH', { file, revision, price, status, cancelOpenCheckouts });
    catalog.artworks[catalog.artworks.findIndex(a => a.file === file)] = artwork;
    selected = artwork;
    saleSettings.pending = saleSettings.pending.filter(change => change.file !== file);
    fillSale(artwork);
    feedback.textContent = 'Saved. The gallery and checkout now use these sale details.';
    list();
  } catch (error) {
    if (error.status === 502) saleSettings.pending = [...saleSettings.pending.filter(change => change.file !== file), { file, price, status }];
    if (error.status === 409) {
      try {
        saleSettings = await api('artwork-sale');
        if (saleSettings.pending.some(change => change.file === file)) fillSale(selected);
      } catch { /* Keep the previous draft available. */ }
    }
    cancelButton.hidden = error.code !== 'open_checkouts' && !(cancelOpenCheckouts && error.status === 502);
    feedback.textContent = error.message;
    feedback.classList.add('error');
  } finally {
    saving = false;
    updateSaleControls();
  }
});
$('editor').addEventListener('submit', async event => {
  event.preventDefault();
  if (saving) return;
  const form = event.target; saving = true; updateSaleControls();
  try {
    const changes = Object.fromEntries(['title','description','size','medium','image','thumbnail','collection'].map(key => [key,form.elements[key].value]));
    Object.assign(changes, { tags: form.elements.tags.value.split(',').map(s => s.trim()).filter(Boolean), featured: form.elements.featured.checked, listed: form.elements.listed.checked, thumbnailRotation: Number(form.elements.thumbnailRotation.value) });
    const { artwork } = await api('artworks', 'PATCH', { file: selected.file, revision: selected._revision, changes });
    catalog.artworks[catalog.artworks.findIndex(a => a.file === artwork.file)] = artwork;
    select(artwork, { preserveSale: true }); message('Saved. The website now uses these details.');
  } catch (error) { message(error.message,true); }
  finally { saving = false; updateSaleControls(); }
});
$('export').addEventListener('click', async () => {
  try {
    const fresh = await api('artworks');
    const url = URL.createObjectURL(new Blob([JSON.stringify(fresh,null,2)], {type:'application/json'}));
    const link = document.createElement('a'); link.href = url; link.download = `artworks-${new Date().toISOString().slice(0,10)}.json`; link.click(); URL.revokeObjectURL(url);
  } catch (error) { message(error.message,true); }
});
window.addEventListener('beforeunload', event => { if (dirty || saleDirty || saving || billing.hasDraft() || announcement.hasDraft()) { event.preventDefault(); event.returnValue = ''; } });
try {
  if (setupToken) {
    const setup = await api('setup','POST',{token:setupToken});
    $('setup-key').value = setup.secret; $('authenticator-link').href = setup.uri;
    $('setup').hidden = false; message('Add this account to your authenticator app, then confirm a code.');
  } else {
    const session = await api('session');
    if (session.authenticated) { if (returnTo) location.replace(returnTo); else { await load(); message(); } }
    else { showLogin(); message(legacyPairLink ? 'Browser pairing is no longer needed. Enter a fresh authenticator code.' : 'Enter a fresh code from your authenticator.'); }
  }
} catch (error) { showLogin(); message(error.message,true); }
