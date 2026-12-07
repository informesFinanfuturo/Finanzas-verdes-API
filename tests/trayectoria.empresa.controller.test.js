'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const {validarCaptura,prepararTrayectoria,hoyColombia} = require('../services/trayectoriaEmpresa');
const anos = n => ({modo:'aproximado',anios:n});
const captura = revision => ({version:4,revision_esperada:revision,experiencia:anos(15),negocio:anos(5),ubicacion:anos(2)});
let permitido=true,vinculado=true,actual=null,consultas=[],concurrencia=false;
const pool={query:async(sql,params=[])=>{
 consultas.push({sql,params});
 if(sql.includes('SELECT *')&&sql.includes('FROM mipyme'))return {rows:[{id_mipyme:32,nombre_mipyme:'DEMO Empresa',tipo_persona:'Natural',nit:null,trayectoria_empresarial:actual,revision_empresa:'42'}]};
 if(sql.includes('AS vinculado'))return {rows:[{vinculado}]};
 if(sql.includes('WITH actualizada AS'))return {rows:concurrencia?[]:[{id_mipyme:32,trayectoria_empresarial:JSON.parse(params.find(p=>typeof p==='string'&&p.startsWith('{')))}]};
 if(sql.includes('UPDATE mipyme')||sql.includes('UPDATE public.mipyme'))return {rows:[{id_mipyme:32,trayectoria_empresarial:actual}]};
 throw Error('Consulta inesperada en prueba simulada');
}};
const load=Module._load;
Module._load=function(request,parent,isMain){
 if(parent?.filename?.endsWith('client.controller.js')){
  switch(request){
   case 'bcrypt':return {};
   case '../db':return pool;
   case '../services/ciiuService':return {};
   case '../services/fveHorariosUso':return {validarHorarioOperacion:x=>x};
   case '../services/accesoMipyme':return {accesoMipyme:async()=>permitido};
   case '../utils/authMail':return {};
   case '../utils/validators':return {isDocumentoONit:()=>true,isNitJuridico:()=>true};
   case './diagnostico.controller':return {};
  }
 }
 return load.call(this,request,parent,isMain);
};
let updateMipyme;
try{({updateMipyme}=require('../controllers/client.controller'));}finally{Module._load=load;}
function reset(){permitido=true;vinculado=true;actual=null;consultas=[];concurrencia=false;}
async function ejecutar(body){const res={status(n){this.code=n;return this;},json(data){this.data=data;return this;}};await updateMipyme({params:{id:'32'},body:{updated_by:99,...body},user:{id_usuario:7}},res);return res;}
test('PATCH integra captura y registra actor autenticado, no actor del body',async()=>{reset();const r=await ejecutar({trayectoria_empresarial:captura(0),id_empresario_trayectoria:4});assert.equal(r.code,200);assert.equal(r.data.mipyme.trayectoria_empresarial.id_empresario,4);const q=consultas.at(-1);assert.match(q.sql,/INSERT INTO public.audit_log/);assert.equal(q.params.at(-1),7);assert.equal(q.params[0],7);});
test('PATCH antiguo sin campo no toca trayectoria ni la expone',async()=>{reset();actual=prepararTrayectoria(validarCaptura(captura(0)),null,4).valor;const r=await ejecutar({nombre_mipyme:'Nombre editado'});assert.equal(r.code,200);assert.equal('trayectoria_empresarial' in r.data.mipyme,false);assert.doesNotMatch(consultas.at(-1).sql,/trayectoria_empresarial|audit_log/);});
test('PATCH invalido no llega a base de datos',async()=>{reset();const r=await ejecutar({trayectoria_empresarial:null,id_empresario_trayectoria:4});assert.equal(r.code,400);assert.equal(consultas.length,0);});
test('PATCH sin autorizacion a empresa no escribe',async()=>{reset();permitido=false;const r=await ejecutar({trayectoria_empresarial:captura(0),id_empresario_trayectoria:4});assert.equal(r.code,403);assert.equal(consultas.length,1);});
test('PATCH no permite atribuir datos a empresario no vinculado',async()=>{reset();vinculado=false;const r=await ejecutar({trayectoria_empresarial:captura(0),id_empresario_trayectoria:4});assert.equal(r.code,403);assert.equal(consultas.length,2);});
test('PATCH con revision obsoleta devuelve conflicto',async()=>{reset();actual=prepararTrayectoria(validarCaptura(captura(0)),null,4).valor;const r=await ejecutar({trayectoria_empresarial:captura(0),id_empresario_trayectoria:4});assert.equal(r.code,409);assert.equal(consultas.length,2);});
test('PATCH con cambio simultaneo no retorna exito',async()=>{reset();concurrencia=true;const r=await ejecutar({trayectoria_empresarial:captura(0),id_empresario_trayectoria:4});assert.equal(r.code,409);});

test('PATCH rechaza No sabe en los campos de duracion',async()=>{reset();const r=await ejecutar({trayectoria_empresarial:{...captura(0),experiencia:{modo:'no_sabe'}},id_empresario_trayectoria:4});assert.equal(r.code,400);assert.equal(consultas.length,0);});

test('PATCH rechaza no aplica para ubicacion HORECA',async()=>{reset();const r=await ejecutar({trayectoria_empresarial:{...captura(0),ubicacion:{modo:'no_aplica'}},id_empresario_trayectoria:4});assert.equal(r.code,400);assert.equal(consultas.length,0);});
test('PATCH rechaza texto o cualquier decimal',async()=>{for(const n of ['15abc','15',0.5,2.75,1.234,'2,5','2.5']){reset();const r=await ejecutar({trayectoria_empresarial:{...captura(0),ubicacion:anos(n)},id_empresario_trayectoria:4});assert.equal(r.code,400);assert.equal(consultas.length,0);}});

test('PATCH rechaza campos retirados sin escribir',async()=>{for(const d of [{preexistente:'si'},{establecimiento:anos(10)}]){reset();const r=await ejecutar({trayectoria_empresarial:{...captura(0),...d},id_empresario_trayectoria:4});assert.equal(r.code,400);assert.equal(consultas.length,0);}});
