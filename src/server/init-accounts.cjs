const {Accounts}=require('./accounts.cjs');
const {resolve}=require('node:path');
async function main(){
 const username=process.env.GRAVITY_ADMIN_USERNAME;
 const password=process.env.GRAVITY_ADMIN_PASSWORD;
 delete process.env.GRAVITY_ADMIN_PASSWORD;
 if(!username||!password)throw new Error('Set GRAVITY_ADMIN_USERNAME and GRAVITY_ADMIN_PASSWORD in this terminal first.');
 const account=await new Accounts(resolve('.gravity-data','accounts.json')).create(username,password,'admin');
 console.log('Administrator initialized: '+account.username);
}
main().catch(()=>{console.error('Administrator initialization failed. Check credentials, password length, permissions, or an existing account file. No existing account file is overwritten.');process.exitCode=1;});
