'use strict';
const crypto = require('node:crypto');
const ALPHABET='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const HEX64=/^[a-f0-9]{64}$/;
const ISSUER='Finanzas Verdes';
const ENROLL_MS=10*60*1000;
function key(secret,purpose){
  if(typeof secret!=='string'||Buffer.byteLength(secret,'utf8')<32)throw Error('MFA key unavailable');
  return crypto.createHmac('sha256',secret).update('FVE:MFA:v1\0'+purpose).digest();
}
function base32(bytes){
  let acc=0,bits=0,out='';
  for(const byte of bytes){acc=(acc<<8)|byte;bits+=8;while(bits>=5){bits-=5;out+=ALPHABET[(acc>>>bits)&31];}}
  if(bits)out+=ALPHABET[(acc<<(5-bits))&31];return out;
}
function hotp(bytes,step,digits=6){
  if(!Number.isSafeInteger(step)||step<0)throw Error('Invalid counter');
  const b=Buffer.alloc(8);b.writeBigUInt64BE(BigInt(step));
  const hash=crypto.createHmac('sha1',bytes).update(b).digest();
  const n=hash.readUInt32BE(hash[hash.length-1]&15)&0x7fffffff;
  return String(n%(10**digits)).padStart(digits,'0');
}
function equal(a,b){return typeof a==='string'&&typeof b==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));}
function acceptedStep(bytes,code,last,now=Date.now()){
  if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
  const current=Math.floor(now/30000);let found=null;
  for(const s of [current-1,current,current+1])if(s>=0&&s>last&&equal(hotp(bytes,s),code))found=s;
  return found;
}
function seal(secret,purpose,id,value){
  const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(secret,purpose),nonce);
  cipher.setAAD(Buffer.from(`FVE:MFA:v1:${purpose}:${id}`));
  const enc=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()]);
  return ['v1',nonce.toString('base64url'),enc.toString('base64url'),cipher.getAuthTag().toString('base64url')].join('.');
}
function open(secret,purpose,id,raw){
  if(typeof raw!=='string'||raw.length>4096)throw Error('Invalid MFA envelope');
  const [v,n,c,t,...rest]=raw.split('.');
  if(v!=='v1'||rest.length||![n,c,t].every(x=>typeof x==='string'&&/^[A-Za-z0-9_-]+$/.test(x)))throw Error('Invalid MFA envelope');
  const nonce=Buffer.from(n,'base64url'),tag=Buffer.from(t,'base64url');
  if(nonce.length!==12||tag.length!==16)throw Error('Invalid MFA envelope');
  const d=crypto.createDecipheriv('aes-256-gcm',key(secret,purpose),nonce);d.setAAD(Buffer.from(`FVE:MFA:v1:${purpose}:${id}`));d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(Buffer.from(c,'base64url')),d.final()]).toString('utf8'));
}
function recoveryHash(secret,id,code){return crypto.createHmac('sha256',key(secret,'recovery')).update(String(id)+'\0'+code).digest('hex');}
function normalizeRecovery(code){
  if(typeof code!=='string')return null;
  const c=code.trim().toLowerCase();
  if(!/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{8}){3})$/.test(c))return null;
  return c.replace(/-/g,'');
}
function privileged(role){return ['administrador','super administrador'].includes(String(role||'').trim().toLowerCase());}
function stateOf(row){
  if(!row)return {epoch:0,enabled:false,sealed_secret:null,last_step:null,recovery_hashes:[]};
  const epoch=Number(row.epoch),last=row.last_step===null?null:Number(row.last_step);
  if(!Number.isSafeInteger(epoch)||epoch<=0||typeof row.enabled!=='boolean'||!Array.isArray(row.recovery_hashes)||
      row.recovery_hashes.length>10||row.recovery_hashes.some(x=>typeof x!=='string'||!HEX64.test(x))||
      new Set(row.recovery_hashes).size!==row.recovery_hashes.length||
      (row.enabled?(typeof row.sealed_secret!=='string'||!row.sealed_secret||!Number.isSafeInteger(last)||last<0):
        (row.sealed_secret!==null||last!==null||row.recovery_hashes.length!==0)))throw Error('Invalid MFA state');
  return {...row,epoch,last_step:last};
}
async function readState(db,id){const {rows:[r]}=await db.query('SELECT epoch,enabled,sealed_secret,last_step,recovery_hashes FROM public.usuario_mfa WHERE id_usuario=$1',[id]);return stateOf(r);}
function sessionMatches(claims,state){
  const epoch=claims.mfa_epoch===undefined?0:claims.mfa_epoch;
  return Number.isSafeInteger(epoch)&&epoch===state.epoch&&(!state.enabled||claims.mfa_verified===true);
}
function setup(secret,id,version,sid,state,email,now=Date.now()){
  if(state.enabled)throw Error('Already enabled');
  const raw=crypto.randomBytes(20),codes=Array.from({length:10},()=>crypto.randomBytes(16).toString('hex'));
  const payload={v:1,version,sid,epoch:state.epoch,expires:now+ENROLL_MS,seed:raw.toString('hex'),hashes:codes.map(c=>recoveryHash(secret,id,c))};
  const ticket=seal(secret,'enrollment',id,payload),seed=base32(raw);
  const label=encodeURIComponent(ISSUER)+':'+encodeURIComponent(String(email));
  const uri=`otpauth://totp/${label}?secret=${seed}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=30`;
  return {ticket,secret:seed,uri,codes:codes.map(c=>c.toUpperCase().match(/.{8}/g).join('-')),expires_in:ENROLL_MS/1000};
}
function enrollment(secret,id,version,sid,state,ticket,code,now=Date.now()){
  if(state.enabled)return null;
  let p;try{p=open(secret,'enrollment',id,ticket);}catch(_){return null;}
  if(p?.v!==1||p.version!==version||p.sid!==sid||p.epoch!==state.epoch||!Number.isSafeInteger(p.expires)||p.expires<=now||p.expires>now+ENROLL_MS||
    typeof p.seed!=='string'||!/^[a-f0-9]{40}$/.test(p.seed)||!Array.isArray(p.hashes)||p.hashes.length!==10||p.hashes.some(x=>!HEX64.test(x))||new Set(p.hashes).size!==10)return null;
  const step=acceptedStep(Buffer.from(p.seed,'hex'),code,-1,now);if(step===null)return null;
  return {epoch:state.epoch+1,sealed:seal(secret,'seed',id,{seed:p.seed}),step,hashes:p.hashes};
}
async function consume(db,secret,id,state,code,now=Date.now()){
  if(!state.enabled)throw Error('MFA not enabled');
  const normalized=normalizeRecovery(code);let method=null,step=state.last_step,hashes=state.recovery_hashes;
  if(normalized){
    const h=recoveryHash(secret,id,normalized);const index=hashes.findIndex(x=>equal(x,h));
    if(index>=0){hashes=hashes.filter((_,i)=>i!==index);method='recovery';}
  }else{
    const p=open(secret,'seed',id,state.sealed_secret);
    if(typeof p?.seed!=='string'||!/^[a-f0-9]{40}$/.test(p.seed))throw Error('Invalid stored MFA seed');
    const s=acceptedStep(Buffer.from(p.seed,'hex'),code,state.last_step,now);
    if(s!==null){step=s;method='totp';}
  }
  if(!method)return null;
  const r=await db.query(`UPDATE public.usuario_mfa SET last_step=$3,recovery_hashes=$4::text[]
    WHERE id_usuario=$1 AND epoch=$2 AND enabled=TRUE`,[id,state.epoch,step,hashes]);
  if(r.rowCount!==1)throw Error('MFA state changed');return method;
}
async function activate(db,id,previous,next){
  const r=await db.query(`INSERT INTO public.usuario_mfa(id_usuario,epoch,enabled,sealed_secret,last_step,recovery_hashes)
    VALUES($1,$2,TRUE,$3,$4,$5::text[]) ON CONFLICT(id_usuario) DO UPDATE SET
      epoch=EXCLUDED.epoch,enabled=TRUE,sealed_secret=EXCLUDED.sealed_secret,last_step=EXCLUDED.last_step,recovery_hashes=EXCLUDED.recovery_hashes
    WHERE usuario_mfa.epoch=$6 AND usuario_mfa.enabled=FALSE`,[id,next.epoch,next.sealed,next.step,next.hashes,previous.epoch]);
  if(r.rowCount!==1)throw Error('MFA state changed');
}
async function disable(db,id,state){
  const r=await db.query(`UPDATE public.usuario_mfa SET epoch=epoch+1,enabled=FALSE,sealed_secret=NULL,last_step=NULL,recovery_hashes=ARRAY[]::text[]
    WHERE id_usuario=$1 AND epoch=$2 AND enabled=TRUE`,[id,state.epoch]);
  if(r.rowCount!==1)throw Error('MFA state changed');
}
async function audit(db,id,action,method){
  if(!['MFA_ACTIVADO','MFA_DESACTIVADO'].includes(action))throw Error('Invalid MFA audit');
  await db.query(`INSERT INTO public.audit_log(id_usuario_actor,accion,entidad,id_entidad,datos_nuevos,created_at)
    VALUES($1,$2,'mfa_auth_v1',$1,$3::jsonb,clock_timestamp()::timestamp)`,[id,action,JSON.stringify({method})]);
}
module.exports={base32,hotp,acceptedStep,seal,open,recoveryHash,normalizeRecovery,privileged,stateOf,readState,sessionMatches,setup,enrollment,consume,activate,disable,audit,key};
