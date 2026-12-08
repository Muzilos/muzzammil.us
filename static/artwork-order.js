// Keep saved orders when membership changes; new artworks go at the end.
export function reconcileOrder(order, files) {
  const allowed = new Set(files);
  return [...new Set([...order.filter(file => allowed.has(file)), ...files])];
}

export function orderedFeaturedArtworks(catalog) {
  const featured = catalog.artworks.filter(artwork => artwork.featured);
  featured.filter(artwork => Number.isInteger(artwork.featuredPosition))
    .sort((left, right) => left.featuredPosition - right.featuredPosition)
    .forEach(artwork => {
      featured.splice(featured.indexOf(artwork), 1);
      featured.splice(Math.max(0, artwork.featuredPosition - 1), 0, artwork);
    });
  return featured;
}

export function moveArtwork(order, file, target, after = false) {
  if (file === target || !order.includes(file) || !order.includes(target)) return [...order];
  const next = order.filter(value => value !== file);
  next.splice(next.indexOf(target) + Number(after), 0, file);
  return next;
}
