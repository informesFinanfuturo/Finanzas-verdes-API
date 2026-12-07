'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const {revisionValida}=require('../services/revisionRegistro');
function loadController(name, db, ai, extras={}) {
  const file=require.resolve('../controllers/'+name+'.controller');
  const load=Module._load;
  Module._load=function(n,p) {
    if(p?.filename===file) {
      if(n==='jsonwebtoken')return {};
      if(n==='../db')return db;
      if(n==='../services/iaService')return {askAIStructured:ai};
      if(Object.hasOwn(extras,n))return extras[n];
    }
    return load.apply(this,arguments);
  };
  try {delete require.cache[file];return require(file);}
  finally {Module._load=load;delete require.cache[file];}
}
function response(){return {code:200,status(n){this.code=n;return this;},json(b){this.body=b;return this;}};}
const request=(body={})=>({params:{id:'17'},user:{id_usuario:4},body});
function fixture(table, options={}) {
  let revision='42',writes=0,iaCalls=0,released=0;
  const calls=[];
  const state=table==='activo'?{id_activo:17,id_mipyme:8,tipo:'Neveras',nombre:'Nevera ficticia',estado:'activo',cantidad:1,datos:{},imagenes:[]}:
    {id_consumo:17,id_mipyme:8,tipo:'Agua',proveedor:'Proveedor ficticio',estado:'activo',consumo:{actual:2,anteriores:[2,3]},tiene_evidencia:true,imagenes:[{extension:'pdf',ubicacion:'ficticio.pdf'}]};
  const row=()=>({...state,revision_registro:options.noRevision?undefined:revision});
  async function query(sql,params=[]) {
    calls.push({sql,params});
    if(['BEGIN','COMMIT','ROLLBACK'].includes(sql))return {rows:[]};
    if(new RegExp('UPDATE (?:public\\.)?'+table+'\\s').test(sql)) {
      if(options.serialization)throw Object.assign(Error('serializacion'),{code:'40001'});
      if(options.race)revision='43';
      const guard=/xmin::text\s*=\s*\$(\d+)/.exec(sql);
      assert.ok(guard,'Falta comparacion atomica de revision');
      assert.equal(params[Number(guard[1])-2],17);
      if(params[Number(guard[1])-1]!==revision)return {rowCount:0,rows:[]};
      writes++;revision=String(+revision+1);
      return {rowCount:1,rows:[row()]};
    }
    if(sql.includes('FROM consumo c')&&table==='activo')return {rows:[]};
    if(sql.includes('FROM '+table)||sql.includes('FROM public.'+table)) {
      assert.match(sql,/xmin::text AS revision_registro/);
      return options.missing?{rows:[],rowCount:0}:{rows:[row()],rowCount:1};
    }
    throw Error('Consulta inesperada: '+sql);
  }
  const db={query,connect:async()=>({query,release(){released++;}})};
  const ai=async()=>{iaCalls++;return table==='activo'?{nombre:'Nevera ficticia',marca:'Marca ficticia',datos:{}}:
    {tipo:'Agua',valor:2000,unidad:'m3',costo_unitario:1000,consumo:{actual:2,anteriores:[2,3]}};};
  const c=loadController(table,db,ai);
  const cap=table==='activo'?'Activo':'Consumo';
  const editBody=table==='activo'?{nombre:'Nombre cambiado',updated_by:4}:{observaciones:'Cambio ficticio'};
  async function edit(body={}){const r=response();await c['update'+cap](request({...editBody,...body}),r);return r;}
  async function get(){const r=response();await c['get'+cap+'ById'](request(),r);return r;}
  async function analyze(body={}){const r=response();const previous=process.env.GEMINI_API_KEY;try{process.env.GEMINI_API_KEY='ficticia-sin-llamada-real';await c['analizar'+cap](request(body),r);}finally{if(previous===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=previous;}return r;}
  return {edit,get,analyze,calls,get writes(){return writes;},get iaCalls(){return iaCalls;},get released(){return released;}};
}
const invalid=[null,42,'0','01','4294967296','-1',' 42','42\n','1e2','',{},[]];
test('Revision textual canonica, no admite coercion ni SQL',()=>{for(const v of ['1','42','4294967295'])assert.equal(revisionValida(v),true);for(const v of invalid)assert.equal(revisionValida(v),false);});
for(const table of ['activo','consumo']) {
  test(table+': lectura conserva contrato y revision en misma consulta',async()=>{const f=fixture(table);const r=await f.get();assert.equal(r.code,200);assert.equal(r.body[table].revision_registro,'42');assert.match(f.calls[0].sql,/GROUP BY [ac]\.id_\w+, [ac]\.xmin::text/);});
  test(table+': dos ediciones no sobrescriben la primera',async()=>{const f=fixture(table);assert.equal((await f.edit({revision_registro:'42'})).body[table].revision_registro,'43');assert.equal((await f.edit({revision_registro:'42'})).code,409);assert.equal(f.writes,1);assert.equal((await f.edit({revision_registro:'43'})).code,200);assert.equal(f.writes,2);});
  test(table+': version antigua antes de editar, no ejecuta DML',async()=>{const f=fixture(table);const r=await f.edit({revision_registro:'41'});assert.equal(r.code,409);assert.equal(r.body.code,'FV_RECORD_CONFLICT');assert.equal(f.writes,0);assert.equal(f.calls.length,1);});
  test(table+': carrera en SQL con o sin revision del cliente',async()=>{for(const b of [{revision_registro:'42'},{}]){const f=fixture(table,{race:true});assert.equal((await f.edit(b)).code,409);assert.equal(f.writes,0);}});
  test(table+': clientes anteriores conservan guardado ordinario',async()=>{const f=fixture(table);assert.equal((await f.edit()).code,200);assert.equal(f.writes,1);});
  test(table+': revision invalida no consulta ni llama IA',async()=>{for(const v of invalid){const f=fixture(table);assert.equal((await f.edit({revision_registro:v})).code,400);assert.equal((await f.analyze({revision_registro:v})).code,400);assert.equal(f.calls.length,0);}});
  test(table+': registro inexistente y revision ausente no escriben',async()=>{const missing=fixture(table,{missing:true});assert.equal((await missing.edit()).code,404);const f=fixture(table,{noRevision:true});assert.equal((await f.edit()).code,500);assert.equal(f.writes,0);});
  test(table+': serializacion de PostgreSQL no se disfraza de exito',async()=>{const f=fixture(table,{serialization:true});assert.equal((await f.edit()).code,409);assert.equal(f.writes,0);});
  test(table+': formulario obsoleto no inicia un analisis IA',async()=>{const f=fixture(table);assert.equal((await f.analyze({revision_registro:'41'})).code,409);assert.equal(f.iaCalls,0);assert.equal(f.calls.at(-1).sql,'ROLLBACK');assert.equal(f.released,1);});
  test(table+': resultado IA concurrente no sobrescribe el registro',async()=>{const f=fixture(table,{race:true});const r=await f.analyze({revision_registro:'42'});assert.equal(r.code,409);assert.equal(f.iaCalls,1);assert.equal(f.writes,0);assert.equal(f.calls.at(-1).sql,'ROLLBACK');assert.equal(f.released,1);});
  test(table+': IA valida conserva operacion y confirma guardado',async()=>{const f=fixture(table);const r=await f.analyze({revision_registro:'42'});assert.equal(r.code,200,JSON.stringify(r.body));assert.equal(f.iaCalls,1);assert.equal(f.writes,1);assert.equal(f.calls.at(-1).sql,'COMMIT');assert.equal(f.released,1);});
}
function referenceFixture(race=false,deny=false) {
  let writes=0,ai=0,rollback=0;
  const db={query:async(sql)=>sql.includes('FROM public.activo')?{rowCount:1,rows:[{id_activo:17,id_mipyme:8,revision_registro:'42',estado:'activo',datos:{}}]}:{rows:[]},connect:async()=>({query:async(sql,args)=>{
    if(sql==='ROLLBACK')rollback++;
    if(sql.includes('FOR UPDATE'))return {rowCount:1,rows:[{id_mipyme:8,revision_registro:race?'43':'42',estado:'activo',datos:{original:true}}]};
    if(sql.startsWith('UPDATE public.activo')) {assert.match(sql,/xmin::text=\$4 RETURNING xmin::text/);assert.equal(args[3],'42');assert.equal(JSON.parse(args[0]).original,true);writes++;return {rows:[{revision_registro:'43'}]};}
    return {rows:[]};},release(){}})};
  const ctrl=loadController('activo.estimaciones',db,null,{
    '../services/fveBusquedaOrquestadorIA':{buscarReferencias:async()=>{}},
    '../services/fveEstimacionesIA':{pendientesActivo:()=>({campos_busqueda:['capacidad_actual_l'],faltantes:[],codigo_taxonomia:'NEVERAS_REFRIGERACION'})},
    '../services/fveTrazaReferenciasIA':{crearTrazaReferencias:()=>()=>{}},
  });
  const h=ctrl.createHandlers(db,async()=>!deny,async()=>{ai++;return {validacion_orquestador:1,busqueda_realizada:true,candidatos_validados:{capacidad_actual_l:{valor:300,origen:'ficticio'}}};});
  return {async run(revision){const r=response();await h.investigarActivo(request({revision_registro:revision}),r);return r;},get writes(){return writes;},get ai(){return ai;},get rollback(){return rollback;}};
}
test('Referencias: una revision obsoleta no inicia busqueda',async()=>{const f=referenceFixture();assert.equal((await f.run('41')).code,409);assert.equal(f.ai,0);assert.equal(f.writes,0);});
test('Referencias: cambio durante busqueda conserva datos previos',async()=>{const f=referenceFixture(true);assert.equal((await f.run('42')).code,409);assert.equal(f.ai,1);assert.equal(f.writes,0);assert.equal(f.rollback,1);});
test('Referencias: devuelve revision exacta de su propia escritura',async()=>{const f=referenceFixture();const r=await f.run('42');assert.equal(r.code,200);assert.equal(r.body.revision_registro,'43');assert.equal(f.writes,1);});
test('Referencias: revision valida no sustituye autorizacion',async()=>{const f=referenceFixture(false,true);assert.equal((await f.run('42')).code,403);assert.equal(f.writes,0);assert.equal(f.ai,0);});
