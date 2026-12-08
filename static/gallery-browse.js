const compare = new Intl.Collator('en-US', { numeric: true, sensitivity: 'base' }).compare;
const statusTags = new Set(['sold', 'reserved', 'unavailable', 'available']);

function categoryName(value) {
  return typeof value === 'string' ? value.replace(/[-_]+/g, ' ').trim().replace(/\s+/g, ' ') : '';
}

export function galleryCategories(artworks) {
  const groups = new Map();
  function add(label, artwork, collection) {
    const name = label.toLowerCase();
    const value = `category:${name}`;
    if (!groups.has(value)) {
      const title = name === 'nyc studies' ? 'NYC Studies' : label.replace(/(^| )\p{L}/gu, word => word.toUpperCase());
      groups.set(value, { value, label: title, collection, files: new Set() });
    }
    const group = groups.get(value);
    group.collection ||= collection;
    group.files.add(artwork.file);
  }
  const other = { value: 'uncategorized', label: 'Uncategorized', collection: false, files: new Set() };
  for (const artwork of artworks) {
    const collection = categoryName(artwork.collection);
    if (collection) add(collection, artwork, true);
    const tags = Array.isArray(artwork.tags) ? artwork.tags.map(categoryName).filter(tag => tag && !statusTags.has(tag.toLowerCase())) : [];
    for (const tag of tags) add(tag, artwork, false);
    if (!collection && !tags.length) other.files.add(artwork.file);
  }
  const sorted = [...groups.values()].sort((a, b) => compare(a.label, b.label));
  if (other.files.size) sorted.push(other);
  return sorted;
}

export function browseArtworks(artworks, category, sort, canBuy) {
  const visible = category ? artworks.filter(artwork => category.files.has(artwork.file)) : [...artworks];
  if (sort === 'title') visible.sort((a, b) => compare(a.title, b.title));
  if (sort === 'collection') {
    visible.sort((a, b) => {
      const first = categoryName(a.collection);
      const second = categoryName(b.collection);
      return Number(!first) - Number(!second) || compare(first, second);
    });
  }
  if (sort === 'price-asc' || sort === 'price-desc') {
    const direction = sort === 'price-asc' ? 1 : -1;
    const price = artwork => canBuy(artwork) ? direction * artwork.price : Infinity;
    visible.sort((a, b) => {
      const first = price(a), second = price(b);
      return first === second ? 0 : first - second;
    });
  }
  return visible;
}
