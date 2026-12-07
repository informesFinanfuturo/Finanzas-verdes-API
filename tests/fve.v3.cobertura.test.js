'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {completarCobertura,vincularActivosIA}=require('../services/diagnosticoCoberturaV3');
const {resumenV3,aplicarMetricasV3,beneficiosDeterministas}=require('../services/diagnosticoEvaluacionV3');
const actual=require('../config/prompts/catalogoPrompts');
const anterior=require('../config/prompts/historico/catalogo.v1');
const previoFacturas=require('../config/prompts/historico/catalogo.v2');
const {resolverSugerencia}=require('../services/diagnosticoSugerenciaCatalogo');
const VERSION='HORECA-V3-2026-11-19';
const A={id_activo:1,nombre:'Nevera 300 L',tipo:'Neveras',cantidad:1,datos_tecnicos:{tipo_refrigeracion:'domestica'}};
const B={id_activo:2,nombre:'Secadora 10 kg',tipo:'Secadoras',cantidad:1};
const C={id_activo:3,nombre:'Ventilador EC anterior',tipo:'Ventiladores',cantidad:1};
const disponible={disponible:true,estado:'activo',estado_proveedor:'activo',id_proveedor:1,nombre_proveedor:'Pruebas',precio_base:1000000};
const P={...disponible,id_item:10,nombre:'Nevera nueva',tipo_item:'Neveras',especificaciones:{tipo_refrigeracion:'domestica'},url_origen:'https://example.invalid/p10'};
const Q={...disponible,id_item:11,nombre:'Secadora nueva',tipo_item:'Secadoras'};
const R={...disponible,id_item:12,nombre:'Ventilador nuevo',tipo_item:'Ventiladores'};
const evaluar=(ctx,id,prod)=>({evaluacion_v3:{estado:prod.id_item===11?'pendiente_dato':prod.id_item===10?'no_alcanza_umbral':'elegible',ahorro_porcentual_minimo:prod.id_item===10?9:36},metricas:{inversion_total_requerida:1000000,reduccion_energia:prod.id_item===12?20:null,ahorro_economico_mensual:prod.id_item===12?18000:null}});
const diag={metricas:{activos:[{id_activo:1,nombre_activo:A.nombre,metricas:{}}],evidencia_catalogo:[{id_activo:1,id_item:10,activo_relacionado:A.nombre,producto:P.nombre,url:P.url_origen}]}};
test('prompts sin autorización conservan texto, esquema y formato',()=>{
 assert.deepEqual(actual.identificacionActivo([{codigo:'potencia'}]),anterior.identificacionActivo([{codigo:'potencia'}]));
 assert.deepEqual(previoFacturas.lecturaFactura,anterior.lecturaFactura);
 assert.equal(actual.PROMPT_REFERENCIAS,anterior.PROMPT_REFERENCIAS);
 assert.equal(actual.construirEstructurado({...actual.identificacionActivo([{codigo:'potencia'}]),contextData:{prueba:123}}),anterior.construirEstructurado({...anterior.identificacionActivo([{codigo:'potencia'}]),contextData:{prueba:123}}));
 assert.equal(previoFacturas.construirEstructurado({...previoFacturas.lecturaFactura,contextData:{prueba:123}}),anterior.construirEstructurado({...anterior.lecturaFactura,contextData:{prueba:123}}));
 assert.equal(actual.construirReferencias({dato:1}),anterior.construirReferencias({dato:1}));
});
test('diagnóstico: solo dos adiciones autorizadas y los dos identificadores',()=>{
 const d=structuredClone(actual.diagnostico);
 assert.equal(actual.versiones.diagnostico,'2.0.0');assert.equal(anterior.versiones.diagnostico,'1.0.0');
 const identidad='Cuando la información suministrada incluya identificadores únicos del activo y del producto del catálogo, utilízalos para establecer la correspondencia exacta entre ambos.\n\nNo establezcas asociaciones entre activos y productos únicamente por similitud de nombres cuando sus identificadores estén disponibles.';
 const coherencia='Los valores numéricos presentados en los resúmenes y detalles deben ser coherentes con las métricas individuales reportadas en la respuesta estructurada.\n\nNo presentes cifras agregadas que contradigan los resultados individuales. Cuando no sea posible determinar un valor con suficiente evidencia, evita cuantificarlo.';
 for(const text of [identidad,coherencia]){assert.ok(d.rules.some(r=>r.includes(text)));d.rules=d.rules.map(r=>r.replace('\n\n'+text,''));}
 assert.equal(d.outputSchemaExample.evidencia_catalogo[0].id_activo,null);assert.equal(d.outputSchemaExample.evidencia_catalogo[0].id_item,null);
 delete d.outputSchemaExample.evidencia_catalogo[0].id_activo;delete d.outputSchemaExample.evidencia_catalogo[0].id_item;
 assert.deepEqual(d,anterior.diagnostico);
});
test('cobertura completa ante omisiones de IA y exclusión de no elegibles de totales',()=>{
 const c=completarCobertura(diag,[A,B,C],[P,Q,R],{}, {evaluar});
 assert.deepEqual(c.activos.map(a=>a.id_activo),[1,2,3]);assert.deepEqual(c.alternativas.map(a=>a.evaluacion_v3.estado),['no_alcanza_umbral','pendiente_dato','elegible']);
 assert.equal(c.activos[1].origen_analisis,'inventario');assert.equal(c.activos[1].confianza,null);
 const m={activos:c.activos};aplicarMetricasV3(m,c.alternativas);assert.equal(m.inversion_total_requerida,1000000);assert.equal(m.ahorro_economico_mensual,18000);
});
test('IA sin recomendaciones no impide evaluar',()=>{const c=completarCobertura({metricas:{}},[A,B,C],[P,Q,R],{}, {evaluar});assert.equal(c.activos.length,3);assert.equal(c.alternativas.length,3);});
test('alternativa elegible sustituye sugerencia no elegible',()=>{const p={...P,id_item:14,nombre:'Nevera mejor',url_origen:'https://example.invalid/p14'};const c=completarCobertura(diag,[A],[P,p],{}, {evaluar});assert.equal(c.alternativas[0].id_item,14);});
test('empate técnico y económico requiere decisión; producto deshabilitado no se evalúa',()=>{const p={...P,id_item:15,nombre:'Nevera igual'};const q={...P,id_item:16,nombre:'Nevera igual 2'};const c=completarCobertura({metricas:{}},[A],[p,q,{...P,id_item:17,disponible:false}],{}, {evaluar});assert.equal(c.alternativas.length,0);assert.equal(c.activos[0].estado_cobertura,'seleccionar_alternativa_elegible');});
test('activo sin producto no desaparece',()=>{const c=completarCobertura({metricas:{}},[A],[],{}, {evaluar});assert.equal(c.activos.length,1);assert.equal(c.activos[0].estado_cobertura,'sin_alternativas');});
test('IDs contradictorios no vinculan un activo equivocado',()=>{assert.deepEqual(vincularActivosIA([{id_activo:2,nombre_activo:A.nombre},{id_activo:99,nombre_activo:A.nombre}], [A,B]),[]);assert.equal(vincularActivosIA([{nombre_activo:A.nombre}], [A,B]).length,1);});
test('ID de producto desambigua; ID incorrecto no cae en búsqueda por nombre',()=>{const p={...P,id_item:20};const d=structuredClone(diag);assert.equal(resolverSugerencia({diagnostico:d,idActivo:1,alternativas:[P,p]}).id_item,10);d.metricas.evidencia_catalogo[0].id_item=999;assert.equal(resolverSugerencia({diagnostico:d,idActivo:1,alternativas:[P,p]}),null);});
test('resumen ignora inversiones no elegibles y conserva métricas desconocidas',()=>{const n={evaluacion_v3:{estado:'no_alcanza_umbral'},metricas:{inversion_total_requerida:1000,ahorro_economico_mensual:100}};const e={evaluacion_v3:{estado:'elegible'},metricas:{inversion_total_requerida:2000,ahorro_economico_mensual:50}};assert.equal(resumenV3([e,n]).inversion_total_requerida,2000);assert.equal(resumenV3([e,n]).ahorro_economico_mensual,50);assert.equal(resumenV3([e,{...e,metricas:{...e.metricas,ahorro_economico_mensual:null}}]).ahorro_economico_mensual,null);});
test('beneficios siguen selección confirmada y no cifras de IA',()=>{const m={activos:[{id_activo:1,nombre_activo:A.nombre}],alternativas_preseleccionadas:[{id_activo:1,evaluacion_v3:{estado:'elegible'},metricas:{reduccion_energia:485}}],alternativas_seleccionadas:[{id_activo:1,evaluacion_v3:{estado:'elegible'},metricas:{reduccion_energia:40}}]};const b=beneficiosDeterministas(m);assert.match(b.detalle,/40 kWh/);assert.doesNotMatch(b.detalle,/485/);});

const fixtures=[[{"codigo":"AIRES_ACONDICIONADOS","tipo":"Climatización","nombre":"DEMO Aire acondicionado FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"capacidad_actual_btu_h":12000,"consumo_actual_kwh_mes":100},"producto":"DEMO Aire acondicionado FVE002 reemplazo","tipo_item":"Aire acondicionado FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"AIRES_ACONDICIONADOS-N","capacidad_btu_h":12000,"tecnologia":"Inverter","consumo_kwh_mes":90},"perfil":null,"expected":"no_alcanza_umbral"},{"codigo":"HORNOS","tipo":"Hornos","nombre":"DEMO Horno electrico FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"capacidad_actual_l":150,"energia_anterior":"Electricidad","consumo_actual_kwh_mes":100},"producto":"DEMO Horno electrico FVE002 reemplazo","tipo_item":"Horno electrico FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"HORNOS-N","capacidad_litros":150,"tipo_horno":"Electrico","consumo_kwh_mes":60},"perfil":null,"expected":"elegible"},{"codigo":"TELEVISORES","tipo":"Televisores","nombre":"DEMO Televisor FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"tamano_actual_pulgadas":40,"potencia_anterior_w":100},"producto":"DEMO Televisor FVE002 reemplazo","tipo_item":"Televisor FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"TELEVISORES-N","tamano_pulgadas":40,"potencia_w":80},"perfil":{"version":1,"tipo_activo":"Televisores","modo":"horas","mediciones":{"horas_uso_dia":8},"fuente":"declarado_empresa","metodologia":"SV_V3"},"expected":"elegible"},{"codigo":"MICROONDAS_VITRINAS","tipo":"Microondas","nombre":"DEMO Microondas FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"potencia_anterior_w":1000},"producto":"DEMO Microondas FVE002 reemplazo","tipo_item":"Microondas FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"MICROONDAS_VITRINAS-N","subtipo_equipo":"Microondas","potencia_w":820},"perfil":null,"expected":"no_alcanza_umbral"},{"codigo":"EXTRACTORES","tipo":"Extractores","nombre":"DEMO Extractor FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"caudal_aire_actual_m3_h":500,"potencia_anterior_w":100},"producto":"DEMO Extractor FVE002 reemplazo","tipo_item":"Extractor FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"EXTRACTORES-N","caudal_aire_m3_h":600,"potencia_w":60,"tecnologia_motor":"EC"},"perfil":{"version":1,"tipo_activo":"Extractores","modo":"horas","mediciones":{"horas_uso_dia":8},"fuente":"declarado_empresa","metodologia":"SV_V3"},"expected":"pendiente_dato"},{"codigo":"BATIDORAS_MOLINOS","tipo":"Batidoras y molinos","nombre":"DEMO Batidora FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"capacidad_actual_l":5,"potencia_anterior_w":500},"producto":"DEMO Batidora FVE002 reemplazo","tipo_item":"Batidora FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"BATIDORAS_MOLINOS-N","capacidad_l":5,"potencia_w":300,"tecnologia_motor":"EC"},"perfil":{"version":1,"tipo_activo":"Batidoras y molinos","modo":"horas","mediciones":{"horas_uso_dia":2},"fuente":"declarado_empresa","metodologia":"SV_V3"},"expected":"elegible"},{"codigo":"SANITARIOS","tipo":"Sanitarios","nombre":"DEMO Sanitario FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"descarga_anterior_l":12},"producto":"DEMO Sanitario FVE002 reemplazo","tipo_item":"Sanitario FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"SANITARIOS-N","descarga_l":4.8},"perfil":null,"expected":"elegible"},{"codigo":"GRIFERIA","tipo":"Grifos","nombre":"DEMO Grifo FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"tipo_punto_agua":"Cocina","caudal_anterior_l_min":12},"producto":"DEMO Grifo FVE002 reemplazo","tipo_item":"Grifo FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"GRIFERIA-N","caudal_l_min":6},"perfil":null,"expected":"elegible"},{"codigo":"REDUCTORES_CAUDAL","tipo":"Reductores de caudal","nombre":"DEMO Reductor de caudal FVE002 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":300,"tipo_punto_agua":"Lavamanos","caudal_anterior_l_min":12},"producto":"DEMO Reductor de caudal FVE002 reemplazo","tipo_item":"Reductor de caudal FVE002","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"REDUCTORES_CAUDAL-N","caudal_l_min":8},"perfil":null,"expected":"no_elegible"}],[{"codigo":"LAVADORAS","tipo":"Lavadoras","nombre":"DEMO Lavadora FVE003 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":365,"capacidad_actual_kg":10,"consumo_actual_kwh_ciclo":2},"producto":"DEMO Lavadora FVE003 reemplazo","tipo_item":"Lavadora FVE003","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"LAVADORAS-N","capacidad_kg":10,"consumo_kwh_ciclo":1,"clase_retiq":"A","reglamento_retiq":"2026","factor_energia":160,"tecnologia":"Automática"},"perfil":{"version":1,"tipo_activo":"Lavadoras","modo":"horas","mediciones":{"ciclos_semana":14},"fuente":"declarado_empresa","metodologia":"SV_V3"},"expected":"elegible"},{"codigo":"SECADORAS","tipo":"Secadoras","nombre":"DEMO Secadora FVE003 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":365,"capacidad_actual_kg":10,"consumo_actual_kwh_ciclo":3},"producto":"DEMO Secadora FVE003 reemplazo","tipo_item":"Secadora FVE003","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"SECADORAS-N","capacidad_kg":10},"perfil":{"version":1,"tipo_activo":"Secadoras","modo":"horas","mediciones":{"ciclos_semana":14},"fuente":"declarado_empresa","metodologia":"SV_V3"},"expected":"pendiente_dato"},{"codigo":"CALENTADORES_AGUA","tipo":"Calentadores de agua","nombre":"DEMO Calentador de agua FVE003 anterior","cantidad":1,"anterior":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","dias_anio":365,"capacidad_actual_l":100,"tecnologia_anterior":"Resistencia electrica de acumulacion","energia_anterior":"Electricidad","potencia_anterior_w":2000},"producto":"DEMO Calentador de agua FVE003 reemplazo","tipo_item":"Calentador de agua FVE003","precio":1000000,"nuevo":{"fuente_ficha_tecnica":"FICHA FICTICIA DEMO FVE-SV3; no certificacion real","marca":"FVE DEMO","modelo":"CALENTADORES_AGUA-N","capacidad_l":100,"tecnologia":"Bomba de calor","consumo_kwh_dia":3},"perfil":null,"expected":"elegible"}]];
for(const [n,grupo] of fixtures.entries())test('Motor real, empresa '+(n+2)+': cobertura completa con Gemini vacío',()=>{
 const activos=grupo.map((x,i)=>({id_activo:i+1,nombre:x.nombre,tipo:x.tipo,cantidad:x.cantidad,datos:{fve_perfil_uso:x.perfil},codigo_taxonomia:x.codigo,datos_tecnicos:x.anterior,version_regla:VERSION,habilitada:true,codigo_ciiu:n===0?'5611':'5511',municipio:'Manizales'}));
 const productos=grupo.map((x,i)=>({...disponible,id_item:i+100,nombre:x.producto,tipo_item:x.tipo_item,precio_base:x.precio,especificaciones:x.nuevo}));
 const ctx={activos:new Map(activos.map(a=>[a.id_activo,a])),tarifas:{energia:{valor:900},agua:{valor:5500}}};
 const c=completarCobertura({metricas:{}},activos,productos,ctx);
 assert.equal(c.activos.length,grupo.length);assert.equal(c.alternativas.length,grupo.length);
 for(const [i,x] of grupo.entries())assert.equal(c.alternativas.find(a=>a.id_activo===i+1)?.evaluacion_v3.estado,x.expected,x.codigo);
});

test('controlador: inventario del servidor completo, incluso si el cliente y Gemini omiten activos',async()=>{
 const grupo=fixtures[1];
 const inventario=grupo.map((x,i)=>({id_activo:i+1,nombre:x.nombre,tipo:x.tipo,cantidad:x.cantidad,datos:{fve_perfil_uso:x.perfil},codigo_taxonomia:x.codigo,datos_tecnicos:x.anterior,version_regla:VERSION,habilitada:true,codigo_ciiu:'5511',municipio:'Manizales'}));
 const catalogo=grupo.map((x,i)=>({...disponible,id_item:i+100,nombre:x.producto,tipo_item:x.tipo_item,precio_base:x.precio,especificaciones:x.nuevo}));
 let insertado,contexto,commit=false;
 const client={async query(sql,args){
  if(sql==='BEGIN'||sql==='ROLLBACK')return {rows:[]};
  if(sql==='COMMIT'){commit=true;return {rows:[]};}
  if(sql.includes('SELECT id_mipyme FROM mipyme'))return {rowCount:1,rows:[{id_mipyme:88}]};
  if(sql.includes('SELECT id_activo,nombre,tipo,marca,modelo,cantidad,descripcion,datos')){assert.deepEqual(args,[88]);return {rowCount:3,rows:inventario};}
  if(sql.includes('FROM public.item_catalogo'))return {rows:catalogo};
  if(sql.includes('FROM public.activo a JOIN public.mipyme')){assert.deepEqual(args,[88,[1,2,3]]);return {rows:inventario};}
  if(sql.includes('FROM public.consumo'))return {rows:[{tipo:'Energía',costo_unitario:900}]};
  if(sql.includes('INSERT INTO diagnostico')){insertado=args;return {rows:[{id_diagnostico:1,metricas:args[5],beneficios:args[2]}]};}
  throw Error('SQL inesperado: '+sql);
 },release(){}};
 const Module=require('node:module'),load=Module._load;
 const file=require.resolve('../controllers/diagnostico.controller');
 Module._load=function(name,parent,isMain){
  if(parent?.filename===file){
   if(name==='../db')return {connect:async()=>client};
   if(name==='../services/iaService')return {AIServiceError:class extends Error{},askAIStructured:async req=>{contexto=req.contextData;return {titulo:'Prueba',problema:{},beneficios:{detalle:'485 kWh'},metricas:{activos:[]},evidencia_catalogo:[]};}};
   if(name==='../services/accesoMipyme')return {accesoMipyme:async()=>true};
  }
  return load.apply(this,arguments);
 };
 try{
  delete require.cache[file]; const {generarYSyncDiagnosticos}=require(file);
  const res={code:0,body:null,status(n){this.code=n;return this;},json(v){this.body=v;return this;}};
  await generarYSyncDiagnosticos({body:{id_mipyme:88,activos:[{id_activo:1}]},user:{id_usuario:1}},res);
  assert.equal(res.code,200);assert.equal(commit,true);assert.equal(contexto.activos.length,3);
  assert.equal(insertado[5].activos.length,3);assert.equal(insertado[5].version_prompt_diagnostico,'2.0.0');
  assert.equal(insertado[5].alternativas_preseleccionadas.find(a=>a.id_activo===2).evaluacion_v3.estado,'pendiente_dato');
  assert.doesNotMatch(insertado[2].detalle,/485/);
 }finally{Module._load=load;delete require.cache[file];}
});
