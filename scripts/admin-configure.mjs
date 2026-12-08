import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { execute } from './catalog-db.mjs';

const {values}=parseArgs({options:{environment:{type:'string'},reset:{type:'boolean',default:false}}});
if (!['production','staging'].includes(values.environment)) throw new Error('Use --environment production or staging.');
const database=`muzzammil-artworks-${values.environment}`;
const identity=execute(database,'SELECT enabled FROM admin_identity WHERE id = 1;',true)[0].results[0];
if (identity?.enabled && !values.reset) throw new Error('Authenticator is already enrolled. To replace a lost authenticator, explicitly add --reset.');
fs.mkdirSync('.admin',{recursive:true,mode:0o700});
const filename=path.resolve(`.admin/${values.environment}-key.json`);
const secrets=fs.existsSync(filename)?JSON.parse(fs.readFileSync(filename,'utf8')):{ADMIN_ENCRYPTION_KEY:randomBytes(32).toString('hex')};
if (!fs.existsSync(filename)) fs.writeFileSync(filename,JSON.stringify(secrets),{mode:0o600,flag:'wx'});
execFileSync('node',['node_modules/wrangler/bin/wrangler.js','pages','secret','bulk','--project-name','muzzammil-us','--env',values.environment === 'staging'?'preview':'production'],{
  input:JSON.stringify(secrets),stdio:['pipe','inherit','inherit'],env:{...process.env,WRANGLER_LOG_PATH:'/tmp/muzzammil-wrangler.log',WRANGLER_SEND_METRICS:'false'}
});
const link=path.resolve(`.admin/enroll-${values.environment}-${Date.now()}.txt`);
execFileSync('node',['scripts/admin-enroll.mjs','--database',database,'--remote','--output',link,...(values.reset?['--reset']:[])],{
  stdio:'inherit',env:{...process.env,...secrets}
});
console.log('Deploy this environment so the new secret is available. Keep .admin private and out of version control.');
