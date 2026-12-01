'use strict';
const crypto = require('node:crypto');
const STATE_PATH='wedding/v3/state.json';
const tokenPattern=/^[a-f0-9]{48}$/;
const DEFAULTS={announcement:'',rsvpOpen:true,wishOpen:true,albumMode:'auto'};
const clean=(v,max)=>typeof v==='string'?v.trim().slice(0,max):'';
const validToken=v=>typeof v==='string'&&tokenPattern.test(v);
function sameSecret(a,b){
  if(typeof a!=='string'||typeof b!=='string'||b.length<32||a.length>512)return false;
  const hash=v=>crypto.createHash('sha256').update(v).digest();
  return crypto.timingSafeEqual(hash(a),hash(b));
}
function failure(status,message){return Object.assign(new Error(message),{status});}
function emptyState(){return {version:1,guests:{},settings:{...DEFAULTS}}}
function publicSettings(settings){return {announcement:settings.announcement,rsvpOpen:settings.rsvpOpen,wishOpen:settings.wishOpen,albumMode:settings.albumMode}}
function publicGuest(r){return {name:r.name,maxGuests:r.maxGuests,rsvp:r.rsvp,count:r.count,wish:r.wish||''}}
function createHandler({loadBlob,makeQR,env=process.env}={}){
  loadBlob=loadBlob||(()=>import('@vercel/blob'));
  makeQR=makeQR||((url)=>require('qrcode').toDataURL(url,{width:360,margin:4,errorCorrectionLevel:'M'}));
  async function readState(blob){
    const result=await blob.get(STATE_PATH,{access:'private',useCache:false,token:env.BLOB_READ_WRITE_TOKEN});
    if(!result)return {state:emptyState(),etag:null};
    if(result.statusCode!==200||!result.stream||!result.blob?.etag)throw Error('Unable to read private state');
    const state=await new Response(result.stream).json();
    if(state.version!==1||!state.guests||typeof state.guests!=='object'||Array.isArray(state.guests)||!state.settings)throw Error('Invalid private state');
    return {state,etag:result.blob.etag};
  }
  async function changeState(blob,edit){
    for(let attempt=0;attempt<5;attempt++){
      const {state,etag}=await readState(blob);
      const result=edit(state);
      try{
        await blob.put(STATE_PATH,JSON.stringify(state),{access:'private',token:env.BLOB_READ_WRITE_TOKEN,contentType:'application/json',addRandomSuffix:false,allowOverwrite:!!etag,...(etag?{ifMatch:etag}:{})});
        return result;
      }catch(error){
        if(error?.name==='BlobPreconditionFailedError'||(blob.BlobPreconditionFailedError&&error instanceof blob.BlobPreconditionFailedError)){continue}
        // A different writer may have initialized the store after our initial read.
        if(!etag){const fresh=await readState(blob);if(fresh.etag)continue}
        throw error;
      }
    }
    throw failure(409,'Another response was saved at the same time. Please retry.');
  }
  return async function handler(req,res){
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    if(!['GET','POST'].includes(req.method)){res.setHeader('Allow','GET, POST');return res.status(405).json({error:'Method not allowed'})}
    const origin=req.headers.origin;
    if(origin&&origin!=='https://'+req.headers.host)return res.status(403).json({error:'Origin not allowed'});
    if(!env.BLOB_READ_WRITE_TOKEN||(env.WEDDING_ADMIN_KEY||'').length<32)return res.status(503).json({error:'Online wedding service is not configured'});
    let b=req.method==='GET'?{action:'settings'}:req.body;
    if(typeof b==='string'){if(b.length>16000)return res.status(413).json({error:'Request too large'});try{b=JSON.parse(b)}catch{return res.status(400).json({error:'Invalid request'})}}
    if(!b||typeof b!=='object'||Array.isArray(b)||JSON.stringify(b).length>16000)return res.status(400).json({error:'Invalid request'});
    const action=b.action;
    const admin=['adminList','adminCreate','adminDelete','adminSettings','adminQR'].includes(action);
    if(admin&&!sameSecret((req.headers.authorization||'').replace(/^Bearer /,''),env.WEDDING_ADMIN_KEY))return res.status(401).json({error:'Admin authentication required'});
    if(!admin&&!['settings','guest','rsvp','wish'].includes(action))return res.status(400).json({error:'Invalid action'});
    if(['guest','rsvp','wish','adminDelete','adminQR'].includes(action)&&!validToken(b.token))return res.status(400).json({error:'Invalid invitation'});
    try{
      const blob=await loadBlob();
      if(action==='settings'){const {state}=await readState(blob);return res.status(200).json({settings:publicSettings(state.settings)})}
      if(action==='adminList'){const {state}=await readState(blob);return res.status(200).json({guests:Object.entries(state.guests).map(([token,r])=>({token,...r})),settings:publicSettings(state.settings)})}
      if(action==='adminQR'){
        const {state}=await readState(blob);
        if(!state.guests[b.token])throw failure(404,'Invitation not found');
        const url='https://royal-khmer-wedding.vercel.app/?i='+b.token;
        return res.status(200).json({image:await makeQR(url)});
      }
      if(action==='adminCreate'){
        const name=clean(b.name,100),maxGuests=Number(b.maxGuests);
        if(!name||!Number.isInteger(maxGuests)||maxGuests<1||maxGuests>10)throw failure(400,'Name and guest limit (1–10) are required');
        const token=crypto.randomBytes(24).toString('hex'),record={name,maxGuests,rsvp:'pending',count:0,wish:'',createdAt:new Date().toISOString(),updatedAt:null};
        await changeState(blob,state=>{if(Object.keys(state.guests).length>=1000)throw failure(409,'Guest limit reached');if(state.guests[token])throw failure(409,'Please retry link creation');state.guests[token]=record});
        return res.status(201).json({guest:{token,...record}});
      }
      if(action==='adminDelete'){await changeState(blob,state=>{delete state.guests[b.token]});return res.status(200).json({ok:true})}
      if(action==='adminSettings'){
        if(typeof b.announcement!=='string'||typeof b.rsvpOpen!=='boolean'||typeof b.wishOpen!=='boolean'||!['auto','on','off'].includes(b.albumMode))throw failure(400,'Invalid settings');
        const settings={announcement:clean(b.announcement,400),rsvpOpen:b.rsvpOpen,wishOpen:b.wishOpen,albumMode:b.albumMode};
        await changeState(blob,state=>{state.settings=settings});
        return res.status(200).json({settings});
      }
      if(action==='guest'){
        const {state}=await readState(blob),record=state.guests[b.token];
        if(!record)throw failure(404,'Invitation not found');
        return res.status(200).json({guest:publicGuest(record),settings:publicSettings(state.settings)});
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
          record.wish=value;
        }
        record.updatedAt=new Date().toISOString();
        return publicGuest(record);
      });
      return res.status(200).json({guest});
    }catch(error){if(error.status)return res.status(error.status).json({error:error.message});console.error('Wedding service storage or QR operation failed');return res.status(503).json({error:'Online service unavailable. Please try again later'})}
  };
}
module.exports=createHandler();
module.exports.createHandler=createHandler;
