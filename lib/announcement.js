export async function readAnnouncement(env) {
  const row = await env.ARTWORKS_DB.prepare(`SELECT enabled, message, link,
    background_color AS backgroundColor, revision FROM site_announcement WHERE id = 1`).first();
  if (!row) throw new Error('Announcement settings are unavailable.');
  return { ...row, enabled: Boolean(row.enabled) };
}

function validLink(link) {
  if (!link) return true;
  if (/[\\\u0000-\u001f\u007f]/.test(link)) return false;
  if (link.startsWith('/')) return !link.startsWith('//');
  if (!/^https:\/\//i.test(link)) return false;
  try {
    const url = new URL(link);
    return Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function saveAnnouncement(env, { enabled, message, link, backgroundColor, revision }) {
  if (typeof enabled !== 'boolean' || !Number.isInteger(revision) || revision < 1) {
    return { error: 'Reload the announcement settings before saving.', status: 400 };
  }
  if (typeof message !== 'string' || message.length > 240 || (enabled && !message.trim())) {
    return { error: 'Enter a message of up to 240 characters to show the banner.', status: 400 };
  }
  if (typeof link !== 'string' || link.length > 1000 || !validLink(link.trim())) {
    return { error: 'Use a website path starting with / or a full HTTPS link.', status: 400 };
  }
  if (typeof backgroundColor !== 'string' || !/^#[\da-f]{6}$/i.test(backgroundColor)) {
    return { error: 'Choose a valid background color.', status: 400 };
  }
  const announcement = { enabled, message: message.trim(), link: link.trim(), backgroundColor: backgroundColor.toLowerCase(), revision: revision + 1 };
  const saved = await env.ARTWORKS_DB.prepare(`UPDATE site_announcement SET enabled = ?, message = ?, link = ?,
    background_color = ?, revision = revision + 1 WHERE id = 1 AND revision = ?`)
    .bind(Number(enabled), announcement.message, announcement.link, announcement.backgroundColor, revision).run();
  if (!saved.meta.changes) return { error: 'The announcement changed in another tab. Reload before saving.', status: 409 };
  return { announcement };
}
