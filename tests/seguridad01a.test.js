'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
function load(relative, deps) {
  const file = path.join(__dirname, '..', relative);
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'), {module,exports:module.exports,
    __dirname:path.dirname(file), console:{error(){},log(){}}, process:{env:{DISABLE_SCHEDULER:'true'}},
    require(name){if(Object.hasOwn(deps,name))return deps[name];throw Error('Dependencia inesperada: '+name);}
  },{filename:file});
  return module.exports;
}
function response(){return {code:200,data:null,file:null,status(c){this.code=c;return this;},json(d){this.data=d;return this;},sendStatus(c){this.code=c;return this;},sendFile(n,o){this.file=n;this.options=o;return this;}};}
function cliente(opts={}){
  const queries=[];
  const db={async query(sql,args=[]){queries.push({sql,args:Array.from(args)});
    if(opts.fail)throw Error('DB simulada');
    if(sql.includes('SELECT *')&&sql.includes('FROM mipyme'))return {rows:opts.missing?[]:[{id_mipyme:33,tipo_persona:'Natural',nit:null,trayectoria_empresarial:null,revision_empresa:'42'}]};
    if(sql.includes('FROM public.mipyme_usuario mu'))return {rows:[{permitido:opts.own===true}]};
    if(sql.includes('UPDATE mipyme'))return {rows:[{id_mipyme:33,trayectoria_empresarial:null}]};
    if(sql.includes('INNER JOIN mipyme_usuario mu')&&sql.includes('LIMIT 1'))return {rows:[{id_usuario:49,id_mipyme:33}]};
    throw Error('Consulta inesperada');
  }};
  const controller=load('controllers/client.controller.js',{'bcrypt':{},'../db':db,'../services/ciiuService':{},'../services/fveHorariosUso':{validarHorarioOperacion:x=>x},'../services/accesoMipyme':{accesoMipyme:async(_db,id,actor)=>{assert.equal(id,33);assert.equal(actor,7);if(opts.failAuth)throw Error('Autorizacion no disponible');return opts.allowed===true;}},'../services/trayectoriaEmpresa':{},'../utils/authMail':{},'../utils/validators':{isDocumentoONit:()=>true,isNitJuridico:()=>true},'./diagnostico.controller':{},'../middleware/accesoRegistros':require('../middleware/accesoRegistros')});
  return {controller,queries};
}
async function edit(opts={},body={nombre_mipyme:'DEMO'},id='33'){
  const {controller,queries}=cliente(opts);const res=response();
  await controller.updateMipyme({params:{id},body,user:opts.noUser?undefined:{id_usuario:7,nombre_rol:opts.role||'Asesor'}},res);
  return {res,queries};
}
function writes(q){return q.filter(x=>/\bUPDATE mipyme\b/.test(x.sql));}
test('PATCH parcial sin asignacion: 403 y ninguna escritura',async()=>{const {res,queries}=await edit();assert.equal(res.code,403);assert.equal(writes(queries).length,0);});
test('PATCH autorizado conserva respuesta y usa actor del token, no del body',async()=>{const {res,queries}=await edit({allowed:true},{nombre_mipyme:'DEMO',updated_by:987});assert.equal(res.code,200);assert.equal(res.data.mipyme.id_mipyme,33);assert.equal(writes(queries).length,1);assert.ok(writes(queries)[0].args.includes(7));assert.ok(!writes(queries)[0].args.includes(987));});
test('Cliente vinculado con permiso de ruta conserva edicion propia',async()=>{const {res,queries}=await edit({role:'Cliente',own:true});assert.equal(res.code,200);assert.equal(writes(queries).length,1);});
test('Cliente no vinculado no modifica empresa',async()=>{const {res,queries}=await edit({role:'Cliente',own:false});assert.equal(res.code,403);assert.equal(writes(queries).length,0);});
test('Fallo de autorizacion no permite escribir',async()=>{const {res,queries}=await edit({failAuth:true});assert.equal(res.code,500);assert.equal(writes(queries).length,0);});
test('Identificador invalido o ausencia de actor no escribe',async()=>{for(const id of ['0','-1','1.2','abc','2147483648']){const {res,queries}=await edit({allowed:true},{nombre_mipyme:'DEMO'},id);assert.equal(res.code,400);assert.equal(queries.length,0);}const {res,queries}=await edit({noUser:true});assert.equal(res.code,401);assert.equal(queries.length,0);});
test('Empresa inexistente conserva 404',async()=>{const {res,queries}=await edit({missing:true});assert.equal(res.code,404);assert.equal(writes(queries).length,0);});
test('Busqueda exacta conserva proyeccion funcional sin columnas de autenticacion',async()=>{const {controller,queries}=cliente();const res=response();await controller.searchClientByNitOrDocumento({query:{nro:'9999000790'},user:{id_usuario:7,id_rol:1,nombre_rol:'Administrador'}},res);assert.equal(res.code,200);assert.equal(res.data.cliente.id_usuario,49);assert.doesNotMatch(queries[0].sql,/u\.\*|password_hash|token_version|locked_until|failed_login_attempts|must_change_password/i);assert.match(queries[0].sql,/u\.id_usuario/);assert.match(queries[0].sql,/m\.id_mipyme/);assert.equal(queries[0].args[0],'9999000790');});
function archivo(opts={}){
  const queries=[];let handler;
  const router={get(route,fn){assert.equal(route,'/:nombre');handler=fn;}};
  const db={async query(sql,args){queries.push({sql,args:Array.from(args)});if(opts.fail)throw Error('DB');
    if(sql.includes('FROM public.archivo WHERE')){const n=opts.count??1;return {rowCount:n,rows:Array.from({length:n},(_,i)=>({id_archivo:7+i}))};}
    if(sql.includes('FROM public.consumo_archivo'))return {rows:(opts.companies??[33]).map(id_mipyme=>({id_mipyme}))};
    if(sql.includes('FROM public.mipyme_usuario'))return {rows:[{permitido:opts.own===true}]};
    if(sql.includes('FROM public.item_catalogo_archivo'))return {rows:[{permitido:opts.catalog===true||args[2]===true||opts.provider===args[1]}]};
    throw Error('SQL inesperado');}};
  load('routes/archivoSeguro.routes.js',{'express':{Router:()=>router},'path':path,'../db':db,'../services/accesoMipyme':{accesoMipyme:async(_db,_id,_actor)=>opts.allowed===true}});
  return {handler,queries};
}
async function file(opts={},name='123.jpg'){
  const {handler,queries}=archivo(opts);const res=response();await handler({params:{nombre:name},user:opts.noUser?undefined:{id_usuario:7,nombre_rol:opts.role||'Asesor'}},res);return {res,queries};
}
test('Una foto privada no hereda acceso de catalogo',async()=>{const {res,queries}=await file({catalog:true});assert.equal(res.code,403);assert.equal(res.file,null);assert.ok(!queries.some(q=>q.sql.includes('item_catalogo_archivo')));});
test('Colision de nombre fisico se rechaza sin servir bytes',async()=>{const {res,queries}=await file({count:2,allowed:true});assert.equal(res.code,403);assert.equal(res.file,null);assert.equal(queries.length,1);});
test('Foto de empresa autorizada mantiene cabeceras y acceso',async()=>{const {res}=await file({allowed:true});assert.equal(res.file,'123.jpg');assert.equal(res.options.headers['Cache-Control'],'private, no-store');});
test('Catalogo disponible mantiene acceso, no disponible permite proveedor propio o administracion',async()=>{for(const opts of [{catalog:true},{provider:7,role:'Proveedor'},{role:'Administrador'},{role:'Super Administrador'}]){const {res,queries}=await file({companies:[],...opts});assert.equal(res.file,'123.jpg');const q=queries.at(-1);assert.match(q.sql,/p\.id_usuario = \$2/);assert.match(q.sql,/i\.disponible IS TRUE/);assert.equal(q.args[1],7);assert.equal(q.args[2],/administrador/i.test(opts.role||''));}});
test('Catalogo no disponible no se abre a otro proveedor',async()=>{const {res}=await file({companies:[],provider:8,role:'Proveedor'});assert.equal(res.code,403);});
test('Ambas rutas de archivos montan auth y el MISMO router; el resto de rutas no cambia',()=>{
  const mounted=[];const auth=()=>{};const secure={};const app={use(...args){mounted.push(args);},get(){},listen(){},disable(v){assert.equal(v,'x-powered-by');}};const express=()=>app;express.json=()=>({});
  const modules={'dotenv':{config(){}},'express':express,'cors':()=>({}),'./middleware/auth':auth,'./middleware/browserSecurity':require('../middleware/browserSecurity'),'./routes/archivoSeguro.routes':secure,'./services/scheduler':{iniciarScheduler(){throw Error('Scheduler inesperado');}}};
  const mappings=[['login','login'],['rol','rol'],['user','user'],['services','services'],['permission','permission'],['client','client'],['asesor','asesor'],['activo','activo'],['consumo','consumo'],['proveedor','proveedor'],['catalogo','catalogo'],['diagnostico','diagnostico'],['plantrabajo','plan.trabajo'],['calendario','calendario'],['fve','fve'],['fve','fve.integral'],['fve','fve.inventario'],['fve','fve.evaluacion'],['ambiental','ambiental'],['prospecto','prospecto']];
  for(const [,name] of mappings)modules[`./routes/${name}.routes`]={name};
  load('index.js',modules);
  const routes=mounted.filter(a=>typeof a[0]==='string');
  for(const url of ['/uploads','/api/uploads']){const matches=routes.filter(a=>a[0]===url);assert.equal(matches.length,1);assert.equal(matches[0][1],auth);assert.equal(matches[0][2],secure);}
  const normal=routes.filter(a=>!['/uploads','/api/uploads'].includes(a[0]));assert.equal(normal.length,mappings.length);
  for(let i=0;i<mappings.length;i++){const [url,name]=mappings[i];assert.equal(normal[i][0],'/api/'+url);assert.equal(normal[i].at(-1),modules[`./routes/${name}.routes`]);if(!['login','services'].includes(url))assert.equal(normal[i][1],auth);}
});
