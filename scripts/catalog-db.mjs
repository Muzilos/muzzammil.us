import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { reconcileOrder, orderedFeaturedArtworks } from '../static/artwork-order.js';

export function execute(database, sql, remote = false) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'artwork-sql-'));
  const filename = path.join(directory, 'query.sql');
  try {
    fs.writeFileSync(filename, sql, { mode: 0o600 });
    const environment = database === 'muzzammil-artworks-staging' ? ['--env','preview'] : [];
    const input = sql.length > 60000 ? ['--file',filename] : ['--command',sql];
    const output = execFileSync('node', ['node_modules/wrangler/bin/wrangler.js','d1','execute',database,...environment,remote ? '--remote' : '--local',...input,'--json'], {
      encoding:'utf8', maxBuffer:16 * 1024 * 1024,
      env: {...process.env, WRANGLER_LOG_PATH: process.env.WRANGLER_LOG_PATH || '/tmp/muzzammil-wrangler.log', WRANGLER_SEND_METRICS:'false'}
    });
    const start = output.search(/^\s*\[/m);
    if (start < 0) throw new Error('Wrangler did not return database results.');
    return JSON.parse(output.slice(start));
  } finally { fs.rmSync(directory, { recursive:true, force:true }); }
}
export const quote = value => `'${String(value).replaceAll("'", "''")}'`;
export function readCatalog(database, remote) {
  const result = execute(database, 'SELECT * FROM catalog_meta WHERE id = 1; SELECT document FROM artworks ORDER BY position, file;', remote);
  if (!result[0].results[0]) throw new Error('Database is not seeded.');
  const meta = result[0].results[0];
  const artworks = result[1].results.map(row => JSON.parse(row.document));
  const byFile = new Map(artworks.map(a => [a.file,a]));
  const gallery = reconcileOrder(meta.gallery_order ? JSON.parse(meta.gallery_order) : [], [...byFile.keys()]);
  const featured = reconcileOrder(meta.featured_order ? JSON.parse(meta.featured_order) : [], orderedFeaturedArtworks({artworks}).map(a => a.file));
  if (meta.gallery_order || meta.featured_order) featured.forEach((file,index) => { byFile.get(file).featuredPosition = index+1; });
  return { currency:meta.currency, artworks:gallery.map(file => byFile.get(file)) };
}
// Stripe sync updates only payment fields, preserving edits made in the admin.
export function savePaymentFields(database, artwork, remote) {
  const keys = ['printOptions','printPaymentLink','purchasePaymentLink','purchasePaymentLinkId','stripeProductId'];
  const args = keys.flatMap(key => [quote(`$.${key}`), `json(${quote(JSON.stringify(artwork[key] ?? null))})`]);
  const expected = quote(JSON.stringify({ price: artwork.price, status: artwork.status }));
  const [result] = execute(database, `UPDATE artworks SET document = json_set(document, ${args.join(',')}), revision = revision + 1, updated_at = unixepoch()
    WHERE file = ${quote(artwork.file)}
      AND json_extract(document, '$.price') IS json_extract(${expected}, '$.price')
      AND json_extract(document, '$.status') IS json_extract(${expected}, '$.status')
      AND NOT EXISTS (SELECT 1 FROM artwork_sale_updates WHERE artwork_sale_updates.file = artworks.file);`, remote);
  if (!result.meta.changes) throw new Error(`Sale details changed or an admin sale update is pending for ${artwork.file}.`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { values, positionals } = parseArgs({ allowPositionals:true, options:{ database:{type:'string'}, remote:{type:'boolean',default:false}, output:{type:'string'} } });
  if (!values.database) throw new Error('Specify --database (production and staging are separate).');
  if (positionals[0] === 'seed') {
    const catalog = JSON.parse(fs.readFileSync('static/artworks.json','utf8'));
    const sql = [`INSERT OR IGNORE INTO catalog_meta(id,currency) VALUES(1,${quote(catalog.currency)});`, ...catalog.artworks.map((a,i) => `INSERT OR IGNORE INTO artworks(file,document,position) VALUES(${quote(a.file)},${quote(JSON.stringify(a))},${i});`)];
    execute(values.database, sql.join('\n'), values.remote);
    console.log(`Seeded ${catalog.artworks.length} artwork documents; existing records were preserved.`);
  } else if (positionals[0] === 'export') {
    if (!values.output) throw new Error('Specify --output for the catalog backup.');
    fs.writeFileSync(values.output, JSON.stringify(readCatalog(values.database,values.remote),null,2)+'\n');
    console.log(`Exported catalog to ${values.output}.`);
  } else throw new Error('Use seed or export.');
}
