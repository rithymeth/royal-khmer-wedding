'use strict';
const crypto = require('node:crypto');
const KEY = 'royal-khmer-wedding:v2:guests';
const tokenPattern = /^[a-f0-9]{48}$/;
const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0,max) : '';
function sameSecret(a,b) {
  if (typeof a !== 'string' || typeof b !== 'string' || b.length < 32 || a.length > 512) return false;
  const digest = s => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(digest(a),digest(b));
}
async function redis(command) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  const response = await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(command),signal:AbortSignal.timeout(8000)});
  const result = await response.json();
  if(!response.ok || result.error) throw Error('Storage request failed');
  return result.result;
}
function publicGuest(record) {
  return {name:record.name,maxGuests:record.maxGuests,rsvp:record.rsvp,count:record.count,wish:record.wish||''};
}
const mutate = "local raw=redis.call('HGET',KEYS[1],ARGV[1]); if not raw then return '' end; local r=cjson.decode(raw); if ARGV[2]=='rsvp' then local n=tonumber(ARGV[4]); if not n or n<0 or n>r.maxGuests then return 'LIMIT' end; r.rsvp=ARGV[3]; r.count=n; else r.wish=ARGV[3] end; r.updatedAt=ARGV[5]; local out=cjson.encode(r); redis.call('HSET',KEYS[1],ARGV[1],out); return out";
module.exports = async function handler(req,res) {
  res.setHeader('Cache-Control','no-store, private');
  res.setHeader('X-Content-Type-Options','nosniff');
  if(req.method!=='POST') {res.setHeader('Allow','POST');return res.status(405).json({error:'Method not allowed'});}
  const origin=req.headers.origin;
  if(origin && origin!=='https://'+req.headers.host) return res.status(403).json({error:'Origin not allowed'});
  if(!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN || (process.env.WEDDING_ADMIN_KEY||'').length<32) return res.status(503).json({error:'Online wedding service is not configured'});
  let b=req.body;
  if(typeof b==='string'){if(b.length>16000)return res.status(413).json({error:'Request too large'});try{b=JSON.parse(b)}catch{return res.status(400).json({error:'Invalid request'})}}
  if(!b||typeof b!=='object'||Array.isArray(b)||JSON.stringify(b).length>16000)return res.status(400).json({error:'Invalid request'});
  const action=b.action;
  const admin=action==='adminList'||action==='adminCreate'||action==='adminDelete';
  if(admin&&!sameSecret((req.headers.authorization||'').replace(/^Bearer /,''),process.env.WEDDING_ADMIN_KEY))return res.status(401).json({error:'Admin authentication required'});
  if(!admin&&!['guest','rsvp','wish'].includes(action))return res.status(400).json({error:'Invalid action'});
  if(!admin&&!tokenPattern.test(b.token||''))return res.status(400).json({error:'Invalid invitation'});
  try{
    if(action==='adminList'){
      const raw=await redis(['HGETALL',KEY]);
      const entries=Array.isArray(raw)?Array.from({length:raw.length/2},(_,i)=>[raw[i*2],raw[i*2+1]]):Object.entries(raw||{});
      const guests=entries.map(([token,value])=>({token,...JSON.parse(value)}));
      return res.status(200).json({guests});
    }
    if(action==='adminCreate'){
      const name=clean(b.name,100),maxGuests=Number(b.maxGuests);
      if(!name||!Number.isInteger(maxGuests)||maxGuests<1||maxGuests>10)return res.status(400).json({error:'Name and guest limit (1–10) are required'});
      const token=crypto.randomBytes(24).toString('hex'),record={name,maxGuests,rsvp:'pending',count:0,wish:'',createdAt:new Date().toISOString(),updatedAt:null};
      const ok=await redis(['EVAL',"if redis.call('HLEN',KEYS[1])>=1000 then return 0 end; return redis.call('HSETNX',KEYS[1],ARGV[1],ARGV[2])",1,KEY,token,JSON.stringify(record)]);
      if(!ok)return res.status(409).json({error:'Guest limit reached; no guest created'});
      return res.status(201).json({guest:{token,...record}});
    }
    if(action==='adminDelete'){
      if(!tokenPattern.test(b.token||''))return res.status(400).json({error:'Invalid invitation'});
      await redis(['HDEL',KEY,b.token]);
      return res.status(200).json({ok:true});
    }
    if(action==='guest'){
      const raw=await redis(['HGET',KEY,b.token]);
      return raw?res.status(200).json({guest:publicGuest(JSON.parse(raw))}):res.status(404).json({error:'Invitation not found'});
    }
    let value,count=0;
    if(action==='rsvp'){
      value=b.answer;count=Number(b.count);
      if(!['yes','no'].includes(value)||!Number.isInteger(count)||(value==='yes'&&(count<1||count>10))||(value==='no'&&count!==0))return res.status(400).json({error:'Invalid attendance response'});
    }else{
      value=clean(b.message,500);
      if(!value)return res.status(400).json({error:'A wish is required'});
    }
    // One RSVP and one wish per issued token; updates are atomic.
    const result=await redis(['EVAL',mutate,1,KEY,b.token,action,value,String(count),new Date().toISOString()]);
    if(!result)return res.status(404).json({error:'Invitation not found'});
    if(result==='LIMIT')return res.status(400).json({error:'Guest limit exceeded'});
    return res.status(200).json({guest:publicGuest(JSON.parse(result))});
  }catch(error){return res.status(503).json({error:'Online service unavailable. Please try again later'});}
};
