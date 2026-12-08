import { reconcileOrder, orderedFeaturedArtworks } from '../static/artwork-order.js';

// D1 holds JSON documents, preserving the existing public catalog format.
export async function databaseCatalog(env, { admin = false } = {}) {
  if (!env.ARTWORKS_DB) throw new Error('Artwork database is not configured');
  const meta = await env.ARTWORKS_DB.prepare('SELECT * FROM catalog_meta WHERE id = 1').first();
  if (!meta) throw new Error('Artwork database has not been seeded');
  const { results } = await env.ARTWORKS_DB.prepare('SELECT file, document, revision FROM artworks ORDER BY position, file').all();
  const documents = results.map(row => {
    const artwork = JSON.parse(row.document);
    return admin ? { ...artwork, _revision: row.revision } : artwork;
  });
  const gallery = reconcileOrder(meta.gallery_order ? JSON.parse(meta.gallery_order) : [], documents.map(a => a.file));
  const featured = reconcileOrder(meta.featured_order ? JSON.parse(meta.featured_order) : [], orderedFeaturedArtworks({ artworks: documents }).map(a => a.file));
  const byFile = new Map(documents.map(a => [a.file,a]));
  const artworks = gallery.map(file => byFile.get(file));
  // Compute presentation positions without changing artwork or payment records.
  if (meta.featured_order || meta.gallery_order) featured.forEach((file,index) => { byFile.get(file).featuredPosition = index + 1; });
  return { currency: meta.currency, artworks: artworks.filter(a => admin || a.listed !== false), ...(admin ? { _layout: {
    gallery: { revision: meta.gallery_revision, order: gallery },
    featured: { revision: meta.featured_revision, order: featured }
  } } : {}) };
}

export async function saveArtworkOrder(env, { scope, revision, files }) {
  if (!['gallery','featured'].includes(scope) || !Number.isInteger(revision) || !Array.isArray(files)
    || files.length > 2000 || files.some(file => typeof file !== 'string') || new Set(files).size !== files.length) {
    return { status: 400, error: 'Provide a valid gallery or featured order with unique artwork IDs.' };
  }
  const catalog = await databaseCatalog(env, { admin: true });
  const layout = catalog._layout[scope];
  if (layout.revision !== revision) return { status: 409, error: 'The order changed in another tab. Reload before saving.' };
  if (files.length !== layout.order.length || files.some(file => !layout.order.includes(file))) {
    return { status: 409, error: 'The artwork selection changed. Reload before saving the order.' };
  }
  // One conditional statement is atomic, including the current membership check.
  const membership = scope === 'featured' ? "WHERE json_extract(document, '$.featured') = 1" : '';
  const result = await env.ARTWORKS_DB.prepare(`UPDATE catalog_meta SET ${scope}_order = ?, ${scope}_revision = ${scope}_revision + 1
    WHERE id = 1 AND ${scope}_revision = ?
    AND (SELECT count(*) FROM artworks ${membership}) = ?
    AND NOT EXISTS(SELECT 1 FROM artworks ${membership || 'WHERE 1=1'} AND file NOT IN (SELECT value FROM json_each(?)))`)
    .bind(JSON.stringify(files), revision, files.length, JSON.stringify(files)).run();
  if (!result.meta.changes) return { status: 409, error: 'The catalog changed while saving. Reload and try again.' };
  return { catalog: await databaseCatalog(env, { admin: true }) };
}

const strings = { title: 300, description: 5000, size: 150, medium: 200, image: 1000, thumbnail: 1000, collection: 150 };
const fields = new Set([...Object.keys(strings), 'featured', 'listed', 'thumbnailRotation', 'tags']);

export function applyArtworkChanges(current, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('Choose fields to update.');
  const next = { ...current };
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'featuredPosition') throw new Error('Arrange artworks directly on the site to change their order.');
    if (!fields.has(key)) throw new Error(`The field ${key} must be managed through the catalog payment workflow.`);
    if (key in strings) {
      if (typeof value !== 'string' || value.length > strings[key] || (key === 'title' && !value.trim())) throw new Error(`Invalid ${key}.`);
      let decoded = value;
      if (['image', 'thumbnail'].includes(key)) {
        try { decoded = decodeURIComponent(value); } catch { throw new Error('Invalid image path.'); }
      }
      if (['image', 'thumbnail'].includes(key) && value && (!value.startsWith('/paintings/') || decoded.includes('..') || /[\\?#\x00-\x1f]/.test(decoded))) {
        // Spaces are valid in existing image filenames; URLs should encode them.
        throw new Error('Use an encoded /paintings/ image path.');
      }
    } else if (['featured', 'listed'].includes(key)) {
      if (typeof value !== 'boolean') throw new Error(`Invalid ${key}.`);
    } else if (key === 'thumbnailRotation') {
      if (![0, 90].includes(value)) throw new Error('Invalid rotation.');
    } else if (key === 'tags') {
      if (!Array.isArray(value) || value.length > 30 || value.some(tag => typeof tag !== 'string' || tag.length > 100)) throw new Error('Invalid tags.');
    }
    next[key] = value;
  }
  return next;
}
