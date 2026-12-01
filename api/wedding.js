'use strict';
const crypto = require('node:crypto');
const STATE_PATH='wedding/v3/state.json';
const PAYMENT_PATH='wedding/v5/payment-settings.json';
const tokenPattern=/^[a-f0-9]{48}$/;
const DEFAULTS={announcement:'',rsvpOpen:true,wishOpen:true,albumMode:'auto',thankYouMode:'off'};
const clean=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
const validToken=v=>typeof v==='string'&&tokenPattern.test(v);
function sameSecret(a,b){
  if(typeof a!=='string'||typeof b!=='string'||b.length<32||a.length>512)return false;
  const hash=v=>crypto.createHash('sha256').update(v).digest();
  return crypto.timingSafeEqual(hash(a),hash(b));
}
function failure(status,message){return Object.assign(new Error(message),{status});}
function emptyState(){return normalizeState({version:1,guests:{},settings:{...DEFAULTS}})}

const CATEGORIES=['family','friends','colleagues','vip','other'];
const GENDERS=['unspecified','male','female'];
function displayGuestName(record){
  const name=String(record?.name||'').trim();
  // Preserve an explicitly entered title. Never guess a guest's gender from their name.
  if(!name||/^(?:លោកជំទាវ|លោកស្រី|លោក|ឯកឧត្តម|អ្នកឧកញ៉ា|ឧកញ៉ា|អ្នកនាង|កញ្ញា|អ្នកស្រី|បង|ប្អូន|ព្រះ|(?:Mr|Mrs|Ms|Miss|Dr|Prof)\.?(?:\s|$))/iu.test(name))return name;
  return (record.gender==='male'?'លោក ':record.gender==='female'?'លោកស្រី ':'')+name;
}
const currencies=['USD','KHR'];
function normalizeState(state){
  state.payment={...blankPayment(),...(state.payment||{})};
  state.guestPhotos=state.guestPhotos||{};
  state.receptionStaff=state.receptionStaff||{};
  if(!['off','auto','on'].includes(state.settings.thankYouMode))state.settings.thankYouMode='off';
  state.receipts=state.receipts||{};
  state.receiptsOpen=state.receiptsOpen===true;
  state.extraPayments=state.extraPayments||{};
  state.paymentHistory=Array.isArray(state.paymentHistory)?state.paymentHistory:[];

  state.tables=state.tables||{};
  state.finance=state.finance||{};
  state.budget=state.budget||{USD:0,KHR:0};
  for(const r of Object.values(state.guests)){
    if(!CATEGORIES.includes(r.category))r.category='other';
    if(!GENDERS.includes(r.gender))r.gender='unspecified';
    if(typeof r.tableId!=='string')r.tableId='';
    if(!Number.isInteger(r.arrived))r.arrived=0;
    if(typeof r.wishAt!=='string')r.wishAt=null;
    if(typeof r.wishRead!=='boolean')r.wishRead=false;
    if(typeof r.wishFavorite!=='boolean')r.wishFavorite=false;
  }
  return state;
}
const adminRecord=(token,r)=>({token,...r});
const validId=v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v);
function party(input){
  const name=clean(input?.name,100),maxGuests=Number(input?.maxGuests),category=input?.category===undefined?'other':input.category,gender=input?.gender===undefined?'unspecified':input.gender;
  if(!name||!Number.isInteger(maxGuests)||maxGuests<1||maxGuests>10||!CATEGORIES.includes(category)||!GENDERS.includes(gender))throw failure(400,'Invalid guest details');
  return {name,maxGuests,category,gender};
}
function newGuest(input){
  return {...party(input),rsvp:'pending',count:0,wish:'',createdAt:new Date().toISOString(),updatedAt:null,tableId:'',arrived:0,checkedInAt:null,wishAt:null,wishRead:false,wishFavorite:false};
}
function reserved(state,tableId,except=''){
  return Object.entries(state.guests).filter(([token,r])=>token!==except&&r.tableId===tableId).reduce((sum,[,r])=>sum+r.maxGuests,0);
}
function checkTable(state,tableId,maxGuests,except=''){
  if(!tableId)return;
  if(!validId(tableId)||!state.tables[tableId])throw failure(400,'Table not found');
  if(reserved(state,tableId,except)+maxGuests>state.tables[tableId].capacity)throw failure(409,'Not enough seats at this table');
}
function safeMoney(v){return Number.isSafeInteger(v)&&v>=0&&v<=1000000000000}


const MAX_PAYMENT_BYTES=1024*1024;
const blankPayment=()=>({enabled:false,image:'',recipient:'',bank:'',currency:'',revision:null});
function validPaymentImage(value){
  if(typeof value!=='string'||value.length>Math.ceil(MAX_PAYMENT_BYTES/3)*4+64)throw failure(400,'Invalid payment QR image');
  const match=/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!match||match[2].length%4!==0)throw failure(400,'Invalid payment QR image');
  const bytes=Buffer.from(match[2],'base64');
  if(bytes.length>MAX_PAYMENT_BYTES||bytes.toString('base64')!==match[2])throw failure(400,'Invalid payment QR image');
  let width=0,height=0;
  if(match[1]==='png'){
    if(bytes.length<45||!bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR'||bytes.toString('ascii',bytes.length-8,bytes.length-4)!=='IEND')throw failure(400,'Invalid payment QR image');
    width=bytes.readUInt32BE(16);height=bytes.readUInt32BE(20);
  }else{
    if(bytes.length<12||bytes[0]!==255||bytes[1]!==216||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217)throw failure(400,'Invalid payment QR image');
    let p=2;
    while(p+4<=bytes.length){
      if(bytes[p++]!==255)break;
      while(p<bytes.length&&bytes[p]===255)p++;
      const marker=bytes[p++];
      if(marker===0xda||marker===0xd9||p+2>bytes.length)break;
      if(marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;
      const len=bytes.readUInt16BE(p);if(len<2||p+len>bytes.length)break;
      if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)&&len>=8){
        height=bytes.readUInt16BE(p+3);width=bytes.readUInt16BE(p+5);break;
      }
      p+=len;
    }
  }
  if(width<64||height<64||width>4096||height>4096)throw failure(400,'Invalid payment QR image');
  return {bytes,mime:'image/'+match[1]};
}
function publishedPayment(p){
  return p?.enabled&&p.image&&p.revision?{enabled:true,recipient:p.recipient,bank:p.bank,currency:p.currency,revision:p.revision}:{enabled:false};
}


const paymentSlots=['primary','USD','KHR'];
function paymentAt(state,slot){return slot==='primary'?state.payment:{...blankPayment(),...(state.extraPayments[slot]||{})}}
function paymentAudit(state,slot,action,p){
  state.paymentHistory.push({slot,action,enabled:!!p.enabled,recipient:p.recipient||'',at:new Date().toISOString()});
  state.paymentHistory=state.paymentHistory.slice(-100);
}
function publicSettings(settings,payment,state){const thankYouMode=['off','auto','on'].includes(settings.thankYouMode)?settings.thankYouMode:'off';return {thankYouMode,thankYouVisible:thankYouMode==='on'||(thankYouMode==='auto'&&Date.now()>=Date.parse('2026-12-27T00:00:00+07:00')),announcement:settings.announcement,rsvpOpen:settings.rsvpOpen,wishOpen:settings.wishOpen,albumMode:settings.albumMode,receiptsOpen:state?.receiptsOpen===true,payment:publishedPayment(payment),payments:state?paymentSlots.map(slot=>({slot,...publishedPayment(paymentAt(state,slot))})).filter(p=>p.enabled):[]}}
function publicGuest(r,state){return {name:r.name,displayName:displayGuestName(r),maxGuests:r.maxGuests,rsvp:r.rsvp,count:r.count,wish:r.wish||'',tableName:state?.tables?.[r.tableId]?.name||''}}

const staffHash=secret=>crypto.createHash('sha256').update(secret).digest('hex');
const receptionId=token=>crypto.createHash('sha256').update('reception:v1:'+token).digest('hex');
function staffMeta(id,r){return {id,name:r.name,createdAt:r.createdAt}}
function receptionRecord(state,token,r){return {id:receptionId(token),name:r.name,maxGuests:r.maxGuests,rsvp:r.rsvp,count:r.count,arrived:r.arrived||0,tableName:state.tables[r.tableId]?.name||''}}
function receptionSummary(state){
 const rows=Object.values(state.guests);
 return {confirmed:rows.filter(r=>r.rsvp==='yes').reduce((n,r)=>n+r.count,0),arrived:rows.reduce((n,r)=>n+(r.arrived||0),0),remaining:rows.filter(r=>r.rsvp==='yes').reduce((n,r)=>n+Math.max(0,r.count-(r.arrived||0)),0),occupied: Object.keys(state.tables).filter(id=>rows.some(r=>r.tableId===id&&r.arrived>0)).length,tableCount:Object.keys(state.tables).length};
}
function requireReception(state,secret,env){
 if(sameSecret(secret,env.WEDDING_ADMIN_KEY))return;
 if(!/^rk_staff_[a-f0-9]{64}$/.test(secret))throw failure(401,'Reception authentication required');
 const hash=staffHash(secret);
 if(!Object.values(state.receptionStaff).some(r=>sameSecret(hash,r.hash)))throw failure(401,'Reception authentication required');
}
function receiptPath(id){return 'wedding/v4/gift-receipts/'+id+'.bin'}
function receiptInfo(id,r,admin=false){
  const visible={id,status:r.status,currency:r.currency,amount:r.amount,createdAt:r.createdAt,reviewedAt:r.reviewedAt||null};
  return admin?{...visible,name:r.name,reference:r.reference||'',reviewNote:r.reviewNote||''}:visible;
}
function receiptList(state,token,admin=false){return Object.entries(state.receipts).filter(([,r])=>admin||r.token===token).map(([id,r])=>receiptInfo(id,r,admin)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))}
function photoPath(id){return 'wedding/v4/guest-photos/'+id+'.bin'}
function photoInfo(id,r){return {id,caption:r.caption,createdAt:r.createdAt,status:r.status}}
function photosFor(state,token,includePending=false){return Object.entries(state.guestPhotos).filter(([,p])=>p.token===token&&(includePending||p.status==='ready')).map(([id,p])=>photoInfo(id,p)).sort((a,b)=>a.createdAt.localeCompare(b.createdAt))}
async function deletePhotoBlob(blob,id,env){
  try{if(typeof blob.del==='function'){await blob.del(photoPath(id),{token:env.BLOB_READ_WRITE_TOKEN});return true}}catch{}
  return false;
}

function createHandler({loadBlob,makeQR,env=process.env}={}){
  loadBlob=loadBlob||(()=>import('@vercel/blob'));
  makeQR=makeQR||((url)=>require('qrcode').toDataURL(url,{width:360,margin:4,errorCorrectionLevel:'M'}));
  async function readJson(blob,path){
    // Read the uncompressed representation so the read ETag can be used for conditional writes.
    const result=await blob.get(path,{access:'private',useCache:false,headers:{'Accept-Encoding':'identity'},token:env.BLOB_READ_WRITE_TOKEN});
    if(!result)return null;
    if(result.statusCode!==200||!result.stream||!result.blob?.etag)throw Error('Unable to read private document');
    return {document:await new Response(result.stream).json(),etag:result.blob.etag};
  }
  async function readState(blob){
    const result=await readJson(blob,STATE_PATH);
    if(!result)return {state:emptyState(),etag:null};
    const state=result.document;
    if(state.version!==1||!state.guests||typeof state.guests!=='object'||Array.isArray(state.guests)||!state.settings)throw Error('Invalid private state');
    return {state:normalizeState(state),etag:result.etag};
  }
  function paymentDocument(source){
    return {version:1,payment:{...blankPayment(),...source.payment},extraPayments:{...source.extraPayments},paymentHistory:[...source.paymentHistory].slice(-100)};
  }
  async function readPaymentConfig(blob,legacy){
    const result=await readJson(blob,PAYMENT_PATH);
    if(!result){
      const state=legacy||(await readState(blob)).state;
      return {state:paymentDocument(state),etag:null};
    }
    const p=result.document;
    if(p.version!==1||!p.payment||typeof p.payment!=='object'||!p.extraPayments||typeof p.extraPayments!=='object'||!Array.isArray(p.paymentHistory))throw Error('Invalid private payment document');
    return {state:paymentDocument(p),etag:result.etag};
  }
  async function stateWithPayments(blob,state){
    const {state:p}=await readPaymentConfig(blob,state);
    return {...state,payment:p.payment,extraPayments:p.extraPayments,paymentHistory:p.paymentHistory};
  }
  async function changeDocument(blob,path,read,edit,kind){
    for(let attempt=0;attempt<8;attempt++){
      const {state,etag}=await read();
      const result=edit(state);
      try{
        await blob.put(path,JSON.stringify(state),{access:'private',token:env.BLOB_READ_WRITE_TOKEN,contentType:'application/json',addRandomSuffix:false,allowOverwrite:!!etag,cacheControlMaxAge:60,...(etag?{ifMatch:etag}:{})});
        return result;
      }catch(error){
        let collision=['BlobPreconditionFailedError','BlobAlreadyExistsError'].includes(error?.name)||(blob.BlobPreconditionFailedError&&error instanceof blob.BlobPreconditionFailedError);
        if(!collision&&!etag){const fresh=await read();collision=!!fresh.etag}
        if(!collision)throw error;
        if(attempt<7)await new Promise(resolve=>setTimeout(resolve,Math.min(1200,100*2**attempt)+Math.floor(Math.random()*100)));
      }
    }
    console.warn('Wedding conditional write retries exhausted: '+kind);
    throw failure(409,'Wedding storage is busy. Please retry.');
  }
  async function changeState(blob,edit){return changeDocument(blob,STATE_PATH,()=>readState(blob),edit,'guest-state')}
  async function changePayment(blob,edit){return changeDocument(blob,PAYMENT_PATH,()=>readPaymentConfig(blob),edit,'payment')}
  return async function handler(req,res){
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    if(!['GET','POST'].includes(req.method)){res.setHeader('Allow','GET, POST');return res.status(405).json({error:'Method not allowed'})}
    const origin=req.headers.origin;
    if(origin&&origin!=='https://'+req.headers.host)return res.status(403).json({error:'Origin not allowed'});
    if(!env.BLOB_READ_WRITE_TOKEN||(env.WEDDING_ADMIN_KEY||'').length<32)return res.status(503).json({error:'Online wedding service is not configured'});
    let b=req.method==='GET'?{action:'settings'}:req.body;
    if(req.method==='GET'){
      const revision=new URL(req.url||'/api/wedding','https://royal-khmer-wedding.vercel.app').searchParams.get('paymentQR');
      if(revision!==null)b={action:'paymentImage',revision};
    }
    if(typeof b==='string'){if(b.length>1500000)return res.status(413).json({error:'Request too large'});try{b=JSON.parse(b)}catch{return res.status(400).json({error:'Invalid request'})}}
    if(!b||typeof b!=='object'||Array.isArray(b)||JSON.stringify(b).length>(['adminPayment','adminGuestPhotoAdd','guestReceiptAdd'].includes(b.action)?1500000:65536))return res.status(400).json({error:'Invalid request'});
    const action=b.action;
    const admin=['adminList','adminCreate','adminDelete','adminSettings','adminQR','adminImport','adminEdit','adminTable','adminCheckIn','adminWishMeta','adminFinance','adminBudget','adminPayment','adminPaymentGet','adminGuestPhotoAdd','adminGuestPhotoRemove','adminGuestPhotoList','adminGuestPhotoImage','adminReceiptSettings','adminReceiptImage','adminReceiptReview','adminReceiptReverse','adminReceiptList','adminStaffList','adminStaffCreate','adminStaffRevoke'].includes(action);
    const reception=['receptionList','receptionLookup','receptionCheckIn'].includes(action);
    const secret=(req.headers.authorization||'').replace(/^Bearer /,'');
    if(admin&&!sameSecret((req.headers.authorization||'').replace(/^Bearer /,''),env.WEDDING_ADMIN_KEY))return res.status(401).json({error:'Admin authentication required'});
    if(!admin&&!reception&&!['settings','guest','rsvp','wish','paymentImage','guestPhotos','guestPhotoImage','guestReceiptAdd','guestReceiptList'].includes(action))return res.status(400).json({error:'Invalid action'});
    if(['guest','rsvp','wish','adminDelete','adminQR','adminEdit','adminCheckIn','adminWishMeta','adminGuestPhotoAdd','adminGuestPhotoRemove','adminGuestPhotoList','adminGuestPhotoImage','guestPhotos','guestPhotoImage','guestReceiptAdd','guestReceiptList'].includes(action)&&!validToken(b.token))return res.status(400).json({error:'Invalid invitation'});
    try{
      const blob=await loadBlob();
      if(action==='settings'){const {state:legacy}=await readState(blob),state=await stateWithPayments(blob,legacy);return res.status(200).json({settings:publicSettings(state.settings,state.payment,state)})}
      if(action==='adminList'){const {state:legacy}=await readState(blob),state=await stateWithPayments(blob,legacy);return res.status(200).json({guests:Object.entries(state.guests).map(([token,r])=>adminRecord(token,r)),settings:publicSettings(state.settings,state.payment,state),tables:Object.entries(state.tables).map(([id,r])=>({id,...r})),finance:Object.entries(state.finance).map(([id,r])=>({id,...r})),budget:state.budget,payment:state.payment,extraPayments:state.extraPayments,paymentHistory:state.paymentHistory,receipts:receiptList(state,null,true),receiptsOpen:state.receiptsOpen,paymentSlots:paymentSlots.map(slot=>({slot,enabled:!!paymentAt(state,slot).enabled,configured:!!paymentAt(state,slot).image}))})}


      if(action==='adminStaffList'){
        const {state}=await readState(blob);return res.status(200).json({staff:Object.entries(state.receptionStaff).map(([id,r])=>staffMeta(id,r))});
      }
      if(action==='adminStaffCreate'){
        const name=clean(b.name,80);if(!name)throw failure(400,'Invalid staff name');
        const id=crypto.randomBytes(12).toString('hex'),key='rk_staff_'+crypto.randomBytes(32).toString('hex'),record={name,hash:staffHash(key),createdAt:new Date().toISOString()};
        await changeState(blob,state=>{if(Object.keys(state.receptionStaff).length>=20)throw failure(409,'Reception staff limit reached');state.receptionStaff[id]=record});
        return res.status(201).json({staff:staffMeta(id,record),key});
      }
      if(action==='adminStaffRevoke'){
        if(!validId(b.id))throw failure(400,'Invalid staff record');
        await changeState(blob,state=>{delete state.receptionStaff[b.id]});
        return res.status(200).json({removed:b.id});
      }
      if(action==='receptionList'||action==='receptionLookup'){
        const {state}=await readState(blob);requireReception(state,secret,env);
        if(action==='receptionLookup'){
          if(!validToken(b.token)||!state.guests[b.token])throw failure(404,'Invitation not found');
          return res.status(200).json({guest:receptionRecord(state,b.token,state.guests[b.token])});
        }
        return res.status(200).json({guests:Object.entries(state.guests).map(([token,r])=>receptionRecord(state,token,r)),summary:receptionSummary(state)});
      }
      if(action==='receptionCheckIn'){
        if(typeof b.id!=='string'||!/^[a-f0-9]{64}$/.test(b.id)||!Number.isInteger(b.arrived)||!Number.isInteger(b.expectedArrived)||b.arrived<0||b.arrived>10||b.expectedArrived<0||b.expectedArrived>10)throw failure(400,'Invalid arrival count');
        const result=await changeState(blob,state=>{
          requireReception(state,secret,env);
          const found=Object.entries(state.guests).find(([token])=>receptionId(token)===b.id);
          if(!found)throw failure(404,'Invitation not found');
          const [token,r]=found,current=r.arrived||0;
          if(b.arrived>r.maxGuests)throw failure(400,'Guest limit exceeded');
          if(current!==b.arrived){
            if(current!==b.expectedArrived)throw failure(409,'Arrival changed; refresh first');
            if(b.arrived<current&&b.correct!==true)throw failure(409,'Arrival correction requires confirmation');
            r.arrived=b.arrived;r.checkedInAt=b.arrived?new Date().toISOString():null;
          }
          return {guest:receptionRecord(state,token,r),summary:receptionSummary(state)};
        });
        return res.status(200).json(result);
      }

      if(action==='paymentImage'){
        if(!validId(b.revision))throw failure(404,'Payment QR not available');
        const {state}=await readPaymentConfig(blob),p=paymentSlots.map(slot=>paymentAt(state,slot)).find(p=>p.enabled&&p.image&&p.revision===b.revision);
        if(!p)throw failure(404,'Payment QR not available');
        const {bytes,mime}=validPaymentImage(p.image);
        if(req.method==='POST')return res.status(200).json({image:'data:'+mime+';base64,'+bytes.toString('base64'),revision:p.revision});
        res.setHeader('Content-Type',mime);
        res.setHeader('Content-Disposition','inline; filename="wedding-gift-qr.'+(mime==='image/png'?'png':'jpg')+'"');
        res.setHeader('Content-Security-Policy',"default-src 'none'; sandbox");
        return res.status(200).send(bytes);
      }
      if(action==='adminPaymentGet'){
        if(!paymentSlots.includes(b.slot))throw failure(400,'Invalid payment settings');
        const {state}=await readPaymentConfig(blob);return res.status(200).json({payment:paymentAt(state,b.slot)});
      }
      if(action==='adminPayment'){
        const slot=b.slot||'primary';
        if(!paymentSlots.includes(slot))throw failure(400,'Invalid payment settings');
        if(slot!=='primary'&&b.remove!==true&&b.currency!==slot)throw failure(400,'Invalid payment settings');
        if(slot!=='primary'&&typeof b.image==='string'&&b.image.length>Math.ceil(512*1024/3)*4+64)throw failure(400,'Invalid payment QR image');
        if(!(b.expectedRevision===null||validId(b.expectedRevision)))throw failure(400,'Invalid payment settings');
        if(b.remove!==true&&(typeof b.enabled!=='boolean'||typeof b.recipient!=='string'||typeof b.bank!=='string'||!['','USD','KHR','both'].includes(b.currency)))throw failure(400,'Invalid payment settings');
        if(b.image!==undefined)validPaymentImage(b.image);
        const revision=crypto.randomBytes(12).toString('hex');
        const payment=await changePayment(blob,state=>{
          const current=paymentAt(state,slot);
          const save=p=>{if(slot==='primary')state.payment=p;else state.extraPayments[slot]=p;return p};
          if(current.revision!==b.expectedRevision)throw failure(409,'Payment QR changed; refresh first');
          if(b.remove===true){
            if(!current.enabled&&!current.image&&!current.recipient&&!current.bank&&!current.currency)return current;
            const removed=save({...blankPayment(),revision});paymentAudit(state,slot,'remove',removed);return removed;
          }
          const next={enabled:b.enabled,image:b.image===undefined?current.image:b.image,recipient:clean(b.recipient,100),bank:clean(b.bank,80),currency:b.currency,revision};
          if(next.enabled&&(!next.image||!next.recipient||b.confirmed!==true))throw failure(400,'Confirm the payment recipient and QR before publishing');
          if(['enabled','image','recipient','bank','currency'].every(k=>current[k]===next[k]))return current;
          paymentAudit(state,slot,'save',next);return save(next);
        });
        return res.status(200).json({payment});
      }

      // Images are separate private blobs; tokens are checked on every guest read.
      if(action==='adminGuestPhotoList'||action==='guestPhotos'){
        const {state}=await readState(blob),r=state.guests[b.token];
        if(!r)throw failure(404,'Invitation not found');
        return res.status(200).json({photos:photosFor(state,b.token,action==='adminGuestPhotoList'),name:r.name});
      }
      if(action==='adminGuestPhotoImage'||action==='guestPhotoImage'){
        if(!validId(b.id))throw failure(404,'Photo not available');
        const {state}=await readState(blob),p=state.guestPhotos[b.id];
        if(!state.guests[b.token]||!p||p.token!==b.token||p.status!=='ready')throw failure(404,'Photo not available');
        const result=await blob.get(photoPath(b.id),{access:'private',useCache:false,token:env.BLOB_READ_WRITE_TOKEN});
        if(!result||result.statusCode!==200||!result.stream)throw failure(404,'Photo not available');
        const bytes=Buffer.from(await new Response(result.stream).arrayBuffer());
        if(bytes.length>MAX_PAYMENT_BYTES||crypto.createHash('sha256').update(bytes).digest('hex')!==p.hash)throw failure(404,'Photo not available');
        return res.status(200).json({image:'data:'+p.mime+';base64,'+bytes.toString('base64')});
      }
      if(action==='adminGuestPhotoAdd'){
        if(!validId(b.id)||b.confirmed!==true)throw failure(400,'Confirm private photo sharing');
        const {bytes,mime}=validPaymentImage(b.image),hash=crypto.createHash('sha256').update(bytes).digest('hex'),caption=clean(b.caption,160),id=b.id;
        const reserved=await changeState(blob,state=>{
          if(!state.guests[b.token])throw failure(404,'Invitation not found');
          const existing=state.guestPhotos[id];
          if(existing){
            if(existing.token!==b.token||existing.hash!==hash||existing.caption!==caption)throw failure(409,'Photo upload ID already used');
            return existing;
          }
          if(Object.keys(state.guestPhotos).length>=500||photosFor(state,b.token,true).length>=10)throw failure(409,'Photo limit reached');
          const record={token:b.token,caption,mime,hash,status:'uploading',createdAt:new Date().toISOString()};
          state.guestPhotos[id]=record;return record;
        });
        if(reserved.status!=='ready'){
          try{
            await blob.put(photoPath(id),bytes,{access:'private',token:env.BLOB_READ_WRITE_TOKEN,contentType:mime,addRandomSuffix:false,allowOverwrite:false});
          }catch(error){
            const existing=await blob.get(photoPath(id),{access:'private',useCache:false,token:env.BLOB_READ_WRITE_TOKEN});
            if(!existing||existing.statusCode!==200||!existing.stream)throw error;
            const previous=Buffer.from(await new Response(existing.stream).arrayBuffer());
            if(crypto.createHash('sha256').update(previous).digest('hex')!==hash)throw error;
          }
          try{
            const result=await changeState(blob,state=>{
              const p=state.guestPhotos[id];
              if(!state.guests[b.token]||!p||p.token!==b.token||p.hash!==hash)throw failure(409,'Photo upload changed');
              p.status='ready';return photoInfo(id,p);
            });
            return res.status(201).json({photo:result});
          }catch(error){
            // A concurrent revoke/removal must never make a photo visible again.
            const {state}=await readState(blob);
            if(!state.guestPhotos[id])await deletePhotoBlob(blob,id,env);
            throw error;
          }
        }
        return res.status(200).json({photo:photoInfo(id,reserved)});
      }
      if(action==='adminGuestPhotoRemove'){
        if(!validId(b.id))throw failure(400,'Invalid photo');
        await changeState(blob,state=>{
          const record=state.guestPhotos[b.id];
          if(!state.guests[b.token]||!record||record.token!==b.token)throw failure(404,'Photo not available');
          delete state.guestPhotos[b.id];
        });
        const deleted=await deletePhotoBlob(blob,b.id,env);
        return res.status(200).json({removed:b.id,storageDeleted:deleted});
      }

      if(action==='adminReceiptSettings'){
        if(typeof b.enabled!=='boolean')throw failure(400,'Invalid receipt settings');
        await changeState(blob,state=>{state.receiptsOpen=b.enabled});
        return res.status(200).json({receiptsOpen:b.enabled});
      }
      if(action==='adminReceiptList'||action==='guestReceiptList'){
        const {state}=await readState(blob),isAdmin=action==='adminReceiptList';
        if(!isAdmin&&!state.guests[b.token])throw failure(404,'Invitation not found');
        return res.status(200).json({receipts:receiptList(state,b.token,isAdmin),receiptsOpen:state.receiptsOpen});
      }
      if(action==='guestReceiptAdd'){
        if(!validId(b.id)||b.confirmed!==true||!currencies.includes(b.currency)||!safeMoney(b.amount)||b.amount===0)throw failure(400,'Invalid receipt details');
        const {bytes,mime}=validPaymentImage(b.image),hash=crypto.createHash('sha256').update(bytes).digest('hex'),id=b.id;
        const reserved=await changeState(blob,state=>{
          const guest=state.guests[b.token];
          if(!guest)throw failure(404,'Invitation not found');
          const old=state.receipts[id];
          if(old){
            if(old.token!==b.token||old.hash!==hash||old.currency!==b.currency||old.amount!==b.amount)throw failure(409,'Receipt already submitted');
            return old;
          }
          if(!state.receiptsOpen)throw failure(403,'Receipt submissions are closed');
          const rows=Object.values(state.receipts);
          if(rows.length>=500||rows.filter(r=>r.token===b.token).length>=5)throw failure(409,'Receipt limit reached');
          if(rows.some(r=>r.hash===hash))throw failure(409,'Receipt already submitted');
          const row={token:b.token,name:guest.name,currency:b.currency,amount:b.amount,mime,hash,status:'uploading',createdAt:new Date().toISOString(),reviewedAt:null};
          state.receipts[id]=row;return row;
        });
        if(reserved.status!=='uploading')return res.status(200).json({receipt:receiptInfo(id,reserved)});
        try{
          await blob.put(receiptPath(id),bytes,{access:'private',token:env.BLOB_READ_WRITE_TOKEN,contentType:mime,addRandomSuffix:false,allowOverwrite:false});
        }catch(error){
          const existing=await blob.get(receiptPath(id),{access:'private',useCache:false,token:env.BLOB_READ_WRITE_TOKEN});
          if(!existing||existing.statusCode!==200||!existing.stream)throw error;
          const previous=Buffer.from(await new Response(existing.stream).arrayBuffer());
          if(crypto.createHash('sha256').update(previous).digest('hex')!==hash)throw error;
        }
        const receipt=await changeState(blob,state=>{
          const row=state.receipts[id];
          if(!state.guests[b.token]||!row||row.token!==b.token||row.hash!==hash)throw failure(409,'Receipt changed; refresh first');
          // A concurrent rejection cannot be undone by a late upload.
          if(row.status==='uploading')row.status='pending';
          return receiptInfo(id,row);
        });
        return res.status(201).json({receipt});
      }
      if(action==='adminReceiptImage'){
        if(!validId(b.id))throw failure(404,'Receipt not available');
        const {state}=await readState(blob),r=state.receipts[b.id];
        if(!r||r.status==='uploading')throw failure(404,'Receipt not available');
        const result=await blob.get(receiptPath(b.id),{access:'private',useCache:false,token:env.BLOB_READ_WRITE_TOKEN});
        if(!result||result.statusCode!==200||!result.stream)throw failure(404,'Receipt not available');
        const bytes=Buffer.from(await new Response(result.stream).arrayBuffer());
        if(bytes.length>MAX_PAYMENT_BYTES||crypto.createHash('sha256').update(bytes).digest('hex')!==r.hash)throw failure(404,'Receipt not available');
        return res.status(200).json({image:'data:'+r.mime+';base64,'+bytes.toString('base64')});
      }
      if(action==='adminReceiptReview'){
        if(!validId(b.id)||!['approve','reject'].includes(b.decision)||b.confirmed!==true)throw failure(400,'Invalid receipt review');
        const reference=clean(b.reference,100).normalize('NFKC').replace(/\s+/g,'').toUpperCase();
        if(b.decision==='approve'&&(reference.length<4||!/^[A-Z0-9._:/-]+$/.test(reference)))throw failure(400,'Verified bank reference required');
        const result=await changeState(blob,state=>{
          const r=state.receipts[b.id];if(!r)throw failure(404,'Receipt not available');
          if(b.decision==='approve'&&r.status==='approved'&&r.reference===reference)return {receipt:receiptInfo(b.id,r,true),entry:{id:b.id,...state.finance[b.id]}};
          if(r.status!=='pending'&&!(b.decision==='reject'&&r.status==='uploading'))throw failure(409,'Receipt changed; refresh first');
          if(b.decision==='approve'){
            if(Object.entries(state.receipts).some(([id,x])=>id!==b.id&&x.reference===reference&&['approved','reversed'].includes(x.status)))throw failure(409,'Bank reference already used');
            if(state.finance[b.id]||Object.keys(state.finance).length>=2000)throw failure(409,'Finance entry limit reached');
            const entry={label:'Wedding gift - '+r.name,type:'gift',currency:r.currency,amount:r.amount,createdAt:new Date().toISOString(),receiptId:b.id};
            state.finance[b.id]=entry;r.status='approved';r.reference=reference;r.reviewedAt=entry.createdAt;r.reviewNote='';
            return {receipt:receiptInfo(b.id,r,true),entry:{id:b.id,...entry}};
          }
          r.status='rejected';r.reviewedAt=new Date().toISOString();r.reviewNote=clean(b.note,200);
          return {receipt:receiptInfo(b.id,r,true)};
        });
        return res.status(200).json(result);
      }
      if(action==='adminReceiptReverse'){
        if(!validId(b.id)||b.confirmed!==true||!clean(b.note,200))throw failure(400,'Invalid receipt reversal');
        const receipt=await changeState(blob,state=>{
          const r=state.receipts[b.id];if(!r)throw failure(404,'Receipt not available');
          if(r.status==='reversed')return receiptInfo(b.id,r,true);
          if(r.status!=='approved'||state.finance[b.id]?.receiptId!==b.id)throw failure(409,'Receipt changed; refresh first');
          delete state.finance[b.id];r.status='reversed';r.reviewedAt=new Date().toISOString();r.reviewNote=clean(b.note,200);
          return receiptInfo(b.id,r,true);
        });
        return res.status(200).json({receipt,removed:b.id});
      }
      if(action==='adminQR'){
        const {state}=await readState(blob);
        if(!state.guests[b.token])throw failure(404,'Invitation not found');
        const url='https://royal-khmer-wedding.vercel.app/?i='+b.token;
        return res.status(200).json({image:await makeQR(url)});
      }
      if(action==='adminCreate'){
        const name=clean(b.name,100),maxGuests=Number(b.maxGuests);
        if(!name||!Number.isInteger(maxGuests)||maxGuests<1||maxGuests>10)throw failure(400,'Name and guest limit (1–10) are required');
        const token=crypto.randomBytes(24).toString('hex'),record=newGuest({name,maxGuests,category:b.category,gender:b.gender});
        await changeState(blob,state=>{if(Object.keys(state.guests).length>=1000)throw failure(409,'Guest limit reached');if(state.guests[token])throw failure(409,'Please retry link creation');state.guests[token]=record});
        return res.status(201).json({guest:{token,...record}});
      }

      if(action==='adminImport'){
        if(!Array.isArray(b.rows)||b.rows.length<1||b.rows.length>100)throw failure(400,'Import must contain 1–100 guests');
        const records=b.rows.map(row=>({token:crypto.randomBytes(24).toString('hex'),record:newGuest(row)}));
        const result=await changeState(blob,state=>{
          // All-or-nothing import. Reject duplicate names to avoid creating duplicate invitations after a retry.
          const seen=new Set(Object.values(state.guests).map(r=>r.name.normalize('NFC').toLowerCase()));
          if(Object.keys(state.guests).length+records.length>1000)throw failure(409,'Guest limit reached');
          for(const {record} of records){const name=record.name.normalize('NFC').toLowerCase();if(seen.has(name))throw failure(409,'Duplicate guest name');seen.add(name)}
          for(const {token,record} of records){if(state.guests[token])throw failure(409,'Please retry link creation');state.guests[token]=record}
          return records.map(({token,record})=>adminRecord(token,record));
        });
        return res.status(201).json({guests:result});
      }
      if(action==='adminEdit'){
        const details=party(b),tableId=typeof b.tableId==='string'?b.tableId:'';
        const guest=await changeState(blob,state=>{
          const r=state.guests[b.token];if(!r)throw failure(404,'Invitation not found');
          if(details.maxGuests<Math.max(r.count||0,r.arrived||0))throw failure(409,'Guest limit below confirmed or arrived count');
          checkTable(state,tableId,details.maxGuests,b.token);
          if(b.gender===undefined)details.gender=r.gender;
          if(b.category===undefined)details.category=r.category;
          Object.assign(r,details,{tableId});return adminRecord(b.token,r);
        });
        return res.status(200).json({guest});
      }
      if(action==='adminTable'){
        const id=b.id||crypto.randomBytes(12).toString('hex');
        if(!validId(id))throw failure(400,'Invalid table');
        if(b.remove===true){
          await changeState(blob,state=>{if(reserved(state,id)>0)throw failure(409,'Table still has assigned guests');delete state.tables[id]});
          return res.status(200).json({removed:id});
        }
        const name=clean(b.name,40),capacity=Number(b.capacity);
        if(!name||!Number.isInteger(capacity)||capacity<1||capacity>30)throw failure(400,'Invalid table');
        const table=await changeState(blob,state=>{
          if(b.id&&!state.tables[id])throw failure(404,'Table not found');
          if(!state.tables[id]&&Object.keys(state.tables).length>=100)throw failure(409,'Table limit reached');
          if(Object.entries(state.tables).some(([k,r])=>k!==id&&r.name.normalize('NFC').toLowerCase()===name.normalize('NFC').toLowerCase()))throw failure(409,'Duplicate table name');
          if(reserved(state,id)>capacity)throw failure(409,'Not enough seats at this table');
          state.tables[id]={name,capacity};return {id,name,capacity};
        });
        return res.status(200).json({table});
      }
      if(action==='adminCheckIn'){
        const count=Number(b.arrived);
        if(!Number.isInteger(count)||count<0||count>10)throw failure(400,'Invalid arrival count');
        const guest=await changeState(blob,state=>{
          const r=state.guests[b.token];if(!r)throw failure(404,'Invitation not found');
          if(count>r.maxGuests)throw failure(400,'Guest limit exceeded');
          if(count<r.arrived&&b.correct!==true)throw failure(409,'Arrival correction requires confirmation');
          if(count!==r.arrived){r.arrived=count;r.checkedInAt=count?new Date().toISOString():null}
          return adminRecord(b.token,r);
        });
        return res.status(200).json({guest});
      }
      if(action==='adminWishMeta'){
        if(typeof b.wish!=='string'||typeof b.read!=='boolean'||typeof b.favorite!=='boolean')throw failure(400,'Invalid wish update');
        const guest=await changeState(blob,state=>{
          const r=state.guests[b.token];if(!r||!r.wish)throw failure(404,'Invitation not found');
          if(r.wish!==b.wish||(r.wishAt||null)!==(b.wishAt||null))throw failure(409,'Wish changed; refresh first');
          r.wishRead=b.read;r.wishFavorite=b.favorite;return adminRecord(b.token,r);
        });
        return res.status(200).json({guest});
      }
      if(action==='adminBudget'){
        if(!currencies.every(c=>safeMoney(b[c])))throw failure(400,'Invalid budget');
        const budget={USD:b.USD,KHR:b.KHR};await changeState(blob,state=>{state.budget=budget});
        return res.status(200).json({budget});
      }
      if(action==='adminFinance'){
        if(b.remove===true){
          if(!validId(b.id))throw failure(400,'Invalid finance entry');
          await changeState(blob,state=>{if(state.finance[b.id]?.receiptId)throw failure(409,'Reverse verified receipt instead');delete state.finance[b.id]});
          return res.status(200).json({removed:b.id});
        }
        const label=clean(b.label,120),type=b.type,currency=b.currency,amount=b.amount;
        if(!label||!['expense','gift'].includes(type)||!currencies.includes(currency)||!safeMoney(amount)||amount===0)throw failure(400,'Invalid finance entry');
        const id=crypto.randomBytes(12).toString('hex'),entry={label,type,currency,amount,createdAt:new Date().toISOString()};
        await changeState(blob,state=>{if(Object.keys(state.finance).length>=2000)throw failure(409,'Finance entry limit reached');state.finance[id]=entry});
        return res.status(201).json({entry:{id,...entry}});
      }
      if(action==='adminDelete'){
        const removed=await changeState(blob,state=>{const ids=photosFor(state,b.token,true).map(p=>p.id);for(const id of ids)delete state.guestPhotos[id];delete state.guests[b.token];return ids});
        const cleaned=await Promise.all(removed.map(id=>deletePhotoBlob(blob,id,env)));
        return res.status(200).json({ok:true,storageDeleted:cleaned.every(Boolean)});
      }
      if(action==='adminSettings'){
        if(typeof b.announcement!=='string'||typeof b.rsvpOpen!=='boolean'||typeof b.wishOpen!=='boolean'||!['auto','on','off'].includes(b.albumMode))throw failure(400,'Invalid settings');
        if(b.thankYouMode!==undefined&&!['off','auto','on'].includes(b.thankYouMode))throw failure(400,'Invalid thank-you setting');
        const saved=await changeState(blob,state=>{
          const settings={announcement:clean(b.announcement,400),rsvpOpen:b.rsvpOpen,wishOpen:b.wishOpen,albumMode:b.albumMode,thankYouMode:b.thankYouMode??state.settings.thankYouMode};
          state.settings=settings;return {settings,receiptsOpen:state.receiptsOpen};
        });
        const {state:p}=await readPaymentConfig(blob);
        return res.status(200).json({settings:publicSettings(saved.settings,p.payment,{...saved,...p})});
      }
      if(action==='guest'){
        const {state}=await readState(blob),record=state.guests[b.token];
        if(!record)throw failure(404,'Invitation not found');
        const visible=await stateWithPayments(blob,state);
        return res.status(200).json({guest:publicGuest(record,state),settings:publicSettings(visible.settings,visible.payment,visible)});
      }
      let value,count=0;
      if(action==='rsvp'){
        value=b.answer;count=Number(b.count);
        if(!['yes','no'].includes(value)||!Number.isInteger(count)||(value==='yes'&&(count<1||count>10))||(value==='no'&&count!==0))throw failure(400,'Invalid attendance response');
      }else{value=clean(b.message,500);if(!value)throw failure(400,'A wish is required')}
      const guest=await changeState(blob,state=>{
        const record=state.guests[b.token];if(!record)throw failure(404,'Invitation not found');
        if(action==='rsvp'){
          if(!state.settings.rsvpOpen)throw failure(403,'RSVP is closed');
          if(count>record.maxGuests)throw failure(400,'Guest limit exceeded');
          record.rsvp=value;record.count=count;
        }else{
          if(!state.settings.wishOpen)throw failure(403,'Online wishes are closed');
          if(record.wish!==value){record.wish=value;record.wishAt=new Date().toISOString();record.wishRead=false;record.wishFavorite=false}
        }
        record.updatedAt=new Date().toISOString();
        return publicGuest(record,state);
      });
      return res.status(200).json({guest});
    }catch(error){if(error.status)return res.status(error.status).json({error:error.message});console.error('Wedding service storage or QR operation failed');return res.status(503).json({error:'Online service unavailable. Please try again later'})}
  };
}
module.exports=createHandler();
module.exports.createHandler=createHandler;
