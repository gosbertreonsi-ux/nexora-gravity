const test=require('node:test');
const assert=require('node:assert/strict');
const {validateDatabaseUrl,buildStatus,inspectDatabase}=require('../src/server/local-status.cjs');
test('database configuration requires explicit loopback credentials',()=>{
 assert.equal(validateDatabaseUrl(''),null);
 assert.equal(validateDatabaseUrl('postgresql://test:dummy@127.0.0.1:5432/example'),'postgresql://test:dummy@127.0.0.1:5432/example');
 for(const url of ['postgresql://test:dummy@example.com/db','postgresql://test:dummy@localhost/db?host=remote','postgresql://localhost/db','http://localhost/db'])assert.throws(()=>validateDatabaseUrl(url));
});
test('health is independent of database and readiness is honest',async()=>{
 const app=buildStatus(null);
 try{
  assert.equal((await app.inject('/health')).statusCode,200);
  const ready=await app.inject('/ready');
  assert.equal(ready.statusCode,503);assert.equal(ready.json().database.status,'not_configured');
 }finally{await app.close();}
});
test('only fixed table-existence query, no writes',async()=>{
 const calls=[];
 const pool={query:async(sql)=>{calls.push(sql);return {rows:[{enterprise:true,validation:true}]};},end:async()=>{}};
 const app=buildStatus(pool);
 try{const result=await app.inject('/ready');assert.equal(result.statusCode,200);assert.equal(result.json().database.schema,'tables_present');assert.equal(calls.length,1);assert.match(calls[0],/^SELECT to_regclass/);}
 finally{await app.close();}
 assert.equal((await inspectDatabase({query:async()=>({rows:[{enterprise:false,validation:true}]})})).schema,'tables_missing');
 assert.deepEqual(await inspectDatabase({query:async()=>{throw new Error('sensitive details');}}),{status:'unavailable',schema:'unknown'});
});
