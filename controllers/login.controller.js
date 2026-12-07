'use strict';
const jwt = require('jsonwebtoken');
const pool = require('../db');
const bcrypt = require('bcrypt');
const { tokenSeconds } = require('../services/sessionPolicy');
const ledger = require('../services/authLedger');
const mfa = require('../services/mfa');
// Synthetic hash for a nonexistent account, not a credential of any real user.
const DUMMY_HASH='$2b$10$cazzep2k5fIhMp07ktT3mOnAAVvVTH3uaoOY.eiEpvFKGeq4MegRm';
function signedToken(header){
  const match=/^Bearer\s+(\S+)$/i.exec(String(header||''));
  if(!match)return null;
  try{
    const raw=match[1];
    const claims=jwt.verify(raw,process.env.JWT_SECRET,{algorithms:['HS256'],ignoreExpiration:true});
    const id=Number(claims?.id_usuario);
    if(!Number.isSafeInteger(id)||id<=0||!Number.isSafeInteger(claims.exp))return null;
    return {claims,id,ref:ledger.sessionRef(process.env.JWT_SECRET,raw,claims)};
  }catch(_){return null;}
}
function denied(res){return res.status(401).json({error:'Credenciales inválidas'});}
async function loginUser(req,res){
  const {email,password}=req.body||{};
  if(typeof email!=='string'||typeof password!=='string'||!email||!password||email.length>320||password.length>4096){
    return res.status(400).json({error:'Email y contraseña son obligatorios'});
  }
  try{
    const secret=process.env.JWT_SECRET;
    const keys=ledger.attemptKeys(secret,email,req);
    const renewal=req.headers?.authorization!==undefined;
    const previous=renewal?signedToken(req.headers.authorization):null;
    const ttl=await tokenSeconds(pool);
    const result=await ledger.transaction(pool,async c=>{
      await ledger.lockAttempts(c,keys);
      if(ledger.blocked(await ledger.attemptCounts(c,keys)))return {kind:'limited'};
      const {rows:[user]}=await c.query(`SELECT u.id_usuario,u.documento,u.nombre_usuario,u.email,u.telefono,
          u.password_hash,u.must_change_password,u.token_version,u.estado,r.id_rol,r.nombre_rol
        FROM public.usuario u JOIN public.rol r ON r.id_rol=u.id_rol
        WHERE u.email=$1 AND u.estado='activo' AND u.estado_acceso='activo'
          AND (u.locked_until IS NULL OR u.locked_until<=NOW()) AND r.estado='activo'
        FOR UPDATE OF u`,[email]);
      const correct=await bcrypt.compare(password,user?.password_hash||DUMMY_HASH);
      if(!user||!correct){
        await ledger.writeEvent(c,ledger.EVENTS.FAIL,user?.id_usuario??null,null,keys);
        return {kind:'denied'};
      }
      const factor=await mfa.readState(c,user.id_usuario);
      let sid=ledger.newSid();
      if(renewal){
        // The expired token proves only its signed identity, never permission to log in.
        // Credentials and current account/version must also match. A replacement may
        // be renewed again with the password after an interrupted network response.
        if(!previous||previous.id!==Number(user.id_usuario)||Number(previous.claims.id_rol)!==Number(user.id_rol)||
          Number(previous.claims.token_version??0)!==Number(user.token_version??0)||user.must_change_password||!mfa.sessionMatches(previous.claims,factor)){
          return {kind:'revoked'};
        }
        if(await ledger.readSession(c,user.id_usuario,previous.ref)==='revoked')return {kind:'revoked'};
        sid=previous.ref.sid;
      }
      let method=null;
      if(factor.enabled){
        const code=req.body?.mfa_code;
        if(code===undefined||code==='')return {kind:'mfa_required'};
        method=await mfa.consume(c,secret,user.id_usuario,factor,code);
        if(!method){await ledger.writeEvent(c,ledger.EVENTS.FAIL,user.id_usuario,null,{...keys,mfa:'failed'});return {kind:'mfa_invalid'};}
      }
      const token=jwt.sign({id_usuario:user.id_usuario,id_rol:user.id_rol,nombre_rol:user.nombre_rol,
        token_version: Number(user.token_version ?? 0),mfa_epoch:factor.epoch,mfa_verified:factor.enabled,sid},secret,{algorithm:'HS256',expiresIn:ttl,jwtid:ledger.newSid()});
      const ref=ledger.sessionRef(secret,token,{sid});
      await c.query('UPDATE public.usuario SET last_login_at=NOW() WHERE id_usuario=$1',[user.id_usuario]);
      await ledger.writeEvent(c,renewal?ledger.EVENTS.RENEW:ledger.EVENTS.LOGIN,user.id_usuario,user.id_usuario,
        {...keys,sesion:ref.session,token:ref.token,...(method?{mfa:method}:{})});
      return {kind:'ok',token,user,mfaEnabled:factor.enabled};
    });
    res.set('Cache-Control','no-store, private');
    if(result.kind==='limited')return res.status(429).json({error:'Demasiados intentos. Intenta más tarde.'});
    if(result.kind==='denied')return denied(res);
    if(result.kind==='mfa_required')return res.status(428).json({error:'Ingresa el código de tu aplicación de autenticación o un código de recuperación.',code:'MFA_REQUIRED'});
    if(result.kind==='mfa_invalid')return res.status(401).json({error:'Código no válido o ya utilizado. Espera un código nuevo.',code:'MFA_INVALID'});
    if(result.kind==='revoked')return res.status(401).json({error:'La sesión dejó de estar vigente. Inicia sesión nuevamente.',code:'AUTH_SESSION_REVOKED'});
    const {token,user,mfaEnabled}=result;
    const responseToken=req.fvWebCookie ? req.fvWebCookie.issue(token) : token;
    return res.status(200).json({message:'Login exitoso',token:responseToken,
      must_change_password: Boolean(user.must_change_password),user:{id_usuario:user.id_usuario,documento:user.documento,
        nombre_usuario:user.nombre_usuario,email:user.email,telefono:user.telefono,mfa_enabled:mfaEnabled,rol:{id_rol:user.id_rol,nombre_rol:user.nombre_rol}}});
  }catch(err){
    console.error('Error en loginUser (sin credenciales):',err?.code||err?.name||'Error');
    return res.status(503).json({error:'No fue posible iniciar sesión. Intenta nuevamente.'});
  }
}
async function logoutUser(req,res){
  const previous=signedToken(req.headers?.authorization);
  res.set('Cache-Control','no-store, private');
  if(!previous)return res.status(401).json({error:'Token inválido',code:'AUTH_TOKEN_INVALID'});
  try{
    await ledger.transaction(pool,async c=>{
      const {rows:[user]}=await c.query('SELECT id_usuario FROM public.usuario WHERE id_usuario=$1 FOR UPDATE',[previous.id]);
      if(!user)return;
      if(await ledger.readSession(c,previous.id,previous.ref)==='revoked')return;
      await ledger.writeEvent(c,ledger.EVENTS.CLOSE,previous.id,previous.id,{sesion:previous.ref.session});
    });
    req.fvWebCookie?.clear();
    return res.status(204).end();
  }catch(err){
    console.error('Error revocando sesión:',err?.code||err?.name||'Error');
    return res.status(503).json({error:'No se pudo confirmar el cierre de sesión'});
  }
}
module.exports={loginUser,logoutUser};
