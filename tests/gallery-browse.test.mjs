import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browseArtworks, galleryCategories } from '../static/gallery-browse.js';

const artworks = [
  { file: 'bridge', title: 'Study 10', price: 22500, collection: 'nyc-studies', tags: ['NYC Studies', 'Waterfront'] },
  { file: 'harbor', title: 'Study 2', price: 22500, collection: 'NYC Studies' },
  { file: 'across', title: 'Across the River', price: 0, collection: 'Archive', tags: [' waterfront '] },
  { file: 'woods', title: 'Woods', price: 10000, status: 'sold', tags: ['Sold'] },
  { file: 'head', title: 'Head', price: 95000, collection: 'selected-originals' },
  { file: 'untitled', title: 'Untitled', price: 'Inquire' }
];
const canBuy = artwork => Number.isInteger(artwork.price) && artwork.price > 0 && artwork.status !== 'sold';
const files = selection => selection.map(artwork => artwork.file);

test('gallery categories merge matching collection names and tags and keep uncategorized works browsable', () => {
  const categories = galleryCategories(artworks);
  const studies = categories.find(category => category.label === 'NYC Studies');
  assert.equal(studies.collection, true);
  assert.deepEqual([...studies.files], ['bridge', 'harbor']);
  const waterfront = categories.find(category => category.label === 'Waterfront');
  assert.deepEqual(files(browseArtworks(artworks, waterfront, 'title', canBuy)), ['across', 'bridge']);
  assert.deepEqual([...categories.find(category => category.value === 'uncategorized').files], ['woods', 'untitled']);
  assert.equal(categories.some(category => category.label === 'Sold'), false);
});

test('gallery sorting keeps unpriced and sold pieces after listings with prices and preserves curated order for ties', () => {
  assert.deepEqual(files(browseArtworks(artworks, null, 'price-asc', canBuy)), ['bridge', 'harbor', 'head', 'across', 'woods', 'untitled']);
  assert.deepEqual(files(browseArtworks(artworks, null, 'price-desc', canBuy)), ['head', 'bridge', 'harbor', 'across', 'woods', 'untitled']);
  assert.deepEqual(files(browseArtworks(artworks, null, 'collection', canBuy)), ['across', 'bridge', 'harbor', 'head', 'woods', 'untitled']);
  assert.deepEqual(files(browseArtworks(artworks, null, 'title', canBuy)), ['across', 'head', 'harbor', 'bridge', 'untitled', 'woods']);
  assert.deepEqual(files(browseArtworks(artworks, null, 'gallery', canBuy)), ['bridge', 'harbor', 'across', 'woods', 'head', 'untitled']);
});
