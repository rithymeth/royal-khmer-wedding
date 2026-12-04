'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHandler}=require('../api/wedding.js');
const env={BLOB_READ_WRITE_TOKEN:'mock',WEDDING_ADMIN_KEY:'x'.repeat(48)};
function harness({conflicts=0,paymentConflicts=0,blockSharedWrites=false,legacyPayment=null}={}){
  const STATE='wedding/v3/state.json',PAYMENT='wedding/v5/payment-settings.json';
  const documents=new Map(),media=new Map();
  if(legacyPayment)documents.set(STATE,{rev:1,value:JSON.stringify({version:1,guests:{},settings:{announcement:'',rsvpOpen:true,wishOpen:true,albumMode:'auto'},payment:legacyPayment,extraPayments:{},paymentHistory:[]})});
  const conflict=()=>Object.assign(Error('simulated conflict'),{name:'BlobPreconditionFailedError'});
  const blob={
    get:async(path,opts)=>{
      if(path===STATE||path===PAYMENT){
        assert.equal(opts.useCache,false);assert.equal(opts.headers['Accept-Encoding'],'identity');
        const doc=documents.get(path);return doc?{statusCode:200,blob:{etag:'"'+doc.rev+'"'},stream:new Response(doc.value).body}:null;
      }
      const value=media.get(path);return value?{statusCode:200,blob:{etag:'media'},stream:new Response(value).body}:null
    },
    put:async(path,value,opts)=>{
      assert.equal(opts.access,'private');
      if(path!==STATE&&path!==PAYMENT){if(media.has(path))throw Error('exists');media.set(path,Buffer.from(value));return}
      const old=documents.get(path);
      if(old&&path===STATE&&(blockSharedWrites||conflicts>0)){if(conflicts>0)conflicts--;throw conflict()}
      if(old&&path===PAYMENT&&paymentConflicts>0){paymentConflicts--;throw conflict()}
      if(old&&(!opts.allowOverwrite||opts.ifMatch!=='"'+old.rev+'"'))throw conflict();
      if(!old&&opts.ifMatch)throw conflict();
      documents.set(path,{rev:(old?.rev||0)+1,value});
    },
    del:async path=>{media.delete(path)}
  };
  const handler=createHandler({loadBlob:async()=>blob,makeQR:async url=>'data:image/png;base64,'+Buffer.from(url).toString('base64'),env});
  return async(action,fields={},auth=false,method='POST',url='/api/wedding')=>{
    const req={method,url,headers:{host:'royal-khmer-wedding.vercel.app',...(auth?{authorization:'Bearer '+(typeof auth==='string'?auth:env.WEDDING_ADMIN_KEY)}:{})},body:{action,...fields}};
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

test('organizer photos are scoped to the managed invitation and revocable',async()=>{
 const api=harness(),a=(await api('adminCreate',{name:'Guest A',maxGuests:2},true)).data.guest,b=(await api('adminCreate',{name:'Guest B',maxGuests:1},true)).data.guest;
 const image=await require('qrcode').toDataURL('test picture only',{width:240});
 const id='a'.repeat(24),payload={token:a.token,id,image,caption:'Wedding memory',confirmed:true};
 assert.equal((await api('adminGuestPhotoAdd',payload)).code,401);
 assert.equal((await api('adminGuestPhotoAdd',{...payload,confirmed:false},true)).code,400);
 assert.equal((await api('adminGuestPhotoAdd',payload,true)).code,201);
 assert.equal((await api('adminGuestPhotoAdd',payload,true)).code,200);
 assert.equal((await api('guestPhotos',{token:a.token})).data.photos.length,1);
 assert.equal((await api('guestPhotos',{token:b.token})).data.photos.length,0);
 assert.equal((await api('guestPhotoImage',{token:b.token,id})).code,404);
 assert.equal((await api('guestPhotoImage',{token:a.token,id})).data.image,image);
 assert.equal((await api('adminGuestPhotoImage',{token:a.token,id})).code,401);
 assert.equal((await api('settings',{},false,'GET')).data.settings.guestPhotos,undefined);
 assert.equal((await api('adminGuestPhotoRemove',{token:a.token,id},true)).data.storageDeleted,true);
 assert.equal((await api('guestPhotoImage',{token:a.token,id})).code,404);
 const id2='b'.repeat(24);await api('adminGuestPhotoAdd',{...payload,id:id2},true);
 await api('adminDelete',{token:a.token},true);assert.equal((await api('guestPhotoImage',{token:a.token,id:id2})).code,404);
});
test('separate currency QR codes retain primary payment and table information is scoped',async()=>{
 const api=harness(),image=await require('qrcode').toDataURL('test QR only',{width:240});
 const primary=await api('adminPayment',{expectedRevision:null,enabled:true,image,recipient:'Test',bank:'Test',currency:'both',confirmed:true},true);
 assert.equal(primary.code,200);
 const usd=await api('adminPayment',{slot:'USD',expectedRevision:null,enabled:true,image,recipient:'Test USD',bank:'Test',currency:'USD',confirmed:true},true);
 assert.equal(usd.code,200);
 const pub=(await api('settings',{},false,'GET')).data.settings;
 assert.equal(pub.payments.length,2);assert.equal(pub.payment.revision,primary.data.payment.revision);assert.ok(pub.payments.every(p=>!p.image));
 assert.equal((await api('adminPaymentGet',{slot:'USD'})).code,401);
 assert.equal((await api('adminPaymentGet',{slot:'USD'},true)).data.payment.image,image);
 const a=(await api('adminCreate',{name:'Assigned',maxGuests:1},true)).data.guest;
 const t=(await api('adminTable',{name:'Table 8',capacity:4},true)).data.table;
 await api('adminEdit',{token:a.token,name:a.name,maxGuests:1,category:'other',tableId:t.id},true);
 const guest=(await api('guest',{token:a.token})).data.guest;
 assert.equal(guest.tableName,'Table 8');assert.equal(guest.tableId,undefined);
});

test('private receipt review creates exactly one gift, prevents duplicate reference and supports reversal',async()=>{
 const api=harness(),a=(await api('adminCreate',{name:'Receipt A',maxGuests:1},true)).data.guest,b=(await api('adminCreate',{name:'Receipt B',maxGuests:1},true)).data.guest;
 const image=await require('qrcode').toDataURL('TEST receipt only',{width:240}),image2=await require('qrcode').toDataURL('OTHER test receipt only',{width:240});
 const id='c'.repeat(24),id2='d'.repeat(24),payload={id,token:a.token,image,currency:'USD',amount:2500,confirmed:true};
 assert.equal((await api('settings',{},false,'GET')).data.settings.receiptsOpen,false);
 assert.equal((await api('guestReceiptAdd',payload)).code,403);
 assert.equal((await api('adminReceiptSettings',{enabled:true})).code,401);
 assert.equal((await api('adminReceiptSettings',{enabled:true},true)).code,200);
 assert.equal((await api('guestReceiptAdd',payload)).code,201);
 assert.equal((await api('guestReceiptAdd',payload)).code,200);
 assert.equal((await api('guestReceiptAdd',{...payload,token:b.token,id:id2})).code,409);
 assert.equal((await api('guestReceiptList',{token:b.token})).data.receipts.length,0);
 assert.equal((await api('adminReceiptImage',{id})).code,401);
 assert.equal((await api('adminReceiptImage',{id},true)).data.image,image);
 assert.equal((await api('adminList',{},true)).data.finance.length,0);
 assert.equal((await api('adminReceiptReview',{id,decision:'approve',reference:'BANK-001',confirmed:true})).code,401);
 assert.equal((await api('adminReceiptReview',{id,decision:'approve',reference:'BANK-001',confirmed:false},true)).code,400);
 const result=await api('adminReceiptReview',{id,decision:'approve',reference:'bank-001',confirmed:true},true);
 assert.equal(result.code,200);assert.equal(result.data.entry.amount,2500);
 assert.equal((await api('adminReceiptReview',{id,decision:'approve',reference:'BANK-001',confirmed:true},true)).code,200);
 assert.equal((await api('adminList',{},true)).data.finance.length,1);
 assert.equal((await api('guestReceiptList',{token:a.token})).data.receipts[0].reference,undefined);
 assert.equal((await api('guestReceiptAdd',{...payload,token:b.token,id:id2,image:image2})).code,201);
 assert.equal((await api('adminReceiptReview',{id:id2,decision:'approve',reference:'BANK-001',confirmed:true},true)).code,409);
 assert.equal((await api('adminFinance',{id,remove:true},true)).code,409);
 assert.equal((await api('adminReceiptReverse',{id,note:'Correction',confirmed:true},true)).code,200);
 assert.equal((await api('adminList',{},true)).data.finance.length,0);
 assert.equal((await api('adminReceiptReview',{id:id2,decision:'approve',reference:'BANK-001',confirmed:true},true)).code,409);
 assert.equal((await api('adminReceiptReview',{id:id2,decision:'reject',note:'Duplicate transfer',confirmed:true},true)).code,200);
 await api('adminDelete',{token:a.token},true);
 assert.equal((await api('guestReceiptList',{token:a.token})).code,404);
 assert.equal((await api('adminReceiptList',{},true)).data.receipts.length,2);
 assert.equal((await api('settings',{},false,'GET')).data.settings.receipts,undefined);
});

test('payment save recovers from transient write conflicts and public image fallback only serves current enabled QR',async()=>{
 const api=harness({paymentConflicts:2,blockSharedWrites:true});
 await api('adminCreate',{name:'Existing guest',maxGuests:1},true);
 const image=await require('qrcode').toDataURL('TEST ONLY, not a payment code',{width:240,margin:4});
 const draft={slot:'primary',expectedRevision:null,enabled:true,image,recipient:'Test recipient',bank:'Test bank',currency:'USD',confirmed:true};
 const save=await api('adminPayment',draft,true);assert.equal(save.code,200);
 const p=save.data.payment;assert.equal((await api('adminList',{},true)).data.guests.length,1);
 const fallback=await api('paymentImage',{revision:p.revision});
 assert.equal(fallback.code,200);assert.equal(fallback.data.image,image);assert.equal(fallback.data.revision,p.revision);
 const repeat=await api('adminPayment',{...draft,expectedRevision:p.revision},true);assert.equal(repeat.code,200);assert.equal(repeat.data.payment.revision,p.revision);
 assert.equal((await api('adminPayment',{...draft,recipient:'Another recipient'},true)).code,409);
 const hidden=await api('adminPayment',{...draft,enabled:false,expectedRevision:p.revision},true);assert.equal(hidden.code,200);
 assert.equal((await api('paymentImage',{revision:p.revision})).code,404);
 assert.equal((await api('paymentImage',{revision:hidden.data.payment.revision})).code,404);
 assert.equal((await api('settings',{},false,'GET')).data.settings.payments.length,0);
});

test('legacy payment migration preserves guest state and removed QR never falls back',async()=>{
 const image=await require('qrcode').toDataURL('TEST ONLY legacy QR',{width:240});
 const legacy={enabled:true,image,recipient:'Legacy recipient',bank:'Test bank',currency:'KHR',revision:'e'.repeat(24)};
 const api=harness({legacyPayment:legacy,blockSharedWrites:true});
 assert.equal((await api('settings',{},false,'GET')).data.settings.payment.revision,legacy.revision);
 assert.equal((await api('adminPaymentGet',{slot:'primary'},true)).data.payment.image,image);
 const save=await api('adminPayment',{slot:'USD',expectedRevision:null,enabled:true,image,recipient:'USD recipient',bank:'Test',currency:'USD',confirmed:true},true);
 assert.equal(save.code,200);
 let visible=(await api('settings',{},false,'GET')).data.settings;
 assert.equal(visible.payments.length,2);assert.equal(visible.payment.revision,legacy.revision);
 assert.equal((await api('paymentImage',{revision:legacy.revision})).data.image,image);
 const removed=await api('adminPayment',{slot:'primary',expectedRevision:legacy.revision,remove:true},true);
 assert.equal(removed.code,200);
 visible=(await api('settings',{},false,'GET')).data.settings;
 assert.deepEqual(visible.payment,{enabled:false});assert.equal(visible.payments.length,1);
 assert.equal((await api('paymentImage',{revision:legacy.revision})).code,404);
 const all=(await api('adminList',{},true)).data;
 assert.equal(all.payment.image,'');assert.equal(all.extraPayments.USD.image,image);
 assert.equal(all.paymentHistory.length,2);
 assert.equal((await api('adminPayment',{slot:'primary',expectedRevision:legacy.revision,remove:true},true)).code,409);
});

test('reception credentials are revocable and expose only seating and attendance',async()=>{
 const api=harness();
 const guest=(await api('adminCreate',{name:'Reception guest',maxGuests:3},true)).data.guest;
 await api('wish',{token:guest.token,message:'Private wish'});
 assert.equal((await api('adminStaffCreate',{name:'Reception'})).code,401);
 const staff=await api('adminStaffCreate',{name:'Reception'},true);assert.equal(staff.code,201);assert.match(staff.data.key,/^rk_staff_[a-f0-9]{64}$/);
 const key=staff.data.key,id=staff.data.staff.id;
 const staffList=(await api('adminStaffList',{},true)).data.staff;
 assert.equal(staffList.length,1);assert.equal(staffList[0].hash,undefined);assert.equal(staffList[0].key,undefined);
 assert.equal((await api('adminList',{},key)).code,401);
 assert.equal((await api('adminStaffList',{},key)).code,401);
 assert.equal((await api('adminPaymentGet',{slot:'primary'},key)).code,401);
 assert.equal((await api('adminGuestPhotoList',{token:guest.token},key)).code,401);
 assert.equal((await api('adminReceiptList',{},key)).code,401);
 assert.equal((await api('receptionList')).code,401);
 const list=(await api('receptionList',{},key)).data;
 assert.equal(list.guests.length,1);
 const row=list.guests[0];assert.equal(row.name,guest.name);assert.equal(row.token,undefined);assert.equal(row.wish,undefined);assert.equal(list.finance,undefined);assert.notEqual(row.id,guest.token);
 assert.equal((await api('receptionLookup',{token:guest.token},key)).data.guest.id,row.id);
 const payload={id:row.id,arrived:2,expectedArrived:0};
 assert.equal((await api('receptionCheckIn',payload,key)).data.summary.arrived,2);
 assert.equal((await api('receptionCheckIn',payload,key)).data.summary.arrived,2);
 assert.equal((await api('receptionCheckIn',{...payload,arrived:3},key)).code,409);
 assert.equal((await api('receptionCheckIn',{id:row.id,arrived:1,expectedArrived:2},key)).code,409);
 assert.equal((await api('receptionCheckIn',{id:row.id,arrived:1,expectedArrived:2,correct:true},key)).data.summary.arrived,1);
 assert.equal((await api('adminStaffRevoke',{id},true)).code,200);
 assert.equal((await api('receptionList',{},key)).code,401);
 assert.equal((await api('receptionCheckIn',payload,key)).code,401);
});
test('thank-you publication is opt-in and old clients preserve its setting',async()=>{
 const api=harness(),settings={announcement:'',rsvpOpen:true,wishOpen:true,albumMode:'off'};
 assert.equal((await api('settings',{},false,'GET')).data.settings.thankYouVisible,false);
 assert.equal((await api('adminSettings',{...settings,thankYouMode:'on'})).code,401);
 assert.equal((await api('adminSettings',{...settings,thankYouMode:'invalid'},true)).code,400);
 assert.equal((await api('adminSettings',{...settings,thankYouMode:'on'},true)).data.settings.thankYouVisible,true);
 assert.equal((await api('adminSettings',settings,true)).data.settings.thankYouMode,'on');
 assert.equal((await api('adminSettings',{...settings,thankYouMode:'off'},true)).data.settings.thankYouVisible,false);
});
test('inline browser scripts parse successfully',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
 for(const file of ['index.html','admin.html','reception.html']){
  const html=fs.readFileSync(path.join(__dirname,'..',file),'utf8');
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length,file);
  for(const [index,script] of scripts.entries())new vm.Script(script[1],{filename:file+'#'+index});
 }
});

test('guest category and optional Khmer honorifics are saved, editable, and private',async()=>{
 const api=harness();
 const legacy=await api('adminCreate',{name:'Existing guest',maxGuests:1},true);
 assert.equal(legacy.code,201);assert.equal(legacy.data.guest.gender,'unspecified');assert.equal(legacy.data.guest.category,'other');
 const male=await api('adminCreate',{name:'សុខ ដារ៉ា',maxGuests:2,category:'friends',gender:'male'},true);
 assert.equal(male.code,201);const token=male.data.guest.token;
 const row=(await api('adminList',{},true)).data.guests.find(g=>g.token===token);
 assert.equal(row.category,'friends');assert.equal(row.gender,'male');
 let publicRow=(await api('guest',{token})).data.guest;
 assert.equal(publicRow.name,'សុខ ដារ៉ា');assert.equal(publicRow.displayName,'លោក សុខ ដារ៉ា');
 assert.equal(publicRow.gender,undefined);assert.equal(publicRow.category,undefined);
 assert.equal((await api('adminCreate',{name:'Invalid',maxGuests:1,category:'bad',gender:'male'},true)).code,400);
 assert.equal((await api('adminCreate',{name:'Invalid',maxGuests:1,category:'family',gender:'bad'},true)).code,400);
 const updated=await api('adminEdit',{token,name:'សុខ ដារ៉ា',maxGuests:2,category:'vip',gender:'female',tableId:''},true);
 assert.equal(updated.code,200);assert.equal(updated.data.guest.token,token);assert.equal(updated.data.guest.category,'vip');
 publicRow=(await api('guest',{token})).data.guest;
 assert.equal(publicRow.displayName,'លោកស្រី សុខ ដារ៉ា');
 await api('adminEdit',{token,name:'កញ្ញា សុខ ដារ៉ា',maxGuests:2,tableId:''},true);
 publicRow=(await api('guest',{token})).data.guest;assert.equal(publicRow.displayName,'កញ្ញា សុខ ដារ៉ា');
 const after=(await api('adminList',{},true)).data.guests.find(g=>g.token===token);
 assert.equal(after.gender,'female');assert.equal(after.category,'vip');
 const imported=await api('adminImport',{rows:[{name:'ចាន់ សុភា',maxGuests:1,category:'family',gender:'female'},{name:'Legacy CSV',maxGuests:1,category:'colleagues'}]},true);
 assert.equal(imported.code,201);assert.equal(imported.data.guests[1].gender,'unspecified');
 assert.equal((await api('guest',{token:imported.data.guests[0].token})).data.guest.displayName,'លោកស្រី ចាន់ សុភា');
 assert.equal((await api('adminEdit',{token,name:'សុខ ដារ៉ា',maxGuests:2,category:'vip',gender:'unspecified',tableId:''},true)).data.guest.gender,'unspecified');
 assert.equal((await api('guest',{token})).data.guest.displayName,'សុខ ដារ៉ា');
});

test('couple name uses a valid Khmer register shifter and guest pen keeps intact text',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const expected='\u1789\u17c9\u17b8\u179c',wrong='\u1789\u17bb\u17b8\u179c';
 const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
 const admin=fs.readFileSync(path.join(__dirname,'..','admin.html'),'utf8');
 for(const page of [html,admin]){assert.ok(page.includes(expected));assert.equal(page.includes(wrong),false)}
 assert.ok(html.includes('id="guestWriting"'));
 assert.ok(html.includes('id="guest" lang="km"'));
 assert.ok(html.includes('class="guest-ink-pen"'));
 assert.match(html,/function stopGuestInk\([^)]*\)/);
 assert.ok(html.includes('class="guest-writing ink-pending" id="guestWriting"'));
 const transition=html.indexOf("wrap.classList.add(multipleLines?'ink-long':'ink-writing')");
 assert.ok(transition>=0&&html.indexOf("wrap.classList.remove('ink-pending')",transition)>transition);
 assert.ok(html.includes('setGuest(record.name,record.displayName)'));
 assert.ok(html.includes("classList.add(multipleLines?'ink-long':'ink-writing')"));
});

test('dashboard UI sign-in, guest creation, filters, payment slot refresh, staff refresh and sign-out',async()=>{
 const fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom');
 const source=fs.readFileSync(path.join(__dirname,'..','admin.html'),'utf8');
 const scripts=[...source.matchAll(/<script>([\s\S]*?)<\/script>/g)];
 const dom=new JSDOM(source.replace(/<style>[\s\S]*?<\/style>/g,''),{url:'https://royal-khmer-wedding.vercel.app/admin.html',runScripts:'outside-only'});
 const w=dom.window,doc=w.document,$=id=>doc.getElementById(id),api=harness();
 let copied='';
 Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async value=>{copied=value}},configurable:true});
 w.confirm=()=>true;w.prompt=()=>null;
 // This isolated UI harness must not schedule navigation outside its DOM.
 doc.addEventListener('click',e=>{if(e.target.closest?.('a[href]'))e.preventDefault()},true);
 w.HTMLAnchorElement.prototype.click=function(){this.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true}))};
 w.fetch=async(url,opts={})=>{
  const auth=opts.headers?.Authorization?.replace(/^Bearer /,'')||false;
  const {action,...fields}=JSON.parse(opts.body||'{}');
  const res=await api(action||'settings',fields,auth,opts.method||'GET',String(url));
  return {ok:res.code>=200&&res.code<300,status:res.code,json:async()=>res.data};
 };
 const wait=async(fn,label)=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,15))}throw Error('UI did not complete: '+label+'; status: '+$('status').textContent)};
 const emit=(id,type)=>$(id).dispatchEvent(new w.Event(type,{bubbles:true,cancelable:true}));
 try{
  for(const script of scripts)w.eval(script[1]);
  $('langEn').click();
  $('key').value=env.WEDDING_ADMIN_KEY;emit('loginForm','submit');
  await wait(()=>!$('dashboard').hidden,'login');
  $('name').value='UI Test Guest';$('guestCategory').value='family';$('guestGender').value='female';$('limit').value='2';emit('guestGender','change');
  assert.match($('createNamePreview').textContent,/លោកស្រី UI Test Guest/);
  emit('createGuest','submit');
  await wait(()=>$('guests').textContent.includes('UI Test Guest')&&!$('createButton').disabled,'create guest');
  const row=(await api('adminList',{},true)).data.guests[0];
  assert.equal(row.category,'family');assert.equal(row.gender,'female');assert.match(copied,/\?i=[a-f0-9]{48}$/);
  $('genderFilter').value='male';emit('genderFilter','change');assert.equal($('guests').textContent.includes('UI Test Guest'),false);
  $('genderFilter').value='female';emit('genderFilter','change');assert.ok($('guests').textContent.includes('UI Test Guest'));
  $('paySlot').value='USD';emit('paySlot','change');
  await wait(()=>$('paymentCurrency').value==='USD'&&!$('paySlot').disabled,'USD selection');
  const qr=await require('qrcode').toDataURL('TEST ONLY', {width:240});
  const saved=await api('adminPayment',{slot:'USD',expectedRevision:null,enabled:false,image:qr,recipient:'Updated test payee',bank:'Test bank',currency:'USD',confirmed:false},true);
  assert.equal(saved.code,200);
  const staff=await api('adminStaffCreate',{name:'Test reception staff'},true);assert.equal(staff.code,201);
  $('refresh').click();await wait(()=>!$('refresh').disabled,'refresh');
  assert.equal($('paymentRecipient').value,'Updated test payee');
  assert.ok($('staffList').textContent.includes('Test reception staff'));
  $('paymentRecipient').value='Unsaved draft';emit('paymentRecipient','input');
  $('refresh').click();await wait(()=>!$('refresh').disabled,'refresh with draft');
  assert.equal($('paymentRecipient').value,'Unsaved draft');
  $('logout').click();
  assert.equal($('dashboard').hidden,true);assert.equal($('key').value,'');assert.equal($('staffList').textContent.includes('Test reception staff'),false);assert.equal($('guests').textContent.includes('UI Test Guest'),false);
 }finally{
  // Let queued DOM events finish before destroying the virtual window.
  await new Promise(resolve=>setTimeout(resolve,100));
  w.close();
 }
});

test('closing portrait references a deployed verified image',()=>{
 const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),root=path.join(__dirname,'..');
 const html=fs.readFileSync(path.join(root,'index.html'),'utf8'),css=fs.readFileSync(path.join(root,'footer-photo.css'),'utf8');
 const bytes=fs.readFileSync(path.join(root,'photos','thank-you-portrait.webp'));
 assert.ok(html.includes('id="thankYouFooter"'));
 assert.ok(html.includes('href="footer-photo.css?v=2"'));
 assert.ok(css.includes('url("photos/thank-you-portrait.webp")'));
 assert.equal(bytes.subarray(0,4).toString(),'RIFF');
 assert.equal(bytes.subarray(8,12).toString(),'WEBP');
 assert.equal(crypto.createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),'84050fc5f15e68a7309923e176abbcff632fbe5f');
});
