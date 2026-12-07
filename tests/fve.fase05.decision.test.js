'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const load=Module._load;
Module._load=function(request,parent,isMain){
  if(parent?.filename?.endsWith('fve.negociacion.controller.js')){
    if(request==='../db')return {};
    if(request==='../services/accesoMipyme')return {accesoMipyme:async()=>true};
  }
  return load.call(this,request,parent,isMain);
};
const {crearControlador}=require('../controllers/fve.negociacion.controller');
Module._load=load;
function escenario({paso=5,emitida=true,acceso=true}={}){
  const v1={id_propuesta:101,id_proceso:30,numero_version:1,estado:'presentada',detalle:{total_inversion:5486000},pdf_sha256:'1'.repeat(64)};
  const v3={id_propuesta:103,id_proceso:30,numero_version:3,estado:emitida?'presentada':'borrador',detalle:{total_inversion:5378000},pdf_sha256:'3'.repeat(64)};
  const estado={paso,propuestas:emitida?[v1,v3]:[v3],decisiones:[],eventos:[],cierres:[]};
  const originales=structuredClone(estado.propuestas);let respaldo;
  const peticiones=[];const r=(rows=[])=>({rows,rowCount:rows.length});
  const db={query:async(sql,params=[])=>{
    peticiones.push({sql,params});
    if(sql==='BEGIN'){respaldo=structuredClone(estado);return r();}
    if(sql==='COMMIT'){respaldo=null;return r();}
    if(sql==='ROLLBACK'){if(respaldo)Object.assign(estado,respaldo);return r();}
    if(sql.includes('FROM public.fve_proceso p'))return r([{id_proceso:30,id_mipyme:29,paso_actual:estado.paso,version_flujo:8,diagnostico_estado:'activo'}]);
    if(sql.startsWith('SELECT 1 FROM public.fve_cierre_negociacion'))return r(estado.cierres);
    if(sql.includes('FROM public.fve_propuesta_version')&&sql.includes("estado='presentada'"))return r(estado.propuestas.filter(p=>p.estado==='presentada').slice(-1));
    if(sql.includes('SELECT decision FROM public.fve_decision_propuesta'))return r(estado.decisiones.filter(d=>d.id_propuesta===params[0]).slice(-1));
    if(sql.includes('SELECT accion FROM public.fve_evento_negociacion'))return r(estado.eventos.filter(e=>String(e.detalle.id_propuesta)===params[1]&&['DECISION_CLIENTE','NEGOCIACION_REANUDADA'].includes(e.accion)).slice(-1));
    if(sql.includes('INSERT INTO public.fve_decision_propuesta')){const d={id_decision:String(estado.decisiones.length+1),id_propuesta:params[0],decision:params[1],observacion:params[2],created_by:params[3]};estado.decisiones.push(d);return r([d]);}
    if(sql.includes('INSERT INTO public.fve_cierre_negociacion')){estado.cierres.push({id_proceso:params[0],id_propuesta:params[1],tipo_cierre:'desistida',observacion:params[2],created_by:params[3]});return r();}
    if(sql.includes('UPDATE public.fve_proceso SET paso_actual')){estado.paso=params[1];return r();}
    if(sql.includes('INSERT INTO public.fve_evento_negociacion')){estado.eventos.push({accion:params[1],detalle:JSON.parse(params[2]),created_by:params[3]});return r();}
    throw Error('Consulta inesperada: '+sql);
  },connect:async()=>({query:(...a)=>db.query(...a),release(){}})};
  const c=crearControlador({db,acceso:async()=>acceso});
  async function llamar(accion,body){const res={code:200,data:null,status(n){this.code=n;return this;},json(x){this.data=x;return this;}};await c[accion]({params:{idProceso:'30'},user:{id_usuario:6,nombre_rol:'Asesor'},body},res);return res;}
  function sinCambiosFinancieros(){assert.deepEqual(estado.propuestas,originales);assert.ok(!peticiones.some(({sql})=>/\b(?:INSERT INTO|UPDATE|DELETE FROM) public\.(?:fve_financiamiento_propuesta|fve_viabilidad_propuesta|diagnostico|activo|fve_propuesta_version)\b/.test(sql)));}
  return {estado,llamar,sinCambiosFinancieros};
}
const decision=(d,observacion='',id=103)=>({id_propuesta:id,decision:d,observacion});
test('paso 5: interés sobre V3, conserva V1 y avanza al plan financiero sin aprobar crédito',async()=>{
 const f=escenario();const r=await f.llamar('decision',decision('interesado'));assert.equal(r.code,200);assert.equal(f.estado.paso,6);assert.deepEqual(f.estado.decisiones,[{id_decision:'1',id_propuesta:103,decision:'interesado',observacion:'',created_by:6}]);assert.equal(f.estado.eventos[0].detalle.id_propuesta,103);assert.equal(f.estado.eventos[0].detalle.id_decision,'1');assert.equal(f.estado.cierres.length,0);f.sinCambiosFinancieros();
});
test('paso 5: suspensión, reanudación explícita e interés conservan las dos decisiones',async()=>{
 const f=escenario();assert.equal((await f.llamar('decision',decision('suspendido','Necesita tiempo'))).code,200);assert.equal(f.estado.paso,5);assert.equal((await f.llamar('decision',decision('interesado'))).code,409);assert.equal(f.estado.decisiones.length,1);assert.equal((await f.llamar('reanudar',{id_propuesta:103})).code,200);assert.equal((await f.llamar('reanudar',{id_propuesta:103})).code,200);assert.equal(f.estado.eventos.filter(e=>e.accion==='NEGOCIACION_REANUDADA').length,1);assert.equal((await f.llamar('decision',decision('interesado'))).code,200);assert.equal(f.estado.paso,6);assert.deepEqual(f.estado.decisiones.map(d=>d.decision),['suspendido','interesado']);f.sinCambiosFinancieros();
});
test('paso 5: desistimiento comercial cierra sin generar aprobación o desembolso',async()=>{
 const f=escenario();assert.equal((await f.llamar('decision',decision('desinteresado','No desea comprar'))).code,200);assert.equal(f.estado.paso,8);assert.deepEqual(f.estado.cierres,[{id_proceso:30,id_propuesta:103,tipo_cierre:'desistida',observacion:'No desea comprar',created_by:6}]);assert.equal((await f.llamar('decision',decision('interesado'))).code,409);assert.equal(f.estado.decisiones.length,1);f.sinCambiosFinancieros();
});
test('paso 5: motivo obligatorio de suspensión y desistimiento también en API',async()=>{
 for(const d of ['suspendido','desinteresado']){const f=escenario();for(const m of ['', '   ',null,12])assert.equal((await f.llamar('decision',decision(d,m))).code,400);assert.equal(f.estado.decisiones.length,0);assert.equal(f.estado.cierres.length,0);f.sinCambiosFinancieros();}
});
test('paso 5: límite existente de 1500 caracteres, sin truncamiento silencioso',async()=>{
 const f=escenario();assert.equal((await f.llamar('decision',decision('interesado','x'.repeat(1501)))).code,400);assert.equal((await f.llamar('decision',decision('suspendido','x'.repeat(1500)))).code,200);assert.equal(f.estado.decisiones[0].observacion.length,1500);
});
test('paso 5: versión antigua o ausente no puede registrar decisión o reanudar',async()=>{
 const f=escenario();assert.equal((await f.llamar('decision',decision('interesado','',101))).code,409);assert.equal((await f.llamar('decision',{decision:'interesado'})).code,400);assert.equal((await f.llamar('reanudar',{id_propuesta:101})).code,409);assert.equal((await f.llamar('reanudar',{})).code,400);assert.equal(f.estado.decisiones.length,0);assert.equal(f.estado.eventos.length,0);
});
test('paso 5: propuesta sin emitir, paso equivocado, respuesta inválida y empresa ajena',async()=>{
 for(const [opts,code,body] of [[{emitida:false},409,decision('interesado')],[{paso:4},409,decision('interesado')],[{},400,decision('otro')],[{acceso:false},403,decision('interesado')]]){const f=escenario(opts);assert.equal((await f.llamar('decision',body)).code,code);assert.equal(f.estado.decisiones.length,0);}
});
test('paso 5: reanudaciones de otras versiones no habilitan una respuesta nueva',async()=>{
 const f=escenario();assert.equal((await f.llamar('decision',decision('suspendido','Espera'))).code,200);f.estado.eventos.push({accion:'NEGOCIACION_REANUDADA',detalle:{id_propuesta:101}});assert.equal((await f.llamar('decision',decision('interesado'))).code,409);assert.equal(f.estado.paso,5);f.sinCambiosFinancieros();
});
