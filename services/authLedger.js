'use strict';
const crypto = require('node:crypto');
const ENTITY = 'sesion_auth_v2';
const EVENTS = Object.freeze({LOGIN:'LOGIN_EXITOSO',RENEW:'RENOVACION_EXITOSA',FAIL:'LOGIN_FALLIDO',CLOSE:'CERRAR_SESION'});
const LIMITS = Object.freeze({account5:5, account30:10, account120:20, source5:60});
function key(secret, domain, value) {
  if (typeof secret !== 'string' || !secret.length) throw new Error('Secret not configured');
  return crypto.createHmac('sha256',secret).update('FVE:auth:v2:'+domain+'\0'+value).digest('hex');
}
function tokenKey(secret, raw) {
  const parts=raw.split('.');
  if(parts.length!==3) throw new Error('Invalid token');
  return key(secret,'token',parts[0]+'.'+parts[1]+'.'+Buffer.from(parts[2],'base64url').toString('base64url'));
}
function sessionRef(secret, raw, claims) {
  const token=tokenKey(secret,raw);
  const legacy=claims.sid===undefined;
  if(!legacy && (typeof claims.sid!=='string'||!/^[a-f0-9]{64}$/.test(claims.sid))) throw new Error('Invalid session');
  const sid=legacy?key(secret,'legacy',token):claims.sid;
  return {sid,session:key(secret,'session',sid),token,legacy};
}
function newSid(){return crypto.randomBytes(32).toString('hex');}
function attemptKeys(secret,email,req){
  // The socket peer is authoritative until the deployment's proxy chain is verified.
  const source=String(req.socket?.remoteAddress||'unknown').toLowerCase().replace(/^::ffff:/,'');
  return {cuenta:key(secret,'account',email.trim().toLowerCase()),origen:key(secret,'source',source)};
}
async function transaction(pool, fn){
  const c=await pool.connect();
  try{
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query("SET LOCAL statement_timeout = '15s'");
    const result=await fn(c);
    await c.query('COMMIT');return result;
  }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}
  finally{c.release();}
}
async function lockAttempts(db,keys){
  for(const value of [keys.cuenta,keys.origen].sort()){
    const b=Buffer.from(value,'hex');
    await db.query('SELECT pg_advisory_xact_lock($1::int,$2::int)',[b.readInt32BE(0),b.readInt32BE(4)]);
  }
}
async function attemptCounts(db,keys){
  const {rows:[r]}=await db.query(`WITH last_success AS (
    SELECT COALESCE(MAX(id_audit),0) AS id FROM public.audit_log
    WHERE entidad=$1 AND accion IN ('LOGIN_EXITOSO','RENOVACION_EXITOSA')
      AND created_at >= clock_timestamp()::timestamp - interval '2 hours'
      AND datos_nuevos->>'cuenta'=$2
  ) SELECT
    count(*) FILTER (WHERE datos_nuevos->>'cuenta'=$2 AND id_audit>(SELECT id FROM last_success)
      AND created_at >= clock_timestamp()::timestamp - interval '5 minutes')::int AS "account5",
    count(*) FILTER (WHERE datos_nuevos->>'cuenta'=$2 AND id_audit>(SELECT id FROM last_success)
      AND created_at >= clock_timestamp()::timestamp - interval '30 minutes')::int AS "account30",
    count(*) FILTER (WHERE datos_nuevos->>'cuenta'=$2 AND id_audit>(SELECT id FROM last_success))::int AS "account120",
    count(*) FILTER (WHERE datos_nuevos->>'origen'=$3
      AND created_at >= clock_timestamp()::timestamp - interval '5 minutes')::int AS "source5"
  FROM public.audit_log WHERE entidad=$1 AND accion='LOGIN_FALLIDO'
    AND created_at >= clock_timestamp()::timestamp - interval '2 hours'`,[ENTITY,keys.cuenta,keys.origen]);
  if(!r||Object.keys(LIMITS).some(k=>!Number.isSafeInteger(r[k])||r[k]<0))throw new Error('Invalid attempt counts');
  return r;
}
function blocked(counts){return Object.keys(LIMITS).some(k=>counts[k]>=LIMITS[k]);}
async function writeEvent(db,event,userId,actorId,data){
  if(!Object.values(EVENTS).includes(event))throw new Error('Invalid auth event');
  await db.query(`INSERT INTO public.audit_log
    (id_usuario_actor,accion,entidad,id_entidad,datos_nuevos,created_at)
    VALUES ($1,$2,$3,$4,$5::jsonb,clock_timestamp()::timestamp)`,[actorId,event,ENTITY,userId,JSON.stringify(data)]);
}
async function readSession(db,id,ref){
  const {rows:[row]}=await db.query(`SELECT accion,datos_nuevos->>'token' AS token
    FROM public.audit_log WHERE entidad=$1 AND id_entidad=$2
    AND accion IN ('LOGIN_EXITOSO','RENOVACION_EXITOSA','CERRAR_SESION')
    AND datos_nuevos->>'sesion'=$3 ORDER BY id_audit DESC LIMIT 1`,[ENTITY,id,ref.session]);
  if(!row)return ref.legacy?'legacy':'revoked';
  if(row.accion===EVENTS.CLOSE)return 'revoked';
  if(row.accion!==EVENTS.LOGIN&&row.accion!==EVENTS.RENEW)return 'revoked';
  return row.token===ref.token?'current':'replaced';
}
module.exports={EVENTS,LIMITS,sessionRef,newSid,attemptKeys,transaction,lockAttempts,attemptCounts,blocked,writeEvent,readSession};
