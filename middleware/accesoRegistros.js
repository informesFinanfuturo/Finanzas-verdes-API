'use strict';
const {isAdministrator}=require('../services/adminPolicy');
const {accesoMipyme}=require('../services/accesoMipyme');
module.exports={crearGuardas,filtroCliente,id,actorValido};

function id(v){
  if(typeof v!=='number' && (typeof v!=='string'||!/^\d+$/.test(v)))return null;
  const n=Number(v);return Number.isSafeInteger(n)&&n>0&&n<=2147483647?n:null;
}
const rol=u=>String(u?.nombre_rol||'').trim().toLowerCase();
function actorValido(u){return id(u?.id_usuario)&&id(u?.id_rol)&&rol(u);}
function filtroCliente(u, position){
  if(!actorValido(u))throw Error('Usuario no autenticado');
  if(isAdministrator(u.nombre_rol))return {sql:'',args:[]};
  if(rol(u)==='cliente')return {sql:` AND u.id_usuario = $${position}`,args:[id(u.id_usuario)]};
  if(rol(u)!=='asesor')return {sql:' AND FALSE',args:[]};
  // The dashboard takes a user id, not a company id. Every linked company must be
  // authorized, otherwise the legacy aggregate could disclose a second company.
  const assigned=`EXISTS (SELECT 1 FROM public.asesor_mipyme am
    JOIN public.asesor a ON a.id_asesor=am.id_asesor
    WHERE am.id_mipyme=mu_scope.id_mipyme AND a.id_usuario=$${position} AND a.estado='activo')`;
  return {sql:` AND EXISTS (SELECT 1 FROM public.mipyme_usuario mu_scope WHERE mu_scope.id_usuario=u.id_usuario)
    AND NOT EXISTS (SELECT 1 FROM public.mipyme_usuario mu_scope
      LEFT JOIN public.mipyme m_scope ON m_scope.id_mipyme=mu_scope.id_mipyme
      WHERE mu_scope.id_usuario=u.id_usuario AND (m_scope.id_mipyme IS NULL OR m_scope.estado='eliminado' OR NOT ${assigned}))`,args:[id(u.id_usuario)]};
}
const SQL=Object.freeze({
  activo:'SELECT id_mipyme FROM public.activo WHERE id_activo=$1',
  consumo:'SELECT id_mipyme FROM public.consumo WHERE id_consumo=$1',
  plan:'SELECT id_mipyme FROM public.plan_trabajo WHERE id_plan_trabajo=$1',
  tarea:'SELECT p.id_mipyme FROM public.tarea t JOIN public.plan_trabajo p ON p.id_plan_trabajo=t.id_plan_trabajo WHERE t.id_tarea=$1',
});
const decision=(status,error)=>({status,error});
function crearGuardas(db, acceso=accesoMipyme){
  async function empresa(u,empresaId){
    if(!id(empresaId))return false;
    if(await acceso(db,id(empresaId),id(u.id_usuario)))return true;
    if(rol(u)!=='cliente')return false;
    const q=await db.query(`SELECT EXISTS (SELECT 1 FROM public.mipyme_usuario mu
      JOIN public.mipyme m ON m.id_mipyme=mu.id_mipyme
      WHERE mu.id_mipyme=$1 AND mu.id_usuario=$2 AND m.estado IS DISTINCT FROM 'eliminado') AS permitido`,[id(empresaId),id(u.id_usuario)]);
    return q.rows[0]?.permitido===true;
  }
  async function cliente(u,target){
    const f=filtroCliente(u,2);
    const q=await db.query(`SELECT u.id_usuario FROM public.usuario u JOIN public.rol r ON r.id_rol=u.id_rol
      WHERE u.id_usuario=$1 AND lower(r.nombre_rol)='cliente'${f.sql}`,[target,...f.args]);
    return q.rows.length===1;
  }
  async function registro(u,type,value){
    const n=id(value);if(!n)return decision(400,'Identificador invalido');
    if(type==='cliente')return await cliente(u,n)?null:decision(404,'Cliente no encontrado');
    if(type==='empresa')return await empresa(u,n)?null:decision(403,'Empresa no autorizada');
    const sql=SQL[type];if(!sql)throw Error('Tipo de registro no previsto');
    const q=await db.query(sql,[n]);
    if(q.rows.length!==1)return decision(404,'Registro no encontrado');
    return await empresa(u,q.rows[0].id_mipyme)?null:decision(403,'Registro no autorizado');
  }
  async function archivo(u,tipo,n){
    if(!id(n))return decision(400,'Identificador invalido');
    // A deletion affects the physical file and all of its links. Do not allow a
    // deletion through the wrong module or a shared file, even for an admin.
    const q=await db.query(`SELECT a.id_archivo,
      (SELECT count(*)::int FROM public.archivo_activo WHERE id_archivo=a.id_archivo) AS activos,
      (SELECT count(*)::int FROM public.consumo_archivo WHERE id_archivo=a.id_archivo) AS consumos,
      (SELECT count(*)::int FROM public.item_catalogo_archivo WHERE id_archivo=a.id_archivo) AS catalogo,
      (SELECT x.id_activo FROM public.archivo_activo x WHERE x.id_archivo=a.id_archivo LIMIT 1) AS id_activo,
      (SELECT x.id_consumo FROM public.consumo_archivo x WHERE x.id_archivo=a.id_archivo LIMIT 1) AS id_consumo
      FROM public.archivo a WHERE a.id_archivo=$1`,[id(n)]);
    if(q.rows.length!==1)return decision(404,'Archivo no encontrado');
    const x=q.rows[0];const key=tipo==='activo'?'activos':'consumos';
    if(x[key]!==1||x.activos+x.consumos+x.catalogo!==1)return decision(403,'Archivo no autorizado o con vinculacion multiple');
    return registro(u,tipo,tipo==='activo'?x.id_activo:x.id_consumo);
  }
  async function activoEliminable(u,n){
    const denied=await registro(u,'activo',n);if(denied)return denied;
    const q=await db.query(`SELECT EXISTS (SELECT 1 FROM public.archivo_activo aa WHERE aa.id_activo=$1 AND (
      (SELECT count(*) FROM public.archivo_activo x WHERE x.id_archivo=aa.id_archivo)>1
      OR EXISTS (SELECT 1 FROM public.consumo_archivo x WHERE x.id_archivo=aa.id_archivo)
      OR EXISTS (SELECT 1 FROM public.item_catalogo_archivo x WHERE x.id_archivo=aa.id_archivo))) AS compartido`,[id(n)]);
    return q.rows[0]?.compartido===false?null:decision(409,'El activo tiene archivos compartidos; requiere revision');
  }
  async function cita(u,n){
    if(!id(n))return decision(400,'Identificador invalido');
    const q=await db.query(`SELECT c.created_by,
      EXISTS (SELECT 1 FROM public.usuario_calendario uc WHERE uc.id_calendario=c.id_calendario AND uc.id_usuario=$2) AS participante,
      EXISTS (SELECT 1 FROM public.prospecto_calendario pc LEFT JOIN public.prospecto p ON p.id_prospecto=pc.id_prospecto WHERE pc.id_calendario=c.id_calendario AND p.id_asesor_usuario IS DISTINCT FROM $2) AS prospecto_ajeno,
      EXISTS (SELECT 1 FROM public.prospecto_calendario pc WHERE pc.id_calendario=c.id_calendario) AS prospecto
      FROM public.calendario c WHERE c.id_calendario=$1`,[id(n),id(u.id_usuario)]);
    if(q.rows.length!==1)return decision(404,'Calendario no encontrado');
    const x=q.rows[0];
    // Preserve the prospect-owner restriction already used by cancellation.
    if(x.prospecto)return x.prospecto_ajeno===false?null:decision(403,'Cita de otro asesor');
    if(isAdministrator(u.nombre_rol)||id(x.created_by)===id(u.id_usuario)||x.participante===true)return null;
    // For regular visits preserve the existing participant relationship and route permission.
    return decision(403,'Cita de otro responsable');
  }
  async function invitados(u,values){
    if(!Array.isArray(values)||values.some(v=>!id(v)))return decision(400,'Usuarios invalidos');
    if(isAdministrator(u.nombre_rol))return null;
    if(rol(u)!=='asesor' || !values.some(v=>id(v)===id(u.id_usuario)))return decision(403,'Cita no autorizada');
    for(const v of new Set(values.map(id))){
      if(v!==id(u.id_usuario)&&!await cliente(u,v))return decision(403,'Participante no autorizado');
    }
    return null;
  }
  function guard(check){return async(req,res,next)=>{
    if(!actorValido(req.user))return res.status(401).json({error:'Usuario no autenticado'});
    try{const fail=await check(req);if(fail)return res.status(fail.status).json({error:fail.error});}
    catch(err){console.error('Error comprobando acceso al registro',err?.code||'');return res.status(503).json({error:'No se pudo validar el acceso'});}
    return next();
  };}
  // Keep the existing controller data contract, but use the trusted actor for audit.
  function actor(req,res,next){if(!actorValido(req.user))return res.status(401).json({error:'Usuario no autenticado'});
    if(req.body&&typeof req.body==='object'&&!Array.isArray(req.body)){
      req.body.created_by=id(req.user.id_usuario);req.body.updated_by=id(req.user.id_usuario);
    }return next();}
  function listar(req,res,next){if(!actorValido(req.user))return res.status(401).json({error:'Usuario no autenticado'});return next();}
  // Upload and single invoice read used to have no named permission. Accept either
  // of the existing create/edit or singular/plural read permissions as appropriate.
  function unoDe(names){return async(req,res,next)=>{
    if(!actorValido(req.user))return res.status(401).json({error:'Usuario no autenticado'});
    if(isAdministrator(req.user.nombre_rol))return next();
    try{const q=await db.query(`SELECT p.nombre FROM public.permiso p JOIN public.permiso_rol pr ON pr.id_permiso=p.id_permiso WHERE pr.id_rol=$1 AND lower(p.estado)='activo' AND p.nombre=ANY($2::text[])`,[id(req.user.id_rol),names]);
      if(!q.rows.some(x=>names.includes(x.nombre)))return res.status(403).json({error:'No tiene permisos suficientes'});
    }catch(err){return res.status(503).json({error:'No se pudieron validar los permisos'});}return next();
  };}
  return {registro,archivo,activoEliminable,cita,invitados,actor,listar,unoDe,
    porId:(tipo,key='id')=>guard(req=>registro(req.user,tipo,req.params[key])),
    porBody:(tipo,key)=>guard(req=>registro(req.user,tipo,req.body?.[key])),
    borrarArchivo:tipo=>guard(req=>archivo(req.user,tipo,req.params.id_archivo)),
    borrarActivo:guard(req=>activoEliminable(req.user,req.params.id)),
    editarCita:guard(req=>cita(req.user,req.params.id)),
    crearCita:guard(req=>invitados(req.user,req.body?.usuarios??[]))};
}
// Lazily constructed on first route import; tests inject a database explicitly.
Object.defineProperty(module.exports,'guardas',{get(){return crearGuardas(require('../db'));}});
