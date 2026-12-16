const {randomBytes,randomUUID,scrypt,timingSafeEqual,createHash}=require('node:crypto');
const {promisify}=require('node:util');
const {readFileSync,writeFileSync,mkdirSync,renameSync,rmSync}=require('node:fs');
const {dirname}=require('node:path');
const derive=promisify(scrypt);
const USER=/^[a-z][a-z0-9_.-]{2,31}$/;
const validPassword=p=>typeof p==='string'&&p.length>=12&&Buffer.byteLength(p,'utf8')<=256;
const normalize=u=>typeof u==='string'?u.trim().toLowerCase():'';
const digest=t=>createHash('sha256').update(t).digest('hex');
const publicUser=u=>({id:u.id,username:u.username,role:u.role,enabled:u.enabled,createdAt:u.createdAt});
const dummySalt=Buffer.alloc(16);
async function passwordHash(password,salt){return Buffer.from(await derive(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024}));}
class AccountError extends Error{constructor(status,message){super(message);this.status=status;}}
class Accounts{
 constructor(file,clock=Date.now){this.file=file;this.clock=clock;this.sessions=new Map();this.attempts=[];this.busy=false;}
 read(){
  let raw;try{raw=readFileSync(this.file);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  if(raw.length>262144)throw new Error('Invalid account storage');
  const items=JSON.parse(raw.toString('utf8'));
  if(!Array.isArray(items)||items.length>50)throw new Error('Invalid account storage');
  const ids=new Set(),names=new Set();
  for(const u of items){
   if(!u||typeof u.id!=='string'||ids.has(u.id)||!USER.test(u.username)||names.has(u.username)||!['admin','member'].includes(u.role)||typeof u.enabled!=='boolean'||typeof u.createdAt!=='string'||!/^[0-9a-f]{32}$/.test(u.salt)||!/^[0-9a-f]{128}$/.test(u.hash))throw new Error('Invalid account record');
   ids.add(u.id);names.add(u.username);
  }
  if(items.length&&items.filter(u=>u.role==='admin'&&u.enabled).length!==1)throw new Error('Invalid administrator configuration');
  return items;
 }
 save(items,exclusive=false){
  mkdirSync(dirname(this.file),{recursive:true,mode:0o700});
  if(exclusive){writeFileSync(this.file,JSON.stringify(items),{flag:'wx',mode:0o600});return;}
  const temp=this.file+'.'+randomUUID()+'.tmp';
  try{writeFileSync(temp,JSON.stringify(items),{flag:'wx',mode:0o600});renameSync(temp,this.file);}
  finally{rmSync(temp,{force:true});}
 }
 async create(username,password,role){
  username=normalize(username);
  if(!USER.test(username)||!validPassword(password)||!['admin','member'].includes(role))throw new AccountError(400,'Username must be 3–32 letters, digits or ._-; password at least 12 characters and at most 256 UTF-8 bytes.');
  if(this.busy)throw new AccountError(429,'Account operation busy');
  this.busy=true;
  try{
   const items=this.read();
   if(role==='admin'&&items.length)throw new AccountError(409,'Administrator already initialized');
   if(role==='member'&&!items.length)throw new AccountError(409,'Initialize administrator first');
   if(items.length>=50||items.some(u=>u.username===username))throw new AccountError(409,'Account unavailable or limit reached');
   const salt=randomBytes(16);
   const hash=await passwordHash(password,salt);
   const record={id:randomUUID(),username,role,enabled:true,createdAt:new Date(this.clock()).toISOString(),salt:salt.toString('hex'),hash:hash.toString('hex')};
   this.save([...items,record],role==='admin');
   return publicUser(record);
  }finally{this.busy=false;}
 }
 prune(){const now=this.clock();for(const [key,value] of this.sessions)if(value.expires<=now)this.sessions.delete(key);}
 async login(username,password){
  username=normalize(username);
  if(!USER.test(username)||!validPassword(password))throw new AccountError(401,'Invalid credentials');
  this.attempts=this.attempts.filter(t=>this.clock()-t<60000);
  if(this.busy||this.attempts.length>=10)throw new AccountError(429,'Try again later');
  this.attempts.push(this.clock());this.busy=true;
  try{
   const user=this.read().find(u=>u.username===username&&u.enabled);
   const hash=await passwordHash(password,user?Buffer.from(user.salt,'hex'):dummySalt);
   const expected=user?Buffer.from(user.hash,'hex'):Buffer.alloc(64);
   if(!timingSafeEqual(hash,expected)||!user)throw new AccountError(401,'Invalid credentials');
   this.prune();
   if(this.sessions.size>=100)throw new AccountError(429,'Session limit reached');
   const token=randomBytes(32).toString('hex'),expires=this.clock()+60*60*1000;
   this.sessions.set(digest(token),{id:user.id,expires});
   return {token,expiresAt:new Date(expires).toISOString(),user:publicUser(user)};
  }finally{this.busy=false;}
 }
 authenticate(header){
  const match=/^Bearer ([a-f0-9]{64})$/.exec(header||'');
  if(!match)throw new AccountError(401,'Authentication required');
  this.prune();
  const session=this.sessions.get(digest(match[1]));
  const user=session&&this.read().find(u=>u.id===session.id&&u.enabled);
  if(!user)throw new AccountError(401,'Session expired or invalid');
  return publicUser(user);
 }
 logout(header){this.authenticate(header);this.sessions.delete(digest(header.slice(7)));}
 list(){return this.read().map(publicUser);}
 disable(id){
  if(this.busy)throw new AccountError(429,'Account operation busy');
  const items=this.read(),user=items.find(u=>u.id===id&&u.role==='member');
  if(!user)throw new AccountError(404,'Member not found');
  user.enabled=false;this.save(items);
  for(const [key,session] of this.sessions)if(session.id===id)this.sessions.delete(key);
  return publicUser(user);
 }
}
function registerAccounts(app,accounts){
 function handler(fn,admin=false,authenticated=true){
  return async(request,reply)=>{
   reply.header('Cache-Control','no-store');
   const host=request.headers.host||'';
   if(!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host)||request.headers.origin&&request.headers.origin!=='http://'+host)return reply.code(403).send({error:'Loopback requests only'});
   if(!accounts)return reply.code(503).send({error:'Accounts disabled'});
   try{
    const user=authenticated?accounts.authenticate(request.headers.authorization):null;
    if(admin&&user.role!=='admin')throw new AccountError(403,'Administrator role required');
    return await fn(request,user,reply);
   }catch(e){return reply.code(e instanceof AccountError?e.status:503).send({error:e instanceof AccountError?e.message:'Account service unavailable'});}
  };
 }
 app.post('/v1/accounts/login',{bodyLimit:2048},handler(r=>accounts.login(r.body?.username,r.body?.password),false,false));
 app.get('/v1/accounts/me',handler((_,user)=>({user})));
 app.post('/v1/accounts/logout',{bodyLimit:1024},handler(r=>{accounts.logout(r.headers.authorization);return {loggedOut:true};}));
 app.get('/v1/accounts/members',handler(()=>({users:accounts.list()}),true));
 app.post('/v1/accounts/members',{bodyLimit:2048},handler(async(r,_,reply)=>reply.code(201).send(await accounts.create(r.body?.username,r.body?.password,'member')),true));
 app.post('/v1/accounts/disable',{bodyLimit:1024},handler(r=>accounts.disable(r.body?.id),true));
}
module.exports={Accounts,registerAccounts};
