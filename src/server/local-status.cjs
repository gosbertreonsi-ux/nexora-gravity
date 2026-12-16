const Fastify = require('fastify');
const { Pool } = require('pg');
const { Accounts, registerAccounts } = require('./accounts.cjs');
const { resolve } = require('node:path');

function validateDatabaseUrl(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { throw new Error('Invalid GRAVITY_STATUS_DATABASE_URL'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !url.pathname || url.pathname === '/' || url.hash || url.search ||
      !url.username || !url.password) {
    throw new Error('Status database must be an explicit local PostgreSQL URL without query options');
  }
  return value;
}

const query = "SELECT to_regclass('public.\"EnterpriseClient\"') IS NOT NULL AS enterprise, to_regclass('public.\"ValidationLog\"') IS NOT NULL AS validation";
async function inspectDatabase(pool) {
  if (!pool) return { status: 'not_configured', schema: 'unknown' };
  try {
    const result = await pool.query(query);
    const row = result.rows[0];
    return { status: 'connected', schema: row?.enterprise === true && row?.validation === true ? 'tables_present' : 'tables_missing' };
  } catch {
    return { status: 'unavailable', schema: 'unknown' };
  }
}

function buildStatus(pool, accounts = null) {
  const app = Fastify({logger:false, disableRequestLogging:true});
  app.get('/health', async (_, reply) => {
    reply.header('Cache-Control','no-store');
    return {status:'ok',service:'nexora-gravity-status',phase:15,mode:'read-only',accounts:!!accounts,implementationPhase:16};
  });
  registerAccounts(app,accounts);
  let pending;
  app.get('/ready', async (_, reply) => {
    reply.header('Cache-Control','no-store');
    if (!pending) pending = inspectDatabase(pool).finally(() => {pending=undefined;});
    const database = await pending;
    const ready = database.status === 'connected' && database.schema === 'tables_present';
    return reply.code(ready?200:503).send({status:ready?'ready':'not_ready',service:'nexora-gravity-status',database});
  });
  if(pool) app.addHook('onClose',async()=>{await pool.end();});
  return app;
}

async function start() {
  require('dotenv').config();
  const url = validateDatabaseUrl(process.env.GRAVITY_STATUS_DATABASE_URL);
  const port = Number(process.env.GRAVITY_STATUS_PORT || '8081');
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid GRAVITY_STATUS_PORT');
  const pool = url ? new Pool({connectionString:url,max:2,connectionTimeoutMillis:2500,statement_timeout:2500,query_timeout:3000,idleTimeoutMillis:10000,options:'-c default_transaction_read_only=on',application_name:'nexora-gravity-status'}) : null;
  if(pool) pool.on('error',()=>{});
  const accounts = process.env.GRAVITY_ACCOUNTS_ENABLED === '1' ? new Accounts(resolve('.gravity-data','accounts.json')) : null;
  const app = buildStatus(pool,accounts);
  await app.listen({host:'127.0.0.1',port});
  console.log('Gravity read-only status listening on 127.0.0.1:'+port);
  let closing=false;
  const stop=()=>{if(!closing){closing=true;void app.close();}};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
if(require.main===module)start().catch(()=>{console.error('Gravity status startup failed: check local configuration and port');process.exitCode=1;});
module.exports={validateDatabaseUrl,inspectDatabase,buildStatus};
