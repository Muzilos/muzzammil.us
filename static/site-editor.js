import { moveArtwork, reconcileOrder } from './artwork-order.js';

const element = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const button = (text, action, label) => {
  const node = element('button', '', text);
  node.type = 'button';
  if (label) node.setAttribute('aria-label', label);
  node.addEventListener('click', action);
  return node;
};

export function createSiteEditor({ render }) {
  const scope = document.getElementById('paintings') ? 'gallery' : 'featured';
  const returnTo = scope === 'gallery' ? '/paintings/?edit=1' : '/?edit=1';
  let active = false, busy = false, catalog, order = [], savedOrder = [], undo = [];
  let drag, preview, dialog, editTrigger, editingFile;
  const toolbar = element('aside', 'site-editor-toolbar');
  toolbar.setAttribute('aria-label', 'Site editor');
  const status = element('span', 'site-editor-status');
  status.setAttribute('role', 'status');
  const toggle = button('Edit this page', () => active ? finish() : begin());
  const save = button('Save order', saveOrder);
  const back = button('Undo move', () => { if (undo.length && !busy) { order = undo.pop(); redraw(); notify('Move undone. Save the order to publish.'); } });
  const discard = button('Discard order', () => { order = [...savedOrder]; undo = []; redraw(); notify('Restored the saved order.'); });
  const reload = button('Reload', async () => {
    if (pending() && !confirm('Discard your unsaved order and reload?')) return;
    try { setCatalog(await api('artworks')); undo = []; redraw(); notify('Loaded the latest artwork details and order.'); }
    catch (error) { notify(error.message, true); }
  });
  const home = element('a', '', 'Home'); home.href = '/?edit=1';
  const gallery = element('a', '', 'Gallery'); gallery.href = '/paintings/?edit=1';
  const admin = element('a', '', 'Admin'); admin.href = '/admin/';
  const login = element('a', '', 'Sign in to edit'); login.href = `/admin/?returnTo=${encodeURIComponent(returnTo)}`;
  login.target = '_blank'; login.rel = 'noopener'; login.hidden = true;
  toolbar.append(toggle, save, back, discard, reload, home, gallery, admin, login, status);
  const strip = element('section', 'site-editor-featured');
  strip.setAttribute('aria-label', 'Arrange featured artworks');
  const stripTitle = element('h2', '', 'Featured order');
  const stripHelp = element('p', '', 'Drag a handle to arrange the homepage sequence, or use the arrow buttons.');
  const tiles = element('div', 'site-editor-tiles');
  strip.append(stripTitle, stripHelp, tiles);

  function notify(text, error = false) { status.textContent = text; status.classList.toggle('is-error', error); }
  function pending() { return JSON.stringify(order) !== JSON.stringify(savedOrder); }
  async function api(path, method = 'GET', body) {
    const response = await fetch(`/api/admin/${path}`, { method, cache: 'no-store', credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 401) { login.hidden = false; throw new Error('Your session expired. Sign in again using the link above, then retry your save.'); }
      throw new Error(result.error || 'Could not save. Please try again.');
    }
    login.hidden = true;
    return result;
  }
  function setCatalog(next, preserve = false) {
    catalog = next;
    savedOrder = [...catalog._layout[scope].order];
    order = preserve ? reconcileOrder(order, savedOrder) : [...savedOrder];
  }
  function arranged() {
    const next = { ...catalog, artworks: catalog.artworks.map(a => ({ ...a, ...(preview?.file === a.file ? preview : {}) })) };
    if (scope === 'gallery') {
      const byFile = new Map(next.artworks.map(a => [a.file, a]));
      next.artworks = reconcileOrder(order, [...byFile.keys()]).map(file => byFile.get(file));
    } else {
      order.forEach((file,index) => {
        const artwork = next.artworks.find(a => a.file === file);
        if (artwork) artwork.featuredPosition = index + 1;
      });
    }
    return next;
  }
  function updateToolbar() {
    toggle.textContent = active ? 'Preview site' : 'Edit this page';
    for (const control of [save,back,discard,reload]) control.hidden = !active;
    save.disabled = busy || !pending(); back.disabled = busy || !undo.length; discard.disabled = busy || !pending();
    toggle.disabled = reload.disabled = busy;
    toolbar.classList.toggle('has-changes', active && pending());
  }
  function redraw() {
    const scroll = window.scrollY;
    render(arranged(), active);
    updateToolbar();
    if (active) decorate(); else strip.remove();
    window.scrollTo({ top: scroll, behavior: 'instant' });
  }
  async function begin() {
    if (busy) return;
    try {
      busy = true; toggle.disabled = true; notify('Loading editor…');
      setCatalog(await api('artworks')); active = true; undo = [];
      document.body.classList.add('site-editing');
      const url = new URL(location.href); url.searchParams.set('edit','1'); history.replaceState(history.state,'',url);
      redraw(); notify(scope === 'gallery' ? 'Click an artwork to edit. Drag its handle to reorder; arrows also work. Hidden pieces are marked.' : 'Click the featured artwork to edit. Arrange its sequence in the strip below.');
    } catch (error) { notify(error.message, true); }
    finally { busy = false; if (active) redraw(); else updateToolbar(); }
  }
  function finish() {
    if (pending() && !confirm('Discard the unsaved order and preview the saved site?')) return;
    order = [...savedOrder]; preview = null; active = false; undo = [];
    document.body.classList.remove('site-editing');
    const url = new URL(location.href); url.searchParams.delete('edit'); history.replaceState(history.state,'',url);
    redraw(); notify('Visitor preview. Your editing controls are private.');
  }
  function move(file, target, after) {
    if (busy) return;
    const next = moveArtwork(order,file,target,after);
    if (JSON.stringify(next) === JSON.stringify(order)) return;
    undo.push([...order]); order = next; redraw();
    notify('Order changed in your preview. Save order to publish it.');
  }
  async function saveOrder() {
    if (busy || !pending()) return;
    busy = true; updateToolbar(); notify('Saving order…');
    try {
      setCatalog(await api('order','PATCH',{scope,revision:catalog._layout[scope].revision,files:order}));
      redraw(); notify('Order saved. Visitors now see this sequence.');
    } catch (error) { notify(error.message,true); }
    finally { busy = false; redraw(); }
  }
  function controls(artwork, index) {
    const bar = element('div','site-editor-card-tools');
    const handle = button('⠿', () => {}, `Drag ${artwork.title} to reorder`);
    handle.className = 'site-editor-handle'; handle.dataset.dragFile = artwork.file;
    handle.title = 'Drag to reorder. You can also use the move buttons.';
    const edit = button('Edit', event => editor.edit(artwork.file,event.currentTarget), `Edit ${artwork.title}`);
    const earlier = button('↑', () => move(artwork.file,order[index-1],false), `Move ${artwork.title} earlier`);
    const later = button('↓', () => move(artwork.file,order[index+1],true), `Move ${artwork.title} later`);
    earlier.disabled = busy || index === 0; later.disabled = busy || index === order.length-1;
    handle.disabled = edit.disabled = busy;
    for (const [control,delta] of [[earlier,-1],[later,1]]) control.addEventListener('click',() => {
      const card = [...document.querySelectorAll('[data-edit-file]')].find(node => node.dataset.editFile === artwork.file);
      const control = card?.querySelectorAll('.site-editor-card-tools button')[delta < 0 ? 2 : 3];
      (control?.disabled ? card?.querySelector('.site-editor-handle') : control)?.focus({preventScroll:true});
    });
    bar.append(handle,edit,earlier,later);
    const badge = element('span','site-editor-badge',artwork.listed === false ? 'Hidden' : artwork.featured ? 'Featured' : '');
    bar.append(badge);
    return bar;
  }
  function decorate() {
    if (scope === 'gallery') {
      for (const card of document.querySelectorAll('#paintings > [data-artwork-file]')) {
        const artwork = catalog.artworks.find(a => a.file === card.dataset.artworkFile);
        card.dataset.editFile = artwork.file;
        card.classList.toggle('site-editor-hidden', artwork.listed === false);
        card.prepend(controls(artwork,order.indexOf(artwork.file)));
      }
    } else {
      tiles.replaceChildren(...order.map((file,index) => {
        const artwork = catalog.artworks.find(a => a.file === file);
        const tile = element('article','site-editor-tile'); tile.dataset.editFile = file;
        tile.classList.toggle('site-editor-hidden',artwork.listed === false);
        const image = element('img'); image.src = artwork.thumbnail || artwork.image || `/paintings/-/${file}`; image.alt = artwork.title; image.draggable = false;
        tile.append(image,element('p','',`${index+1}. ${artwork.title}`),controls(artwork,index));
        return tile;
      }));
      document.querySelector('.featured-section').append(strip);
    }
  }
  function closeEditor() {
    preview = null; dialog?.close(); dialog?.remove(); dialog = null;
    redraw();
    const card = [...document.querySelectorAll('[data-edit-file]')].find(node => node.dataset.editFile === editingFile);
    (card?.querySelector('.site-editor-card-tools button:nth-child(2)') || document.querySelector('.featured-slide') || editTrigger)?.focus({preventScroll:true});
  }
  const editor = {
    get active() { return active; },
    async init() {
      const session = await api('session');
      const requested = new URLSearchParams(location.search).get('edit') === '1';
      if (!session.authenticated && !requested) return;
      const css = element('link'); css.rel = 'stylesheet'; css.href = '/static/site-editor.css?v=20261114-live-1'; document.head.append(css);
      document.body.prepend(toolbar); updateToolbar();
      const size = new ResizeObserver(() => {
        document.documentElement.style.setProperty('--site-editor-toolbar-height', `${toolbar.getBoundingClientRect().height}px`);
      });
      size.observe(toolbar);
      if (session.authenticated) { if (requested) await begin(); }
      else { toggle.hidden = true; login.hidden = false; notify('Sign in with your authenticator to edit this page.'); }
    },
    edit(file, trigger) {
      if (!active || busy) return;
      const artwork = catalog.artworks.find(a => a.file === file);
      if (!artwork) return;
      editTrigger = trigger;
      editingFile = file;
      dialog = element('dialog','site-editor-dialog');
      dialog.setAttribute('aria-labelledby','site-editor-heading');
      const form = element('form');
      const heading = element('h2','','Edit artwork'); heading.id = 'site-editor-heading';
      const help = element('p','', 'Changes preview on the page. Save artwork to publish them.');
      const image = element('img','site-editor-preview'); image.src = artwork.thumbnail || artwork.image || `/paintings/-/${file}`; image.alt = artwork.title;
      form.append(heading,help,image);
      const fields = [['title','Title',300],['description','Description',5000],['size','Dimensions',150],['medium','Medium',200],['image','Full image path',1000],['thumbnail','Thumbnail path',1000],['collection','Collection',150],['tags','Tags, separated by commas',3000]];
      for (const [name,label,max] of fields) {
        const wrapper = element('label','',label);
        const input = element(name === 'description' ? 'textarea' : 'input');
        input.name = name; input.maxLength = max;
        input.value = name === 'tags' ? (artwork.tags || []).join(', ') : artwork[name] || '';
        if (name === 'title') input.required = true;
        if (name === 'description') input.rows = 4;
        wrapper.append(input); form.append(wrapper);
      }
      const rotation = element('label','','Image rotation'); const select = element('select'); select.name = 'thumbnailRotation';
      for (const [value,label] of [['0','None'],['90','90°']]) { const option = element('option','',label); option.value = value; select.append(option); }
      select.value = artwork.thumbnailRotation || 0; rotation.append(select); form.append(rotation);
      for (const [name,label,checked] of [['listed','Show in gallery',artwork.listed !== false],['featured','Feature on homepage',Boolean(artwork.featured)]]) {
        const wrapper = element('label','site-editor-checkbox',label); const input = element('input'); input.type = 'checkbox'; input.name = name; input.checked = checked; wrapper.prepend(input); form.append(wrapper);
      }
      form.append(element('p','site-editor-note','Edit prices and sale status in Studio administration. Image paths use files already hosted on this site.'));
      const feedback = element('p','site-editor-form-status'); feedback.setAttribute('role','status'); form.append(feedback);
      const actions = element('div','site-editor-form-actions');
      const submit = element('button','','Save artwork'); submit.type = 'submit';
      const cancel = button('Discard and close', closeEditor); actions.append(submit,cancel); form.append(actions);
      const changes = () => ({ ...Object.fromEntries(fields.filter(([name]) => name !== 'tags').map(([name]) => [name,form.elements[name].value])),
        tags:form.elements.tags.value.split(',').map(s => s.trim()).filter(Boolean), thumbnailRotation:Number(select.value), listed:form.elements.listed.checked,featured:form.elements.featured.checked });
      let dirty = false, saving = false;
      form.addEventListener('input', () => {
        dirty = true;
        const draft = changes();
        for (const key of ['image','thumbnail']) if (draft[key] && !draft[key].startsWith('/paintings/')) delete draft[key];
        preview = {...artwork,...draft}; redraw();
      });
      dialog.addEventListener('cancel', event => { event.preventDefault(); if (!saving && (!dirty || confirm('Discard unsaved artwork changes?'))) closeEditor(); });
      form.addEventListener('submit',async event => {
        event.preventDefault(); if (saving) return;
        saving = true; submit.disabled = cancel.disabled = true; feedback.textContent = 'Saving artwork…';
        try {
          const result = await api('artworks','PATCH',{file,revision:artwork._revision,changes:changes()});
          catalog.artworks[catalog.artworks.findIndex(a => a.file === file)] = result.artwork;
          const members = catalog.artworks.filter(a => scope === 'gallery' || a.featured).map(a => a.file);
          savedOrder = reconcileOrder(savedOrder,members); order = reconcileOrder(order,members);
          undo = undo.map(previous => reconcileOrder(previous,members));
          closeEditor(); notify('Artwork saved. Details and purchase controls use the updated catalog.');
        } catch (error) { feedback.textContent = error.message; }
        finally { saving = false; submit.disabled = cancel.disabled = false; }
      });
      dialog.append(form); document.body.append(dialog); dialog.showModal();
    }
  };

  // Pointer dragging works with a mouse, pen, and touch. Only handles capture
  // gestures, so normal scrolling and artwork links keep their usual behavior.
  document.addEventListener('pointerdown',event => {
    const handle = event.target.closest('[data-drag-file]');
    if (!active || busy || drag || !handle || event.button !== 0) return;
    event.preventDefault(); handle.setPointerCapture(event.pointerId);
    const controller = new AbortController();
    const pointerId = event.pointerId;
    drag = {file:handle.dataset.dragFile,startX:event.clientX,startY:event.clientY,x:event.clientX,y:event.clientY,started:false};
    let ghost, target, frame;
    const clearTarget = () => { target?.classList.remove('site-editor-drop-target'); target = null; };
    function markTarget() {
      const card = document.elementFromPoint(drag.x,drag.y)?.closest('[data-edit-file]');
      clearTarget();
      if (card && card.dataset.editFile !== drag.file) { target = card; target.classList.add('site-editor-drop-target'); }
    }
    function scroll() {
      if (!drag?.started) return;
      if (drag.y < 100) window.scrollBy(0,-14);
      if (drag.y > window.innerHeight-90) window.scrollBy(0,14);
      markTarget();
      frame = requestAnimationFrame(scroll);
    }
    function update(event) {
      if (!drag || event.pointerId !== pointerId) return;
      drag.x = event.clientX; drag.y = event.clientY;
      if (!drag.started && Math.hypot(drag.x-drag.startX,drag.y-drag.startY) < 8) return;
      if (!drag.started) {
        drag.started = true;
        ghost = element('div','site-editor-drag-ghost',catalog.artworks.find(a => a.file === drag.file).title);
        document.body.append(ghost); document.body.classList.add('site-editor-dragging'); scroll();
      }
      event.preventDefault(); ghost.style.left = `${drag.x+14}px`; ghost.style.top = `${drag.y+14}px`;
      markTarget();
    }
    function end(event) {
      if (!drag || (event.pointerId !== undefined && event.pointerId !== pointerId)) return;
      const source = drag.file, destination = target?.dataset.editFile;
      const commit = event.type === 'pointerup' && drag.started && destination;
      clearTarget(); ghost?.remove(); cancelAnimationFrame(frame); controller.abort(); drag = null;
      document.body.classList.remove('site-editor-dragging');
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      if (commit) { move(source,destination,order.indexOf(source)<order.indexOf(destination)); }
    }
    document.addEventListener('pointermove',update,{signal:controller.signal,passive:false});
    document.addEventListener('pointerup',end,{signal:controller.signal});
    document.addEventListener('pointercancel',end,{signal:controller.signal});
    window.addEventListener('blur',end,{signal:controller.signal});
    document.addEventListener('keydown',event => { if (event.key === 'Escape') end(event); },{signal:controller.signal});
  });
  document.addEventListener('click',event => {
    if (active && event.target.closest('.buy-button,.artwork-share-button')) { event.preventDefault(); event.stopImmediatePropagation(); notify('Use Preview site to try purchase links.'); }
  },true);
  window.addEventListener('beforeunload',event => { if (active && (pending() || preview)) { event.preventDefault(); event.returnValue = ''; } });
  return editor;
}
