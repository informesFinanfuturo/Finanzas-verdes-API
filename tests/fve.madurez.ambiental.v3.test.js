'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { catalogo, calificarV3, verificarCatalogo, enriquecerPreguntas } = require('../services/fveMadurezAmbientalV3');
const opciones = ['Sí','No','No aplica'];
const respuestas = (valor='Sí') => Object.fromEntries(catalogo.preguntas.filter(p=>!p.opcional).map(p=>[p.numero,{valor}]));
const clonar = x=>JSON.parse(JSON.stringify(x));
test('20 criterios puntuables y tres preguntas de contexto opcional',()=>{
  assert.equal(catalogo.preguntas.filter(p=>!p.opcional).length,20);
  assert.equal(catalogo.preguntas.filter(p=>p.opcional).length,3);
  for(const b of [1,3,4,5]) assert.equal(catalogo.preguntas.filter(p=>p.bloque===b).length,5);
  verificarCatalogo(catalogo.preguntas);
  assert.equal(enriquecerPreguntas(catalogo.preguntas)[5].criterio,'3.1');
});
test('todos Sí: AD-07 5',()=>assert.deepEqual(calificarV3(respuestas(),true),{puntajes:{1:5,3:5,4:5,5:5},indice:5}));
test('todos No: AD-07 0',()=>assert.deepEqual(calificarV3(respuestas('No'),true),{puntajes:{1:0,3:0,4:0,5:0},indice:0}));
test('ejemplo oficial 3 de 4: 3.8, un decimal',()=>{
 const r=respuestas('No'); for(const n of [6,7,8])r[n].valor='Sí'; r[10].valor='No aplica';
 assert.equal(calificarV3(r,true).puntajes[3],3.8);
});
test('excluir bloque completo N/A del promedio, no tratarlo como cero',()=>{
 const r=respuestas();for(const n of [6,7,8,9,10])r[n].valor='No aplica';for(const n of [11,12,13,14,15])r[n].valor='No';
 assert.deepEqual(calificarV3(r,true),{puntajes:{1:5,3:null,4:0,5:5},indice:3.33});
});
test('todos N/A: no hay índice, no división por cero',()=>assert.deepEqual(calificarV3(respuestas('No aplica'),true),{puntajes:{1:null,3:null,4:null,5:null},indice:null}));
test('borrador: criterio no respondido no cuenta como No ni N/A',()=>{const r=respuestas();delete r[1];assert.deepEqual(calificarV3(r),{puntajes:{3:5,4:5,5:5},indice:null});});
test('finalización exige los 20 criterios',()=>{const r=respuestas();delete r[20];assert.throws(()=>calificarV3(r,true),/5\.5/);});
test('contexto opcional no altera puntajes',()=>{const r=respuestas();r[21]={valor:'No'};r[22]={valor:'No aplica'};assert.equal(calificarV3(r,true).indice,5);});
test('rechaza criterios desconocidos y respuestas inválidas',()=>{assert.throws(()=>calificarV3({24:{valor:'Sí'}}));assert.throws(()=>calificarV3({1:{valor:5}}));});
test('detecta una versión adulterada',()=>{const q=clonar(catalogo.preguntas);q[0].texto='Otro';assert.throws(()=>verificarCatalogo(q));});
test('SQL contiene los 23 textos oficiales y es exclusivo de DEMO',()=>{
 const sql=fs.readFileSync(path.join(__dirname,'../migrations/20261127_fve_madurez_ambiental_v3.sql'),'utf8');
 for(const p of catalogo.preguntas) assert.ok(sql.includes(`(${p.numero}, ${p.bloque}, '${p.texto.replaceAll("'","''")}'`));
 assert.match(sql,/current_database\(\) <> 'finanzas_verdes_demo'/); assert.match(sql,/COMMIT;\s*$/);
 assert.doesNotMatch(sql,/UPDATE\s+public\.fve_visita_ambiental|DELETE\s+FROM\s+public\.fve_visita_ambiental/i);
});
// Exercise the actual controller in a transaction mock, including legacy save and payload tampering.
function controlador({version='HORECA-V3',estado='borrador',existing=false}={}){
 const legacy=Array.from({length:16},(_,i)=>({numero:i+1,bloque:[1,3,4,5][Math.min(3,Math.floor(i/4))],texto:'Anterior',tipo:'unica',opciones:['Sí','No'],opcional:false}));
 const preguntas=version==='HORECA-V3'?catalogo.preguntas:legacy;
 const calls=[];let guardado;
 const db={query:async(sql,args=[])=>{
  calls.push({sql,args});
  if(/SELECT\s+id_mipyme,\s+estado,\s+version_formulario/.test(sql))return {rowCount:1,rows:[{id_mipyme:1,estado,version_formulario:version}]};
  if(/SELECT codigo\s+FROM public\.fve_formulario_ambiental/.test(sql))return {rowCount:1,rows:[{codigo:version}]};
  if(sql.includes('FROM public.fve_pregunta_ambiental'))return {rowCount:preguntas.length,rows:preguntas};
  if(sql.includes('FROM public.activo'))return {rowCount:0,rows:[]};
  if(/(INSERT INTO|UPDATE) public\.fve_visita_ambiental/.test(sql)){
   guardado={id_evaluacion:1,version_formulario:version,puntajes:JSON.parse(args[1]),indice_ad07:args[3]};return {rowCount:1,rows:[guardado]};
  }
  return {rowCount:0,rows:[]};
 },release(){}};
 const pool={connect:async()=>db};const old=Module._load;
 Module._load=function(request,parent,isMain){if(request==='../db')return pool;if(request==='../services/accesoMipyme')return {accesoMipyme:async()=>true};return old.apply(this,arguments);};
 let c;try{delete require.cache[require.resolve('../controllers/ambiental.controller')];c=require('../controllers/ambiental.controller');}finally{Module._load=old;}
 const call=async body=>{let code=200,payload;const res={status(s){code=s;return this;},json(v){payload=v;return this;}};
  await c.guardarEvaluacion({params:existing?{idEvaluacion:1}:{idMipyme:1},user:{id_usuario:1},body},res);return {code,payload,guardado,calls};};
 return {call};
}
const cuerpo=(r,puntajes={},version='HORECA-V3',finalizar=true)=>({respuestas:r,puntajes,version_formulario:version,finalizar});
test('controlador guarda puntajes del servidor, no del cliente',async()=>{
 const r=await controlador().call(cuerpo(respuestas('No'),{1:5,3:5,4:5,5:5}));assert.equal(r.code,201);assert.equal(r.guardado.indice_ad07,0);assert.deepEqual(r.guardado.puntajes,{1:0,3:0,4:0,5:0});assert.ok(r.calls.some(x=>x.sql==='COMMIT'));
});
test('controlador exige versión V3 para prevenir envío de formularios antiguos',async()=>{
 const r=await controlador().call(cuerpo(respuestas(),{},'V1'));assert.equal(r.code,400);assert.ok(!r.guardado);assert.ok(r.calls.some(x=>x.sql==='ROLLBACK'));
});
test('controlador conserva calificación manual de borrador histórico V1',async()=>{
 const r=await controlador({version:'V1',existing:true}).call(cuerpo(Object.fromEntries(Array.from({length:16},(_,i)=>[i+1,{valor:'Sí'}])),{1:1,3:2,4:3,5:3},'V1'));
 assert.equal(r.code,200);assert.equal(r.guardado.indice_ad07,2.25);assert.deepEqual(r.guardado.puntajes,{1:1,3:2,4:3,5:3});
});
test('controlador impide editar una evaluación finalizada',async()=>{
 const r=await controlador({version:'V1',estado:'finalizada',existing:true}).call(cuerpo({}, {}, 'V1'));
 assert.equal(r.code,409);assert.ok(!r.guardado);assert.ok(r.calls.some(x=>x.sql==='ROLLBACK'));
});

test('migracion conserva el CHECK historico y limita la ampliacion a V3',()=>{
 const sql=fs.readFileSync(path.join(__dirname,'../migrations/20261127_fve_madurez_ambiental_v3.sql'),'utf8');
 assert.match(sql,/pg_get_expr\(c\.conbin,c\.conrelid\)/);
 assert.match(sql,/CASE WHEN codigo_formulario = %L THEN \(%s\) ELSE \(%s\) END/);
 assert.match(sql,/numero BETWEEN 1 AND 23/);
 assert.match(sql,/numero BETWEEN 21 AND 23 AND bloque=6 AND opcional/);
 assert.match(sql,/fve_pregunta_ambiental_numero_check_v3/);
});
test('migracion fuerza UTF8 y verifica acentos antes de escribir datos',()=>{
 const sql=fs.readFileSync(path.join(__dirname,'../migrations/20261127_fve_madurez_ambiental_v3.sql'),'utf8');
 assert.ok(sql.includes('\\encoding UTF8'));
 assert.ok(sql.includes("convert_to('Sí', 'UTF8') <> decode('53c3ad', 'hex')"));
 assert.ok(sql.indexOf('Codificacion incorrecta') < sql.indexOf('LOCK TABLE'));
});
