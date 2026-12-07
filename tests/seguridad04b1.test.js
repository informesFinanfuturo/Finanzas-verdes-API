'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const trayectoria=require('../services/trayectoriaEmpresa');
const captura=()=>({version:4,revision_esperada:0,experiencia:{modo:'aproximado',anios:8},negocio:{modo:'aproximado',anios:5},ubicacion:{modo:'aproximado',anios:3}});
function fixture(opts={}) {
  const queries=[];let version='42';let actual=null;let writes=0;let audit=0;
  const row=()=>({id_mipyme:33,id_usuario:49,nombre_mipyme:'Prueba',tipo_persona:'Natural',nit:null,trayectoria_empresarial:actual,revision_empresa:opts.noRevision?undefined:version});
  const pool={async query(sql,params=[]){
    const p=Array.from(params);queries.push({sql,p});
    if(sql.includes('SELECT *')&&sql.includes('FROM mipyme'))return {rows:[row()]};
    if(sql.includes('AS vinculado'))return {rows:[{vinculado:true}]};
    if(sql.includes('UPDATE mipyme')||sql.includes('UPDATE public.mipyme')){
      if(opts.sqlError)throw Object.assign(Error('serializacion'),{code:'40001'});
      if(opts.race)version='43';
      const match=/xmin::text = \$(\d+)/.exec(sql);
      assert.ok(match,'La escritura debe condicionar la revision en SQL');
      if(p[Number(match[1])-1]!==version)return {rows:[]};
      writes++;version=String(Number(version)+1);
      if(sql.includes('INSERT INTO public.audit_log')){audit++;actual=JSON.parse(p.find(x=>typeof x==='string'&&x.startsWith('{')));}
      return {rows:[row()]};
    }
    if(sql.includes('FROM calendario c'))return {rows:[]};
    if(sql.includes('m.xmin::text AS revision_empresa'))return {rows:[row()]};
    throw Error('Consulta inesperada en prueba');
  }};
  const deps={'bcrypt':{},'../db':pool,'../services/ciiuService':{},'../services/fveHorariosUso':{validarHorarioOperacion:x=>x},'../services/accesoMipyme':{accesoMipyme:async()=>!opts.deny},'../services/trayectoriaEmpresa':trayectoria,'../utils/authMail':{},'../utils/validators':{isDocumentoONit:()=>true,isNitJuridico:()=>true},'./diagnostico.controller':{construirDiagnosticosCompletos:async()=>[]}};
  const file=path.join(__dirname,'../controllers/client.controller.js'),mod={exports:{}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:mod,exports:mod.exports,require:n=>{if(Object.hasOwn(deps,n))return deps[n];throw Error('Dependencia inesperada '+n);},console:{error(){} }},{filename:file});
  const res=()=>({status(n){this.code=n;return this;},json(data){this.data=data;return this;}});
  async function edit(body){const r=res();await mod.exports.updateMipyme({params:{id:'33'},user:{id_usuario:7,nombre_rol:'Asesor'},body},r);return r;}
  async function read(fn){const r=res();await mod.exports[fn]({params:{id:'49'},user:{id_usuario:7,nombre_rol:'Asesor'}},r);return r;}
  return {edit,read,queries,get writes(){return writes;},get audit(){return audit;}};
}
test('Ficha completa conserva estructura y devuelve revision de la misma consulta',async()=>{const f=fixture(),r=await f.read('getClienteFull');assert.equal(r.code,200);assert.equal(r.data.mipyme.revision_empresa,'42');assert.equal(r.data.user.id_usuario,49);assert.match(f.queries[0].sql,/GROUP BY\s+u.id_usuario,\s+m.id_mipyme,\s+m.xmin::text,/);});
test('Consulta de empresa conserva la ruta y entrega revision textual',async()=>{const f=fixture(),r=await f.read('getMipymeByUsuario');assert.equal(r.code,200);assert.equal(r.data.mipyme.revision_empresa,'42');});
test('Actualizacion con revision vigente conserva campos y contrato',async()=>{const f=fixture(),r=await f.edit({revision_empresa:'42',nombre_mipyme:'Prueba nueva'});assert.equal(r.code,200);assert.equal(f.writes,1);const q=f.queries.at(-1);assert.match(q.sql,/WHERE id_mipyme = \$\d+ AND xmin::text = \$\d+/);assert.equal(q.p.at(-1),'42');assert.equal(q.p.at(-2),33);});
test('Revision obsoleta rechazada antes de escribir',async()=>{const f=fixture(),r=await f.edit({revision_empresa:'41',nombre_mipyme:'Otro'});assert.equal(r.code,409);assert.equal(r.data.code,'EMPRESA_REVISION_CONFLICTO');assert.equal(f.writes,0);assert.equal(f.queries.length,1);});
test('Dos formularios de la misma ficha no sobrescriben el primer guardado',async()=>{const f=fixture();assert.equal((await f.edit({revision_empresa:'42',nombre_mipyme:'Primero'})).code,200);assert.equal((await f.edit({revision_empresa:'42',nombre_mipyme:'Segundo'})).code,409);assert.equal(f.writes,1);assert.equal((await f.edit({revision_empresa:'43',nombre_mipyme:'Revisado'})).code,200);assert.equal(f.writes,2);});
test('Cambio entre lectura y escritura retorna 409 incluso sin revision de cliente antiguo',async()=>{for(const body of [{revision_empresa:'42',nombre_mipyme:'Prueba'},{nombre_mipyme:'Prueba'}]){const f=fixture({race:true}),r=await f.edit(body);assert.equal(r.code,409);assert.equal(f.writes,0);}});
test('Cliente antiguo conserva contrato si no hay cambio simultaneo',async()=>{const f=fixture(),r=await f.edit({nombre_mipyme:'Prueba'});assert.equal(r.code,200);assert.equal(f.writes,1);assert.equal(f.queries.at(-1).p.at(-1),'42');});
test('Revisiones malformadas se rechazan sin SQL',async()=>{for(const v of [null,42,'0','01','4294967296','-2',' 42','42\n','1e2','',{},[]]){const f=fixture(),r=await f.edit({revision_empresa:v,nombre_mipyme:'Prueba'});assert.equal(r.code,400,JSON.stringify(v));assert.equal(f.queries.length,0);}});
test('La revision no concede acceso a una empresa ajena',async()=>{for(const v of ['41','42']){const f=fixture({deny:true}),r=await f.edit({revision_empresa:v,nombre_mipyme:'Prueba'});assert.equal(r.code,403);assert.equal(f.writes,0);}});
test('Si la base no devuelve revision, se rechaza sin escribir',async()=>{const f=fixture({noRevision:true}),r=await f.edit({nombre_mipyme:'Prueba'});assert.equal(r.code,500);assert.equal(f.writes,0);});
test('Captura de trayectoria y auditoria conservan una sola sentencia con ambas revisiones',async()=>{const f=fixture(),r=await f.edit({revision_empresa:'42',trayectoria_empresarial:captura(),id_empresario_trayectoria:49});assert.equal(r.code,200);assert.equal(f.writes,1);assert.equal(f.audit,1);const q=f.queries.at(-1);assert.match(q.sql,/trayectoria_empresarial IS NOT DISTINCT FROM \$\d+::jsonb AND xmin::text = \$\d+/);assert.match(q.sql,/INSERT INTO public.audit_log/);assert.equal(q.p.at(-2),'42');assert.equal(q.p.at(-1),7);});
test('Cambio simultaneo en otros campos no guarda trayectoria ni genera auditoria falsa',async()=>{const f=fixture({race:true}),r=await f.edit({revision_empresa:'42',trayectoria_empresarial:captura(),id_empresario_trayectoria:49});assert.equal(r.code,409);assert.equal(r.data.code,'EMPRESA_REVISION_CONFLICTO');assert.equal(f.writes,0);assert.equal(f.audit,0);});
test('Fallo de serializacion se trata como conflicto, no como guardado',async()=>{const f=fixture({sqlError:true}),r=await f.edit({revision_empresa:'42',nombre_mipyme:'Prueba'});assert.equal(r.code,409);assert.equal(f.writes,0);});
