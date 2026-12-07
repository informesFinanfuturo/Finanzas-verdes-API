'use strict';
const pool=require('../db');
const bcrypt=require('bcrypt');
const ledger=require('../services/authLedger');
const mfa=require('../services/mfa');
function fail(res,status,error,code){return res.status(status).json({error,...(code?{code}:{})});}
function privateResponse(res){res.set('Cache-Control','private, no-store');}
async function status(req,res){
  privateResponse(res);
  try{
    const state=await mfa.readState(pool,req.user.id_usuario);
    let keyReady=false;try{mfa.key(process.env.JWT_SECRET,'seed');keyReady=true;}catch(_){}
    return res.json({eligible:mfa.privileged(req.user.nombre_rol),enabled:state.enabled,recovery_remaining:state.recovery_hashes.length,setup_available:keyReady});
  }catch(e){console.error('Estado MFA:',e?.code||e?.name||'Error');return fail(res,503,'No fue posible consultar la verificación en dos pasos.');}
}
async function change(req,res,operation){
  privateResponse(res);
  const password=req.body?.password;
  if(typeof password!=='string'||!password||password.length>4096)return fail(res,400,'Ingresa la contraseña actual.');
  const id=Number(req.user?.id_usuario);
  const header=/^Bearer\s+(\S+)$/i.exec(String(req.headers?.authorization||''));
  if(!header||!Number.isSafeInteger(id)||id<=0)return fail(res,401,'Sesión no válida.','AUTH_TOKEN_INVALID');
  try{
    const secret=process.env.JWT_SECRET;
    // Management of the pilot is allowed only in the local DEMO database.
    const outcome=await ledger.transaction(pool,async c=>{
      const {rows:[env]}=await c.query('SELECT current_database() AS db,host(inet_server_addr()) AS host');
      if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress)||env?.db!=='finanzas_verdes_demo'||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(env.host)||String(process.env.NODE_ENV||'').toLowerCase()==='production')return {kind:'scope'};
      const {rows:[initial]}=await c.query('SELECT email FROM public.usuario WHERE id_usuario=$1',[id]);
      if(!initial)return {kind:'revoked'};
      const keys=ledger.attemptKeys(secret,initial.email,req);
      // Same lock order as login: account/source advisory locks, then user row.
      await ledger.lockAttempts(c,keys);
      if(ledger.blocked(await ledger.attemptCounts(c,keys)))return {kind:'limited'};
      const {rows:[u]}=await c.query(`SELECT u.id_usuario,u.email,u.password_hash,u.token_version,u.must_change_password,r.id_rol,r.nombre_rol
        FROM public.usuario u JOIN public.rol r ON r.id_rol=u.id_rol
        WHERE u.id_usuario=$1 AND u.estado='activo' AND u.estado_acceso='activo' AND r.estado='activo'
        AND (u.locked_until IS NULL OR u.locked_until<=NOW()) FOR UPDATE OF u`,[id]);
      if(!u||u.email!==initial.email||Number(u.id_rol)!==Number(req.user.id_rol)||Number(u.token_version)!==Number(req.user.token_version??0)||u.must_change_password||req.user.exp<=Math.floor(Date.now()/1000))return {kind:'revoked'};
      const state=await mfa.readState(c,id);
      if(!mfa.sessionMatches(req.user,state))return {kind:'revoked'};
      const ref=ledger.sessionRef(secret,header[1],req.user);
      if(!['current','legacy'].includes(await ledger.readSession(c,id,ref)))return {kind:'revoked'};
      if(operation!=='disable'&&!mfa.privileged(u.nombre_rol))return {kind:'forbidden'};
      if(!(await bcrypt.compare(password,u.password_hash))){
        await ledger.writeEvent(c,ledger.EVENTS.FAIL,id,null,{...keys,mfa:'management_failed'});return {kind:'invalid'};
      }
      if(operation==='start'){
        if(state.enabled)return {kind:'already'};
        return {kind:'setup',data:mfa.setup(secret,id,Number(u.token_version),ref.sid,state,u.email)};
      }
      if(operation==='confirm'){
        if(state.enabled)return {kind:'already'};
        if(req.body?.codes_saved!==true)return {kind:'save_codes'};
        const next=mfa.enrollment(secret,id,Number(u.token_version),ref.sid,state,req.body?.ticket,req.body?.mfa_code);
        if(!next){await ledger.writeEvent(c,ledger.EVENTS.FAIL,id,null,{...keys,mfa:'management_failed'});return {kind:'invalid'};}
        await mfa.activate(c,id,state,next);await mfa.audit(c,id,'MFA_ACTIVADO','totp');return {kind:'changed',enabled:true};
      }
      if(!state.enabled)return {kind:'not_enabled'};
      const method=await mfa.consume(c,secret,id,state,req.body?.mfa_code);
      if(!method){await ledger.writeEvent(c,ledger.EVENTS.FAIL,id,null,{...keys,mfa:'management_failed'});return {kind:'invalid'};}
      await mfa.disable(c,id,state);await mfa.audit(c,id,'MFA_DESACTIVADO',method);return {kind:'changed',enabled:false};
    });
    switch(outcome.kind){
      case 'setup': return res.json(outcome.data);
      case 'changed': return res.json({enabled:outcome.enabled,sign_in_again:true});
      case 'limited': return fail(res,429,'Demasiados intentos. Intenta más tarde.');
      case 'revoked': return fail(res,401,'La sesión dejó de estar vigente. Inicia sesión nuevamente.','AUTH_SESSION_REVOKED');
      case 'forbidden': return fail(res,403,'La activación está disponible para cuentas administrativas.');
      case 'scope': return fail(res,403,'La configuración está disponible solo en DEMO local.');
      case 'already': return fail(res,409,'La verificación en dos pasos ya está activada.');
      case 'not_enabled': return fail(res,409,'La verificación en dos pasos no está activada.');
      case 'save_codes': return fail(res,400,'Confirma que guardaste los códigos de recuperación.');
      default: return fail(res,400,'Contraseña o código no válido, usado o vencido.');
    }
  }catch(e){console.error('Configuracion MFA:',e?.code||e?.name||'Error');return fail(res,503,'No fue posible confirmar la operación. Consulta el estado al volver a iniciar sesión.');}
}
module.exports={status,start:(req,res)=>change(req,res,'start'),confirm:(req,res)=>change(req,res,'confirm'),disable:(req,res)=>change(req,res,'disable')};
