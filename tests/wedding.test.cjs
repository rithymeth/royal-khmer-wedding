'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHandler}=require('../api/wedding.js');
const env={BLOB_READ_WRITE_TOKEN:'mock',WEDDING_ADMIN_KEY:'x'.repeat(48)};
function harness(){
  let state=null,rev=0;
  const blob={
    get:async()=>state===null?null:{statusCode:200,blob:{etag:String(rev)},stream:new Response(state).body},
    put:async(_path,value,opts)=>{assert.equal(opts.access,'private');if(state!==null&&opts.ifMatch!==String(rev)){const e=Error('conflict');e.name='BlobPreconditionFailedError';throw e}state=value;rev++}
  };
  const handler=createHandler({loadBlob:async()=>blob,makeQR:async url=>'data:image/png;base64,'+Buffer.from(url).toString('base64'),env});
  return async(action,fields={},auth=false,method='POST',url='/api/wedding')=>{
    const req={method,url,headers:{host:'royal-khmer-wedding.vercel.app',...(auth?{authorization:'Bearer '+env.WEDDING_ADMIN_KEY}:{})},body:{action,...fields}};
    const res={code:200,headers:{},setHeader(k,v){this.headers[k]=v},status(code){this.code=code;return this},json(data){this.data=data;return this},send(data){this.data=data;return this}};
    await handler(req,res);return res;
  };
}
test('private records, RSVP limits, wish, QR, settings, revoke',async()=>{
 const api=harness();
 assert.equal((await api('adminList')).code,401);
 const created=await api('adminCreate',{name:'Test guest',maxGuests:2},true);assert.equal(created.code,201);
 const token=created.data.guest.token;assert.match(token,/^[a-f0-9]{48}$/);
 assert.equal((await api('guest',{token})).data.guest.name,'Test guest');
 assert.equal((await api('rsvp',{token,answer:'yes',count:3})).code,400);
 assert.equal((await api('rsvp',{token,answer:'yes',count:2})).data.guest.count,2);
 assert.equal((await api('wish',{token,message:'Congratulations'})).data.guest.wish,'Congratulations');
 assert.equal((await api('adminQR',{token})).code,401);
 assert.match((await api('adminQR',{token},true)).data.image,/^data:image\/png;base64,/);
 const publicData=await api('settings',{},false,'GET');assert.deepEqual(Object.keys(publicData.data),['settings']);assert.equal(JSON.stringify(publicData.data).includes(token),false);
 await api('adminSettings',{announcement:'Welcome',rsvpOpen:false,wishOpen:false,albumMode:'on'},true);
 assert.equal((await api('rsvp',{token,answer:'no',count:0})).code,403);
 assert.equal((await api('wish',{token,message:'New'})).code,403);
 assert.equal((await api('adminList',{},true)).data.guests.length,1);
 await api('adminDelete',{token},true);
 assert.equal((await api('guest',{token})).code,404);
});
test('concurrent updates retain RSVP and wish',async()=>{
 const api=harness();const token=(await api('adminCreate',{name:'Race',maxGuests:2},true)).data.guest.token;
 const responses=await Promise.all([api('rsvp',{token,answer:'yes',count:2}),api('wish',{token,message:'Happy wedding'})]);
 assert.deepEqual(responses.map(x=>x.code),[200,200]);
 const guest=(await api('guest',{token})).data.guest;assert.equal(guest.count,2);assert.equal(guest.wish,'Happy wedding');
});


test('bulk import, tables, guest edits and idempotent check-in stay private',async()=>{
 const api=harness();
 const imported=await api('adminImport',{rows:[{name:'Family A',maxGuests:3,category:'family'},{name:'Friend B',maxGuests:2,category:'friends'}]},true);
 assert.equal(imported.code,201);const [a,b]=imported.data.guests;
 assert.equal((await api('adminImport',{rows:[{name:'Family A',maxGuests:1}]},true)).code,409);
 const t=await api('adminTable',{name:'Table 1',capacity:4},true);const id=t.data.table.id;
 assert.equal((await api('adminEdit',{token:a.token,name:a.name,maxGuests:3,category:'family',tableId:id},true)).code,200);
 assert.equal((await api('adminEdit',{token:b.token,name:b.name,maxGuests:2,category:'friends',tableId:id},true)).code,409);
 assert.equal((await api('adminTable',{id,remove:true},true)).code,409);
 assert.equal((await api('adminCheckIn',{token:a.token,arrived:2})).code,401);
 assert.equal((await api('adminCheckIn',{token:a.token,arrived:2},true)).data.guest.arrived,2);
 assert.equal((await api('adminCheckIn',{token:a.token,arrived:2},true)).data.guest.arrived,2);
 assert.equal((await api('adminCheckIn',{token:a.token,arrived:1},true)).code,409);
 assert.equal((await api('adminCheckIn',{token:a.token,arrived:1,correct:true},true)).data.guest.arrived,1);
 assert.equal((await api('guest',{token:a.token})).data.guest.tableId,undefined);
 assert.equal((await api('guest',{token:a.token})).data.guest.arrived,undefined);
});
test('wish metadata is reset on new wishes; finance is admin only',async()=>{
 const api=harness(),token=(await api('adminCreate',{name:'Guest',maxGuests:1},true)).data.guest.token;
 await api('wish',{token,message:'First'});
 const first=(await api('adminList',{},true)).data.guests[0];
 assert.ok(first.wishAt);
 const meta=await api('adminWishMeta',{token,wish:first.wish,wishAt:first.wishAt,read:true,favorite:true},true);
 assert.equal(meta.data.guest.wishFavorite,true);
 await api('wish',{token,message:'Second'});
 const current=(await api('adminList',{},true)).data.guests[0];
 assert.equal(current.wishRead,false);assert.equal(current.wishFavorite,false);
 assert.equal((await api('adminWishMeta',{token,wish:'First',wishAt:first.wishAt,read:true,favorite:true},true)).code,409);
 assert.equal((await api('adminFinance',{label:'Venue',type:'expense',currency:'USD',amount:10000})).code,401);
 assert.equal((await api('adminFinance',{label:'Venue',type:'expense',currency:'USD',amount:10000},true)).code,201);
 assert.equal((await api('adminBudget',{USD:20000,KHR:100000},true)).code,200);
 assert.equal((await api('adminList',{},true)).data.finance.length,1);
 assert.equal((await api('settings',{},false,'GET')).data.finance,undefined);
});

test('payment QR is admin-managed, hidden until confirmed and revision protected',async()=>{
 const api=harness(),image=await require('qrcode').toDataURL('TEST ONLY - not a payment code',{width:240,margin:4});
 const initial=(await api('settings',{},false,'GET')).data.settings.payment;
 assert.deepEqual(initial,{enabled:false});
 const payload={expectedRevision:null,enabled:false,image,recipient:'Test recipient',bank:'Test bank',currency:'USD'};
 assert.equal((await api('adminPayment',payload)).code,401);
 assert.equal((await api('adminPayment',{...payload,image:'data:image/svg+xml;base64,AAAA'},true)).code,400);
 const draft=(await api('adminPayment',payload,true)).data.payment;
 assert.ok(draft.revision);assert.equal(draft.enabled,false);
 assert.deepEqual((await api('settings',{},false,'GET')).data.settings.payment,{enabled:false});
 assert.equal((await api('settings',{},false,'GET','/api/wedding?paymentQR='+draft.revision)).code,404);
 assert.equal((await api('adminPayment',{...payload,expectedRevision:draft.revision,enabled:true},true)).code,400);
 const live=(await api('adminPayment',{...payload,expectedRevision:draft.revision,enabled:true,confirmed:true},true)).data.payment;
 const pub=(await api('settings',{},false,'GET')).data.settings.payment;
 assert.equal(pub.recipient,'Test recipient');assert.equal(pub.revision,live.revision);assert.equal(pub.image,undefined);
 const response=await api('settings',{},false,'GET','/api/wedding?paymentQR='+live.revision);
 assert.equal(response.code,200);assert.equal(response.headers['Content-Type'],'image/png');assert.equal(response.data.toString('base64'),image.split(',')[1]);
 assert.equal((await api('adminPayment',{...payload,expectedRevision:draft.revision},true)).code,409);
 const hidden=(await api('adminPayment',{expectedRevision:live.revision,enabled:false,recipient:'Test recipient',bank:'Test bank',currency:'USD'},true)).data.payment;
 assert.equal(hidden.image,image);
 assert.equal((await api('settings',{},false,'GET','/api/wedding?paymentQR='+live.revision)).code,404);
 const removed=(await api('adminPayment',{expectedRevision:hidden.revision,remove:true},true)).data.payment;
 assert.equal(removed.image,'');assert.equal(removed.enabled,false);
});
