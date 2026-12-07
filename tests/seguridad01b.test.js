'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {crearGuardas,filtroCliente,id}=require('../middleware/accesoRegistros');
const {crearCarga}=require('../middleware/cargaPrivada');
const asesor={id_usuario:7,id_rol:2,nombre_rol:'Asesor'};
const cliente={id_usuario:49,id_rol:3,nombre_rol:'Cliente'};
const admin={id_usuario:1,id_rol:1,nombre_rol:'Administrador'};
const superAdmin={...admin,nombre_rol:'Super Administrador'};
function response(){return {code:200,body:null,status(n){this.code=n;return this;},json(d){this.body=d;return this;}};}
function fixture(opts={}){
  const calls=[];
  const db={async query(sql,args=[]){calls.push({sql,args});if(opts.fail)throw Error('DB simulada');
    if(sql.includes('SELECT u.id_usuario FROM public.usuario'))return {rows:opts.allowedClient?[{id_usuario:49}]:[]};
    if(sql.includes('FROM public.permiso p'))return {rows:(opts.permissions||[]).map(nombre=>({nombre}))};
    if(sql.includes('SELECT a.id_archivo,'))return {rows:opts.noFile?[]:[{activos:1,consumos:0,catalogo:0,id_activo:19,id_consumo:null,...opts.file}]};
    if(sql.includes('AS compartido'))return {rows:[{compartido:opts.shared===true}]};
    if(sql.includes('SELECT c.created_by,'))return {rows:opts.missing?[]:[{created_by:99,participante:false,prospecto:false,prospecto_ajeno:false,...opts.calendar}]};
    if(sql.includes('AS permitido'))return {rows:[{permitido:opts.own===true}]};
    if(sql.includes('id_mipyme FROM public.'))return {rows:opts.missing?[]:[{id_mipyme:33}]};
    throw Error('SQL no previsto en prueba: '+sql);
  }};
  const g=crearGuardas(db,async(_db,m,u)=>{assert.equal(m,33);assert.equal(_db,db);calls.push({access:[m,u]});return opts.allowed===true;});
  return {g,calls};
}
async function run(m,req){const res=response();let entered=0;await m(req,res,()=>{entered++;});return {res,entered};}
test('identificadores estrictos y limites PostgreSQL',()=>{for(const x of [null,undefined,true,{},[],0,-1,1.5,'1e2','1.2','1 OR 1=1',' 1',2147483648])assert.equal(id(x),null);for(const x of [1,'49',2147483647])assert.equal(id(x),Number(x));});
test('filtro de clientes conserva ambos administradores y exige asignacion total para asesor',()=>{
  for(const u of [admin,superAdmin])assert.deepEqual(filtroCliente(u,2),{sql:'',args:[]});
  const f=filtroCliente(asesor,2);assert.deepEqual(f.args,[7]);assert.match(f.sql,/NOT EXISTS/);assert.match(f.sql,/asesor_mipyme/);assert.match(f.sql,/a.id_usuario=\$2/);assert.match(f.sql,/a.estado='activo'/);
  assert.deepEqual(filtroCliente(cliente,1),{sql:' AND u.id_usuario = $1',args:[49]});
  assert.equal(filtroCliente({...asesor,nombre_rol:'Proveedor'},1).sql,' AND FALSE');
  assert.throws(()=>filtroCliente(undefined,1));
});
for(const type of ['activo','consumo','plan','tarea']){
  test(`${type}: acceso asignado y acceso ajeno se distinguen antes del controlador`,async()=>{
    const a=fixture({allowed:true});const b=fixture();
    const req={user:asesor,params:{id:'19'},body:{id_mipyme:77,updated_by:99}};
    assert.equal((await run(a.g.porId(type),req)).entered,1);
    const denied=await run(b.g.porId(type),req);assert.equal(denied.entered,0);assert.equal(denied.res.code,403);
    assert.deepEqual(a.calls.at(-1).access,[33,7]);assert.deepEqual(a.calls[0].args,[19]);
  });
}
test('cliente vinculado conserva acceso propio y cliente ajeno no',async()=>{for(const own of [true,false]){const {g,calls}=fixture({own});const r=await run(g.porId('consumo'),{user:cliente,params:{id:'19'}});assert.equal(r.entered,own?1:0);assert.deepEqual(calls.at(-1).args,[33,49]);}});
test('proveedor no hereda vinculo de cliente',async()=>{const {g,calls}=fixture({own:true});const r=await run(g.porId('activo'),{user:{...cliente,nombre_rol:'Proveedor'},params:{id:'19'}});assert.equal(r.res.code,403);assert.equal(calls.length,2);});
test('guardas fallan cerrado en ausencia de sesion, id invalido, objeto inexistente y error de DB',async()=>{for(const [opts,req,code] of [[{}, {params:{id:'19'}},401],[{}, {user:asesor,params:{id:'0'}},400],[{missing:true},{user:asesor,params:{id:'19'}},404],[{fail:true},{user:asesor,params:{id:'19'}},503]]){const {g}=fixture(opts);const r=await run(g.porId('activo'),req);assert.equal(r.entered,0);assert.equal(r.res.code,code);}});
test('dashboard con id de usuario, no id de empresa; se conserva filtro para cliente y asesor',async()=>{const {g,calls}=fixture({allowedClient:true});for(const u of [asesor,cliente,admin,superAdmin]){const r=await run(g.porId('cliente'),{user:u,params:{id:'49'}});assert.equal(r.entered,1);const q=calls.at(-1);assert.equal(q.args[0],49);assert.match(q.sql,/lower\(r.nombre_rol\)='cliente'/);if(u===asesor)assert.deepEqual(q.args,[49,7]);if(u===cliente)assert.deepEqual(q.args,[49,49]);}});
test('dashboard ajeno no revela datos y no entra al controlador',async()=>{const {g}=fixture();const r=await run(g.porId('cliente'),{user:asesor,params:{id:'49'}});assert.equal(r.res.code,404);assert.equal(r.entered,0);});
test('creacion por empresa comprueba id del body; actor de auditoria se sobrescribe por identidad autenticada',async()=>{const {g,calls}=fixture({allowed:true});const req={user:asesor,body:{id_mipyme:33,created_by:77,updated_by:99}};assert.equal((await run(g.porBody('empresa','id_mipyme'),req)).entered,1);assert.deepEqual(calls[0].access,[33,7]);assert.equal((await run(g.actor,req)).entered,1);assert.deepEqual(req.body,{id_mipyme:33,created_by:7,updated_by:7});});
test('permisos para cargas y lectura singular: basta uno existente, ninguno se deniega, admin conserva acceso',async()=>{for(const [permissions,allowed] of [[['Crear activo'],true],[['Editar activo'],true],[['Obtener activo'],false],[[],false]]){const {g}=fixture({permissions});const r=await run(g.unoDe(['Crear activo','Editar activo']),{user:asesor});assert.equal(r.entered,allowed?1:0);}for(const u of [admin,superAdmin]){const {g,calls}=fixture();assert.equal((await run(g.unoDe(['Crear activo','Editar activo']),{user:u})).entered,1);assert.equal(calls.length,0);}});
test('eliminacion privada: exige relacion de modulo y autorizacion, rechaza archivo compartido',async()=>{for(const [opts,tipo,code] of [[{allowed:true},'activo',200],[{},'activo',403],[{allowed:true},'consumo',403],[{allowed:true,file:{consumos:1}},'activo',403],[{allowed:true,file:{catalogo:1}},'activo',403],[{allowed:true,noFile:true},'activo',404],[{allowed:true,file:{activos:0,consumos:1,id_consumo:19}},'consumo',200]]){const {g}=fixture(opts);const r=await run(g.borrarArchivo(tipo),{user:asesor,params:{id_archivo:'12'}});assert.equal(r.res.code,code);assert.equal(r.entered,code===200?1:0);}});
test('eliminar activo con archivos compartidos no llega a eliminacion fisica',async()=>{for(const shared of [true,false]){const {g}=fixture({allowed:true,shared});const r=await run(g.borrarActivo,{user:asesor,params:{id:'19'}});assert.equal(r.res.code,shared?409:200);assert.equal(r.entered,shared?0:1);}});
test('cita de prospecto exige mismo asesor incluso si el actor es admin; cita regular conserva autor o participante',async()=>{for(const [calendar,u,code] of [[{prospecto:true,prospecto_ajeno:true},asesor,403],[{prospecto:true,prospecto_ajeno:true},admin,403],[{prospecto:true,prospecto_ajeno:false},asesor,200],[{created_by:7},asesor,200],[{participante:true},asesor,200],[{},asesor,403],[{},admin,200]]){const {g}=fixture({calendar});const r=await run(g.editarCita,{user:u,params:{id:'12'}});assert.equal(r.res.code,code);assert.equal(r.entered,code===200?1:0);}});
test('crear cita normal conserva pareja asesor-cliente autorizado y rechaza invitado ajeno',async()=>{for(const allowedClient of [true,false]){const {g}=fixture({allowedClient});const r=await run(g.crearCita,{user:asesor,body:{usuarios:[49,7]}});assert.equal(r.entered,allowedClient?1:0);}const {g}=fixture({allowedClient:true});assert.equal((await run(g.crearCita,{user:asesor,body:{usuarios:[49]}})).res.code,403);assert.equal((await run(g.crearCita,{user:asesor,body:{usuarios:[49,'x']}})).res.code,400);assert.equal((await run(g.crearCita,{user:admin,body:{usuarios:[49,7]}})).entered,1);});
// Simulated multipart reader but real temporary files and exclusive disk writes.
function fakeMulter(filename,body,bytes='DEMO'){
  const m=({storage,fileFilter})=>({single:()=>async(req,res,done)=>{
    try{const f={originalname:filename,mimetype:'application/octet-stream'};await new Promise((resolve,reject)=>fileFilter(req,f,(e,ok)=>e?reject(e):ok?resolve():reject(Error('reject'))));
      const dir=await new Promise((resolve,reject)=>storage.destination(req,f,(e,x)=>e?reject(e):resolve(x)));
      const name=await new Promise((resolve,reject)=>storage.filename(req,f,(e,x)=>e?reject(e):resolve(x)));
      const loc=path.join(dir,name);await fs.promises.writeFile(loc,bytes);req.file={...f,path:loc,destination:dir,filename:name};req.body={...body};done();
    }catch(e){done(e);}
  }});m.diskStorage=x=>x;return m;
}
for(const [name,field,tipo,allowed,code] of [['factura.pdf','documento','consumo',true,200],['foto.jpg','image','activo',true,200],['foto.jpg','image','activo',false,403],['factura.pdf','documento','consumo',false,403],['foto.html','image','activo',true,400]])test('carga privada '+name+' autorizada='+allowed,async()=>{
  const root=await fs.promises.mkdtemp(path.join(os.tmpdir(),'fv-test-'));const tmp=path.join(root,'tmp'),uploads=path.join(root,'uploads');await fs.promises.mkdir(tmp);await fs.promises.mkdir(uploads);
  try{const {g}=fixture({allowed});const key=tipo==='activo'?'id_activo':'id_consumo';const f=crearCarga({multer:fakeMulter(name,{[key]:19,created_by:99}),guardas:g,tmp,uploads});const req={user:asesor};const r=await run(f(tipo,field,key),req);assert.equal(r.res.code,code);assert.equal(r.entered,code===200?1:0);assert.deepEqual(await fs.promises.readdir(tmp),[]);const files=await fs.promises.readdir(uploads);assert.equal(files.length,code===200?1:0);if(code===200){assert.match(files[0],/^[\da-f-]{36}\.(jpg|pdf)$/);assert.equal(await fs.promises.readFile(path.join(uploads,files[0]),'utf8'),'DEMO');assert.equal(req.body.created_by,7);assert.equal(req.file.path,path.join(uploads,files[0]));}}
  finally{await fs.promises.rm(root,{recursive:true,force:true});}
});
// Exercise the registered routes, not just standalone guard functions.
const expectedRoutes={
 client:['get /','get /estado','get /images/:id','get /mipyme/:id/draft-key','get /mipyme/:id','get /activo/:id','get /consumo/:id','get /search','get /:id','post /','post /mipyme','post /client-mipyme','patch /:id','patch /mipyme/:id','delete /:id'],
 activo:['post /','post /upload','post /analizar/:id','get /:id/estimaciones','post /:id/estimaciones/investigar','get /:id','patch /:id','delete /image/:id_archivo','delete /:id'],
 consumo:['get /:id','post /','post /upload','post /documento/upload','post /analizar/:id','patch /:id','delete /archivo/:id_archivo','delete /:id'],
 'plan.trabajo':['get /mipyme/:id','get /','post /','patch /tarea/:idTarea/toggle','patch /:id'],
 calendario:['get /today','post /range','post /','put /:id','delete /:id']};
function captureRoutes(name,guardas){
  const routes=[];const router={};for(const method of ['get','post','patch','put','delete'])router[method]=(url,...handlers)=>routes.push({method,url,handlers});
  const handler=n=>Object.assign((_req,_res,next)=>next(),{target:n});
  const ctrl=new Proxy({}, {get:(_t,n)=>handler(n)});
  const file=path.join(__dirname,'../routes',name+'.routes.js');const mod={exports:{}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,exports:mod.exports,require(n){if(n==='express')return {Router:()=>router};if(n.includes('requirePermissions'))return names=>Object.assign((_r,_s,next)=>next(),{permissions:names});if(n.includes('accesoRegistros'))return {guardas};if(n.includes('cargaPrivada'))return {carga:()=>handler('stagedUpload')};if(n.includes('/controllers/'))return ctrl;throw Error('Dependencia no prevista: '+n);}},{filename:file});
  return routes;
}
for(const name of Object.keys(expectedRoutes))test('rutas originales y orden conservados: '+name,()=>{const {g}=fixture();const routes=captureRoutes(name,g);assert.deepEqual(routes.map(x=>x.method+' '+x.url),expectedRoutes[name]);assert.ok(routes.every(r=>typeof r.handlers.at(-1).target==='string'));});
async function chain(route,req){
  for(const m of route.handlers.slice(0,-1)){const r=await run(m,req);if(!r.entered)return r;}
  return {res:response(),entered:1};
}
test('guardas reales detienen rutas vulnerables antes de llegar al controlador',async()=>{
  const {g}=fixture();const cases=[['client','get','/:id'],['client','get','/mipyme/:id'],['client','patch','/:id'],['activo','get','/:id'],['activo','post','/analizar/:id'],['consumo','get','/:id'],['consumo','post','/analizar/:id'],['plan.trabajo','patch','/tarea/:idTarea/toggle'],['calendario','put','/:id']];
  for(const [name,method,url] of cases){const route=captureRoutes(name,g).find(r=>r.method===method&&r.url===url);assert.ok(route.handlers.length>=3);const r=await chain(route,{user:asesor,params:{id:'19',idTarea:'19'},body:{}});assert.equal(r.entered,0,`${name} ${method} ${url}`);}
});
test('rutas autorizadas conservan controladores y forma de invocacion',async()=>{
  const {g}=fixture({allowed:true,allowedClient:true,permissions:['Obtener consumos'],calendar:{participante:true}});
  for(const [name,method,url,target] of [['client','get','/:id','getClienteFull'],['client','patch','/:id','updateClient'],['activo','get','/:id','getActivoById'],['consumo','get','/:id','getConsumoById'],['plan.trabajo','patch','/tarea/:idTarea/toggle','toggleEstadoTarea'],['calendario','put','/:id','updateCalendario']]){
    const route=captureRoutes(name,g).find(r=>r.method===method&&r.url===url);assert.equal(route.handlers.at(-1).target,target);const req={user:asesor,params:{id:'19',idTarea:'19'},body:{updated_by:99}};const r=await chain(route,req);assert.equal(r.entered,1,`${name} ${method} ${url}`);
  }
});
test('carga: permiso antes del procesamiento multipart y controlador original al final',()=>{const {g}=fixture();for(const [name,url,target] of [['activo','/upload','uploadImagenActivo'],['consumo','/upload','uploadImagenConsumo'],['consumo','/documento/upload','uploadDocumentoConsumo']]){const r=captureRoutes(name,g).find(r=>r.method==='post'&&r.url===url);assert.equal(r.handlers.length,3);assert.equal(r.handlers[1].target,'stagedUpload');assert.equal(r.handlers[2].target,target);}});
test('listado, filtro de estado y busqueda exacta usan alcance SQL con parametros y misma respuesta',async()=>{
 const calls=[];const pool={query:async(sql,args)=>{calls.push({sql,args:Array.from(args)});return{rows:[{id_usuario:49,id_mipyme:33}]};}};
 const file=path.join(__dirname,'../controllers/client.controller.js'),mod={exports:{}};const mocked={'../db':pool,'../middleware/accesoRegistros':{filtroCliente},'bcrypt':{},'../services/ciiuService':{},'../services/fveHorariosUso':{},'../services/accesoMipyme':{},'../services/trayectoriaEmpresa':{},'../utils/authMail':{},'../utils/validators':{},'./diagnostico.controller':{}};
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,exports:mod.exports,require(n){if(n in mocked)return mocked[n];throw Error(n);},console:{error(){}}},{filename:file});
 for(const u of [asesor,cliente,admin])for(const [method,req,params,key] of [['getClients',{},[],'clients'],['getClientsByEstado',{headers:{estado:'inactivo'}},['inactivo'],'clients'],['searchClientByNitOrDocumento',{query:{nro:'9999000790'}},['9999000790'],'cliente']]){
  const res=response();await mod.exports[method]({...req,user:u},res);assert.equal(res.code,200);assert.ok(res.body[key]);const q=calls.at(-1);const expected=u===admin?params:[...params,u.id_usuario];assert.deepEqual(q.args,expected);if(u===asesor)assert.match(q.sql,/asesor_mipyme/);if(u===cliente)assert.match(q.sql,/AND u.id_usuario = \$[12]/);if(method==='searchClientByNitOrDocumento')assert.match(q.sql,/WHERE \(u.documento = \$1 OR m.nit = \$1\)/);
 }
});
