function textColor(background) {
  const [red, green, blue] = background.slice(1).match(/../g).map(channel => {
    const s = parseInt(channel, 16) / 255;
    return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
  });
  const luminance = .2126 * red + .7152 * green + .0722 * blue;
  return luminance > Math.sqrt(1.05 * .05) - .05 ? '#000' : '#fff';
}

export function renderAnnouncement(container, announcement) {
  const { message, link, backgroundColor } = announcement || {};
  if (!message || !/^#[\da-f]{6}$/i.test(backgroundColor)) {
    container.hidden = true;
    container.replaceChildren();
    return;
  }
  const item = document.createElement(link ? 'a' : 'span');
  if (link) item.href = link;
  item.textContent = message;
  container.style.backgroundColor = backgroundColor;
  container.style.color = textColor(backgroundColor);
  container.replaceChildren(item);
  container.hidden = false;
}

const banner = document.querySelector('[data-site-announcement]');
if (banner) {
  try {
    const response = await fetch('/api/announcement', { cache: 'no-store' });
    if (response.ok) renderAnnouncement(banner, (await response.json()).announcement);
  } catch {
    // Leave the space collapsed if the announcement is unavailable.
  }
}
