const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync,readFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {Accounts}=require('../src/server/accounts.cjs');
const {buildStatus}=require('../src/server/local-status.cjs');
test('account roles, sessions, persistence and revocation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'gravity-accounts-'));const file=join(dir,'accounts.json');
 let now=1000;
 const accounts=new Accounts(file,()=>now);
 const admin=await accounts.create('owner','long-admin-test-password','admin');
 const app=buildStatus(null,accounts);
 const host={host:'127.0.0.1:8081'};
 const call=(method,url,payload,token)=>app.inject({method,url,headers:{...host,...(token?{authorization:'Bearer '+token}:{})},...(payload?{payload}:{})});
 try{
  assert.equal(admin.hash,undefined);
  assert.ok(!readFileSync(file,'utf8').includes('long-admin-test-password'));
  assert.equal((await call('GET','/v1/accounts/members')).statusCode,401);
  assert.equal((await call('POST','/v1/accounts/login',{username:'owner',password:'wrong-password-123'})).statusCode,401);
  const login=(await call('POST','/v1/accounts/login',{username:'owner',password:'long-admin-test-password'})).json();
  assert.equal(login.user.role,'admin');
  const created=await call('POST','/v1/accounts/members',{username:'member',password:'member-test-password',role:'admin'},login.token);
  assert.equal(created.statusCode,201);assert.equal(created.json().role,'member');assert.equal(created.json().hash,undefined);
  const member=(await call('POST','/v1/accounts/login',{username:'member',password:'member-test-password'})).json();
  assert.equal((await call('GET','/v1/accounts/me',null,member.token)).statusCode,200);
  assert.equal((await call('GET','/v1/accounts/members',null,member.token)).statusCode,403);
  assert.equal((await call('POST','/v1/accounts/disable',{id:created.json().id},login.token)).statusCode,200);
  assert.equal((await call('GET','/v1/accounts/me',null,member.token)).statusCode,401);
  assert.equal(new Accounts(file).list().length,2);
  await assert.rejects(new Accounts(file).create('second','second-admin-password','admin'));
  now+=3600001;
  assert.equal((await call('GET','/v1/accounts/me',null,login.token)).statusCode,401);
 }finally{await app.close();rmSync(dir,{recursive:true,force:true});}
});
test('disabled account service does not allow login',async()=>{
 const app=buildStatus(null);
 try{assert.equal((await app.inject({method:'POST',url:'/v1/accounts/login',headers:{host:'localhost'},payload:{username:'owner',password:'long-admin-test-password'}})).statusCode,503);}
 finally{await app.close();}
});
