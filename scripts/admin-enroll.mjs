import fs from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { execute, quote } from './catalog-db.mjs';

// No private material is printed: deliver a short-lived enrollment link to a
// private local file, which the owner can open on their own machine.
const { values } = parseArgs({ options: { database:{type:'string'},remote:{type:'boolean',default:false},output:{type:'string'},reset:{type:'boolean',default:false} } });
if (!values.database || !values.output) throw new Error('Specify --database and a private --output file for the enrollment link.');
if (fs.existsSync(values.output)) throw new Error('Output already exists; choose a new private file.');
const key = process.env.ADMIN_ENCRYPTION_KEY;
if (!/^[a-f0-9]{64}$/.test(key || '')) throw new Error('Set ADMIN_ENCRYPTION_KEY to the same 32-byte hex secret configured on Pages.');
const identity = execute(values.database,'SELECT enabled FROM admin_identity WHERE id = 1;',values.remote)[0].results[0];
if (identity?.enabled && !values.reset) throw new Error('Admin is already enrolled. Use --reset only to replace a lost authenticator.');
const token = randomBytes(32).toString('hex');
const hash = createHash('sha256').update(token).digest('hex');
const expiry = Math.floor(Date.now()/1000)+3600;
execute(values.database, `DELETE FROM admin_sessions; DELETE FROM admin_devices; DELETE FROM admin_pairing_links; INSERT INTO admin_identity(id,setup_hash,setup_expires) VALUES(1,${quote(hash)},${expiry}) ON CONFLICT(id) DO UPDATE SET setup_hash=excluded.setup_hash, setup_expires=excluded.setup_expires, secret=NULL, enabled=0, last_step=-1;`, values.remote);
const origin = values.remote ? (values.database.includes('staging') ? 'https://staging.muzzammil.us' : 'https://muzzammil.us') : 'http://localhost:8788';
fs.writeFileSync(values.output,`${origin}/admin/#setup=${token}\n`,{mode:0o600,flag:'wx'});
console.log(`Enrollment link saved to ${values.output}. It expires in one hour. Open it privately, complete setup, then delete the file.`);
