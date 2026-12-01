'use strict';
// Read-only production smoke check. Never uploads test payments or reads private guest records.
const assert=require('node:assert/strict');
const base='https://royal-khmer-wedding.vercel.app';
async function run(){
 const response=await fetch(base+'/api/wedding',{cache:'no-store',signal:AbortSignal.timeout(15000)});
 assert.equal(response.status,200);const data=await response.json();
 assert.ok(data.settings);assert.ok(Array.isArray(data.settings.payments));
 for(const p of data.settings.payments){
  assert.match(p.revision,/^[a-f0-9]{24}$/);
  const image=await fetch(base+'/api/wedding?paymentQR='+encodeURIComponent(p.revision),{cache:'no-store',signal:AbortSignal.timeout(15000)});
  assert.equal(image.status,200);assert.match(image.headers.get('content-type')||'',/^image\/(?:png|jpeg)/);
  assert.ok((await image.arrayBuffer()).byteLength>0);
 }
 for(const action of ['adminList','adminStaffList','receptionList']){
  const r=await fetch(base+'/api/wedding',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action}),signal:AbortSignal.timeout(15000)});
  assert.equal(r.status,401,action+' must reject anonymous access');
 }
 const page=await fetch(base+'/reception.html',{signal:AbortSignal.timeout(15000)});assert.equal(page.status,200);assert.ok((await page.text()).includes('id="arrivalDialog"'));
 console.log('Production public settings and unauthenticated access checks passed. Published payment QR count: '+data.settings.payments.length);
 if(!data.settings.payments.length)console.log('No QR is published; actual QR delivery is not verified.');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
