import { renderAnnouncement } from '/static/announcement.js?v=1';

export function initializeAnnouncement({ api }) {
  const form = document.getElementById('announcement-form');
  const fields = document.getElementById('announcement-fields');
  const { enabled, message, link, backgroundColor } = form.elements;
  const save = document.getElementById('announcement-save');
  const reload = document.getElementById('announcement-reload');
  const status = document.getElementById('announcement-status');
  const preview = document.getElementById('announcement-preview');
  const sample = document.getElementById('announcement-sample');
  let revision, busy = false, dirty = false, generation = 0;

  function refreshPreview() {
    message.required = enabled.checked;
    renderAnnouncement(sample, { message: message.value.trim(), backgroundColor: backgroundColor.value });
    preview.hidden = sample.hidden;
  }

  function fill(announcement) {
    revision = announcement.revision;
    enabled.checked = announcement.enabled;
    message.value = announcement.message;
    link.value = announcement.link;
    backgroundColor.value = announcement.backgroundColor;
    dirty = false;
    refreshPreview();
  }

  function setBusy(value) {
    busy = value;
    fields.disabled = save.disabled = busy || revision === undefined;
    reload.disabled = busy;
  }

  async function update(method, data) {
    if (busy) return;
    const requestGeneration = generation;
    setBusy(true);
    status.classList.remove('error');
    status.textContent = method === 'GET' ? 'Loading settings…' : 'Saving…';
    try {
      const { announcement } = await api('announcement', method, data);
      if (requestGeneration !== generation) return;
      fill(announcement);
      status.textContent = method === 'PATCH' ? announcement.enabled ? 'Announcement published.' : 'Announcement hidden.' : '';
    } catch (error) {
      if (requestGeneration !== generation) return;
      status.textContent = error.message;
      status.classList.add('error');
    } finally {
      if (requestGeneration === generation) setBusy(false);
    }
  }

  form.addEventListener('input', () => { dirty = true; refreshPreview(); });
  reload.addEventListener('click', () => {
    if (!dirty || confirm('Discard your unsaved announcement changes?')) update('GET');
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    update('PATCH', { revision, enabled: enabled.checked, message: message.value, link: link.value, backgroundColor: backgroundColor.value });
  });

  return {
    load: () => { if (!dirty) return update('GET'); },
    hasDraft: () => dirty,
    clear() {
      generation++;
      form.reset();
      dirty = false;
      revision = undefined;
      status.textContent = '';
      setBusy(false);
      refreshPreview();
    }
  };
}
