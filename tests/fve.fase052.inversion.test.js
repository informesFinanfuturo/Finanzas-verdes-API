'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const sv=require('../services/fveSeleccionV3');
const motor=require('../services/diagnosticoEvaluacionV3');
const negocio=require('../services/fveNegocio');
const inv=require('../services/fveInversionV3');
const pdf=require('../services/fvePdf');
const load=Module._load;
Module._load=function(request,parent,isMain){
 if(request==='../db'&&/fve\.(seleccion|negociacion)\.controller\.js$/.test(parent?.filename??''))return {};
 if(request==='../services/fvePdf'&&/fve\.negociacion\.controller\.js$/.test(parent?.filename??''))return {generarPdfPropuesta:async()=>({buffer:Buffer.from('%PDF mock'),sha256:'a'.repeat(64),paginas:1})};
 return load.call(this,request,parent,isMain);
};
const seleccion=require('../controllers/fve.seleccion.controller').crearControlador;
const negociacion=require('../controllers/fve.negociacion.controller').crearControlador;
Module._load=load;
const fuente={fuente_ficha_tecnica:'Ficha DEMO verificada en el escenario'};
const empresa={codigo_ciiu:'5611',municipio:'Manizales',horario_operacion:{confirmado:true,dias:{lunes:{inicio:'08:00',fin:'18:00'}}}};
const perfil=(mediciones)=>({metodologia:'SV_V3',modo:'horas',mediciones});
const activo=(id_activo,nombre,tipo,cantidad,codigo_taxonomia,datos_tecnicos,mediciones)=>({id_activo,nombre,tipo,cantidad,codigo_taxonomia,
 datos_tecnicos:{...fuente,dias_anio:300,...datos_tecnicos},datos:{fve_perfil_uso:perfil(mediciones)},tipo_intervencion:'reemplazo',version_regla:motor.VERSION,habilitada:true,...empresa});
const producto=(id_item,nombre,tipo_item,precio_base,especificaciones)=>({id_item,nombre,tipo_item,precio_base,especificaciones:{...fuente,...especificaciones},
 disponible:true,estado:'activo',estado_proveedor:'activo',id_proveedor:77,nombre_proveedor:'Proveedor DEMO'});
function escenario(){
 const activos=[activo(1,'Luminarias incandescentes 60 W','Luminarias',12,'LUMINARIAS',{tecnologia_anterior:'Incandescente',potencia_anterior_w:60},{horas_uso_dia:10}),
 activo(2,'Ventiladores convencionales','Ventiladores',2,'VENTILADORES',{caudal_aire_actual_m3_h:500,potencia_anterior_w:100},{horas_uso_dia:10}),
 activo(3,'Lavavajillas industrial','Lavavajillas',1,'LAVAVAJILLAS_INDUSTRIAL',{consumo_actual_l_ciclo:10,consumo_actual_kwh_ciclo:2},{ciclos_dia:4})];
 const productos=[producto(11,'Luminaria LED 10 W','Luminarias',18000,{tecnologia:'LED',potencia_w:10}),
 producto(12,'Ventilador EC','Ventiladores',240000,{tecnologia_motor:'EC',potencia_w:60,caudal_aire_m3_h:500}),
 producto(13,'Lavavajillas industrial 5 L','Lavavajillas',4200000,{consumo_l_ciclo:5,consumo_kwh_ciclo:1}),
 producto(14,'Luminaria LED 12 W','Luminarias',16000,{tecnologia:'LED',potencia_w:12}),
 producto(15,'Luminaria incandescente','Luminarias',5000,{tecnologia:'Incandescente',potencia_w:60}),
 producto(16,'Luminaria sin ficha','Luminarias',7000,{fuente_ficha_tecnica:'',tecnologia:'LED',potencia_w:10}),
 {...producto(17,'Luminaria LED no disponible','Luminarias',15000,{tecnologia:'LED',potencia_w:9}),disponible:false}];
 productos.push(producto(21,'Adecuación eléctrica 220 V','Instalación',100000,{}),producto(22,'Mesa de acero','Electrodoméstico',250000,{}),producto(23,'Ventilador sin ficha','Ventiladores',120000,{fuente_ficha_tecnica:'',tecnologia_motor:'EC'}));
 const refs={ids_facturas:[101,102],tarifas:{energia:{valor:966.6785,id_consumo:101,mes_referencia:'2026-06'},agua:{valor:4312.22,id_consumo:102,mes_referencia:'2026-06'}},lineas_base:{energia:{consumo_mensual_promedio:992.666667},agua:{consumo_mensual_promedio:26.833333}}};
 const ctx={activos:new Map(activos.map(a=>[a.id_activo,a])),tarifas:refs.tarifas};
 const alternativas=activos.map((a,i)=>({id_activo:a.id_activo,id_item:productos[i].id_item,cantidad_activo:a.cantidad,...motor.evaluarProducto(ctx,a.id_activo,productos[i])}));
 const m={version_motor_diagnostico:motor.VERSION,activos:activos.map(a=>({id_activo:a.id_activo})),activos_seleccionados:[1,2,3],alternativas_seleccionadas:alternativas,referencias_facturas_v3:refs};
 const p={id_proceso:7,id_mipyme:4,id_diagnostico:24,paso_actual:2,version_flujo:8,estado:'en_preparacion',estado_diagnostico:'activo',diagnostico_estado:'activo',nombre_mipyme:'FVE004',contexto_inicio:{diagnostico:{metricas:structuredClone(m)},activos:structuredClone(activos)},metricas_actuales:m};
 const base=structuredClone(p.contexto_inicio);
 const state={taxonomia:[...require('../services/fveMotorElegibilidadV3').CATEGORIAS].map(codigo=>({codigo,version_regla:motor.VERSION,habilitada:true})),p,activos,productos,eventos:[],guardadas:[],propuesta:null,queries:[],cerrado:false,decision:null,fin:null,via:null,backup:null,baseReal:'finanzas_verdes_demo'};
 const res=(rows=[])=>({rowCount:rows.length,rows});
 const db={query:async(sql,params=[])=>{
  state.queries.push(sql);
  if(sql.startsWith('BEGIN')){state.backup=structuredClone({guardadas:state.guardadas,eventos:state.eventos,paso:p.paso_actual,propuesta:state.propuesta,decision:state.decision,fin:state.fin,via:state.via,cerrado:state.cerrado});return res();}
  if(sql==='ROLLBACK'){if(state.backup){const b=state.backup;state.guardadas=b.guardadas;state.eventos=b.eventos;p.paso_actual=b.paso;state.propuesta=b.propuesta;state.decision=b.decision;state.fin=b.fin;state.via=b.via;state.cerrado=b.cerrado;}return res();}
  if(sql==='COMMIT'){state.backup=null;return res();}
  if(sql==='SELECT current_database() AS db')return res([{db:state.baseReal}]);
  if(sql.includes('FROM public.fve_proceso p'))return res([p]);
  if(sql.includes('FROM public.fve_cierre_negociacion'))return res(state.cerrado?[{id_cierre:1}]:[]);
  if(sql.includes('FROM public.activo a JOIN public.mipyme'))return res(activos.filter(a=>params[1].includes(a.id_activo)));
  if(sql.includes('FROM public.consumo'))return res([]); // source references must come from diagnostic, not current invoice state
  if(sql.includes('FROM public.activo')&&!sql.includes('JOIN public.activo'))return res(activos.filter(a=>params[1].includes(a.id_activo)));
  if(sql.includes('FROM public.item_catalogo i JOIN')||sql.includes('FROM public.item_catalogo i\n'))return res(productos.filter(a=>params[0]?params[0].includes(a.id_item):a.disponible).map(a=>({...a,proveedor_estado:a.estado_proveedor})));
  if(sql.includes('SELECT codigo_ciiu,municipio,horario_operacion FROM public.mipyme'))return res([empresa]);
  if(sql.includes('SELECT codigo,version_regla,habilitada FROM public.fve_taxonomia_activo'))return res(state.taxonomia);
  if(sql.includes('SELECT id_evento,detalle FROM public.fve_evento_negociacion'))return res(state.eventos.filter(e=>e.accion===params[1]&&(params[2]==null||String(e.detalle.id_propuesta)===params[2])).slice(-1));
  if(sql.includes('INSERT INTO public.fve_evento_negociacion')){const e={id_evento:String(state.eventos.length+1),accion:params[1],detalle:JSON.parse(params[2])};state.eventos.push(e);return res([e]);}
  if(sql.startsWith('DELETE FROM public.fve_seleccion_linea')){state.guardadas=[];return res();}
  if(sql.includes('INSERT INTO public.fve_seleccion_linea')){state.guardadas.push({id_activo:params[1],id_item:params[2],cantidad:params[3],origen:params[4]});return res();}
  if(sql.includes('count(*)::integer AS n FROM public.fve_seleccion_linea'))return res([{n:state.guardadas.length}]);
  if(sql.includes('FROM public.fve_seleccion_linea s'))return res(state.guardadas.map(l=>{
    const a=activos.find(a=>a.id_activo===l.id_activo),i=productos.find(i=>i.id_item===l.id_item);
    return {...l,activo_nombre:a.nombre,activo_tipo:a.tipo,cantidad_existente:a.cantidad,producto_nombre:i.nombre,tipo_item:i.tipo_item,
      precio_base:i.precio_base,especificaciones:i.especificaciones,disponible:i.disponible,producto_estado:i.estado,id_proveedor:i.id_proveedor,
      proveedor_nombre:i.nombre_proveedor,proveedor_estado:i.estado_proveedor,estado_ambiental:'pendiente_dato'};
  }));
  if(sql.includes('FROM public.fve_seleccion_linea'))return res(structuredClone(state.guardadas));
  if(sql.includes('UPDATE public.fve_proceso SET paso_actual')){p.paso_actual=Number(sql.match(/paso_actual=(\d+)/)?.[1]??params[1]);return res();}
  if(sql.includes('INSERT INTO public.audit_log'))return res();
  if(sql.includes('SELECT id_evento,accion,detalle,created_by,created_at'))return res(state.eventos.slice().reverse());
  if(sql.includes('FROM public.fve_propuesta_version'))return res(state.propuesta?[state.propuesta]:[]);
  if(sql.includes('INSERT INTO public.fve_propuesta_version')){state.propuesta={id_propuesta:9,numero_version:params[1],estado:'borrador',detalle:JSON.parse(params[2]),total_inversion:params[3]};return res([state.propuesta]);}
  if(sql.includes('UPDATE public.fve_propuesta_version SET detalle')){state.propuesta={...state.propuesta,detalle:JSON.parse(params[1]),total_inversion:params[2]};return res([state.propuesta]);}
  if(sql.includes("UPDATE public.fve_propuesta_version SET estado='presentada'")){state.propuesta.estado='presentada';state.propuesta.pdf_sha256=params[2];return res([state.propuesta]);}
  if(sql.includes('FROM public.fve_decision_propuesta d JOIN'))return res(state.decision?[state.decision]:[]);
  if(sql.includes('FROM public.fve_financiamiento_propuesta f JOIN'))return res(state.fin?[state.fin]:[]);
  if(sql.includes('FROM public.fve_viabilidad_propuesta v JOIN'))return res(state.via?[state.via]:[]);
  if(sql.includes('SELECT decision FROM public.fve_decision_propuesta'))return res(state.decision?.id_propuesta===params[0]?[state.decision]:[]);
  if(sql.includes('INSERT INTO public.fve_decision_propuesta')){state.decision={id_propuesta:params[0],decision:params[1]};return res([state.decision]);}
  if(sql.includes('FROM public.fve_financiamiento_propuesta'))return res(state.fin?.id_propuesta===params[0]?[state.fin]:[]);
  if(sql.includes('FROM public.fve_viabilidad_propuesta'))return res(state.via?.id_propuesta===params[0]?[state.via]:[]);
  if(sql.includes('INSERT INTO public.fve_financiamiento_propuesta')){state.fin={id_financiamiento:3,id_propuesta:params[0],modalidad:params[1],recursos_propios:String(params[2]),credito_solicitado:String(params[3]),observacion:params[4]};return res([state.fin]);}
  if(sql.includes('INSERT INTO public.fve_viabilidad_propuesta')){state.via={id_viabilidad:4,id_propuesta:params[0],estado:params[1],recursos_propios_confirmados:params[2],estado_credito:params[3],monto_credito_aprobado:String(params[4]),referencia_soporte:params[5],observacion:params[6]};return res([state.via]);}
  if(sql.includes('INSERT INTO public.fve_cierre_negociacion')){state.cerrado=true;return res([{id_cierre:1}]);}
  throw Error('Consulta no simulada: '+sql);
 },connect:async()=>({query:(...a)=>db.query(...a),release(){}})};
 return {state,db,p,m,activos,productos,base,lineas:[{id_activo:1,id_item:11,cantidad:12},{id_activo:2,id_item:12,cantidad:2},{id_activo:3,id_item:13,cantidad:1}]};
}
const req=lineas=>({params:{idProceso:'7'},user:{id_usuario:6},body:{lineas}});
const respuesta=()=>({code:200,data:null,status(n){this.code=n;return this;},json(x){this.data=x;return this;}});
async function call(fn,lineas){const r=respuesta();await fn(req(lineas),r);return r;}
const sc=f=>seleccion({db:f.db,acceso:async()=>true});
const nc=f=>negociacion({db:f.db,acceso:async()=>true});
async function evaluar(f,lineas=f.lineas){return sv.evaluarLineas(f.db,f.p,sv.metricasOrigen(f.p),lineas,new Map(f.activos.map(a=>[a.id_activo,a])),new Map(f.productos.map(a=>[a.id_item,a])));}
const parcial=f=>f.lineas.map(l=>l.id_activo===1?{...l,cantidad:6}:l);
const close=(a,b)=>assert.ok(Math.abs(a-b)<0.00001,`${a} vs ${b}`);

const E=(extra={})=>({tipo:'expansion',id_item:12,cantidad:1,espacio_instalacion:'Comedor ampliado',...extra});
const C=(extra={})=>({tipo:'complementario',id_item:21,cantidad:1,tipo_costo:'adecuacion_electrica',vinculo_verde:'R:3',justificacion:'Conexión requerida para instalar lavavajillas',...extra});
const N=(extra={})=>({tipo:'no_verde',id_item:22,cantidad:1,justificacion:'Mesa auxiliar del proyecto',...extra});
const mixed=()=>[E(),C(),N()];
async function body(fn,b,rol='Asesor'){const r=respuesta();await fn({...req([]),user:{id_usuario:6,nombre_rol:rol},body:b},r);return r;}
async function confirmed(f,empty=false){const r=await body(sc(f).confirmarSeleccion,{lineas:empty?[]:f.lineas,...(empty?{sin_reemplazos:true}:{})});assert.equal(r.code,200,JSON.stringify(r.data));}
async function review(f,lineas){return body(nc(f).revisarAdicionales,{lineas_adicionales:lineas});}
async function prepare(f,lineas){return body(nc(f).prepararPropuesta,{lineas_adicionales:lineas});}
function ok(r){assert.equal(r.code,200,JSON.stringify(r.data));return r.data;}
test('mezcla FVE004: precios del catálogo, complemento vinculado y expansión sin ahorro',async()=>{
 const f=escenario();await confirmed(f);const prev=structuredClone(f.state.eventos);const x=ok(await review(f,[E({precio_unitario:1,ahorro_estimado_anual:5000}),C(),N()]));
 assert.deepEqual(f.state.eventos,prev);assert.equal(f.state.propuesta,null);
 const r=x.clasificacion_inversion;assert.equal(r.total_inversion,5486000);assert.equal(r.activos_verdes,5136000);assert.equal(r.costos_complementarios,100000);assert.equal(r.activos_no_verdes,250000);assert.equal(r.componente_verde_potencial,5236000);close(r.porcentaje_verde_potencial,5236000/5486000*100);assert.equal(r.puede_confirmarse,true);
 const l=x.adicionales_evaluados[0];assert.equal(l.id_activo,null);assert.equal(l.estado_ambiental,'elegible');assert.equal(l.ahorro_estimado_anual,null);assert.equal(l.metricas.reduccion_energia,null);assert.equal(l.metricas.reduccion_carbono,null);assert.equal(l.ra07,null);assert.equal(l.precio_unitario,240000);
});
test('borrador mixto conserva RA05/RA07 y diagnóstico, con clasificación proyectada',async()=>{
 const f=escenario();await confirmed(f);const event=structuredClone(f.state.eventos[0]);const d=ok(await prepare(f,mixed())).propuesta.detalle;
 assert.equal(d.lineas.length,6);assert.equal(d.total_inversion,5486000);assert.equal(d.resumen.reduccion_energia,270);assert.equal(d.resumen.reduccion_agua,.5);assert.deepEqual(d.control_ra05,event.detalle.control_ra05);assert.deepEqual(d.lineas[0].ra07,event.detalle.lineas[0].ra07);assert.equal(d.clasificacion_inversion.estado,'proyectado');assert.deepEqual(f.state.eventos[0],event);assert.deepEqual(f.p.contexto_inicio,f.base);assert.ok(!f.state.queries.some(x=>/UPDATE public\.(diagnostico|activo)\b/.test(x)));assert.equal(inv.verificarCierre(d),'');
});
test('expansión sola explícita sin inventario ficticio; necesita al menos un verde',async()=>{
 const f=escenario();assert.equal((await call(sc(f).confirmarSeleccion,[])).code,400);await confirmed(f,true);assert.equal(f.state.guardadas.length,0);assert.equal((await prepare(f,[N()])).code,422);const d=ok(await prepare(f,[E()])).propuesta.detalle;assert.equal(d.total_inversion,240000);assert.equal(d.lineas.length,1);assert.equal(d.resumen.reduccion_energia,null);assert.equal(d.lineas[0].ra07,null);assert.equal(inv.verificarCierre(d),'');assert.equal(f.activos.length,3);
});
test('expansión sin criterio autónomo o ficha técnica no se declara verde',async()=>{
 for(const id_item of [11,23,22]){const f=escenario();await confirmed(f);const x=ok(await review(f,[E({id_item})]));assert.equal(x.adicionales_evaluados[0].clasificacion_inversion,'pendiente');assert.equal(x.clasificacion_inversion.puede_confirmarse,false);assert.equal((await prepare(f,[E({id_item})])).code,422);}
});
test('complementos solo para verdes incluidos, no equipos disfrazados de costo',async()=>{
 const f=escenario();await confirmed(f);for(const c of [C({vinculo_verde:'E:12'}),C({id_item:22}),C({vinculo_verde:'R:999'})]){const x=ok(await review(f,[c]));assert.equal(x.adicionales_evaluados[0].clasificacion_inversion,'pendiente');assert.equal((await prepare(f,[c])).code,422);}
 const x=ok(await review(f,[C({vinculo_verde:'E:12'}),E()]));assert.equal(x.clasificacion_inversion.costos_complementarios,100000);assert.equal(x.clasificacion_inversion.puede_confirmarse,true);
});
test('rechaza cantidades, espacios, justificaciones, duplicados y disponibilidad inválidos',async()=>{
 const f=escenario();await confirmed(f);for(const l of [[E({cantidad:0})],[E({cantidad:1.5})],[E({espacio_instalacion:''})],[E(),E()],[N({justificacion:''})],[C({tipo_costo:'otro'})],[E({id_item:17})],[E({id_item:999})]])assert.equal((await review(f,l)).code,422,JSON.stringify(l));assert.equal(f.state.propuesta,null);
});
test('control de doble conteo permite propuesta incluso con adicionales, limita publicación',async()=>{
 const f=escenario();f.p.contexto_inicio.diagnostico.metricas.referencias_facturas_v3.lineas_base.agua.consumo_mensual_promedio=.5;await confirmed(f);const d=ok(await prepare(f,mixed())).propuesta.detalle;assert.deepEqual(d.validacion_emision.publicacion_ra05.recursos_pendientes,['agua']);assert.ok(pdf.construirHtmlPropuesta({detalle:d}).includes('Ahorro estimado pendiente de validación técnica'));ok(await body(nc(f).presentar,{}));
});
test('cambio de precio, ficha o disponibilidad impide presentar borrador desactualizado',async()=>{
 for(const mutar of [f=>{f.productos[1].especificaciones.tecnologia_motor='AC';},f=>{f.productos.find(p=>p.id_item===21).precio_base=110000;},f=>{f.productos.find(p=>p.id_item===22).disponible=false;}]){const f=escenario();await confirmed(f);ok(await prepare(f,mixed()));mutar(f);const r=await body(nc(f).presentar,{});assert.ok([409,422].includes(r.code),JSON.stringify(r.data));assert.equal(f.state.propuesta.estado,'borrador');}
});
test('presentación y cierre simulado de propuesta mixta válida usan clasificación y no exigen elegibilidad a no verdes',async()=>{
 const f=escenario();await confirmed(f);ok(await prepare(f,mixed()));const r=await body(nc(f).presentar,{});ok(r);assert.equal(f.state.propuesta.estado,'presentada');ok(await body(nc(f).decision,{id_propuesta:f.state.propuesta.id_propuesta,decision:'interesado'}));ok(await body(nc(f).financiacion,{modalidad:'recursos_propios',recursos_propios:5486000,credito_solicitado:0}));ok(await body(nc(f).viabilidad,{simulacion:true,recursos_propios_confirmados:true,escenario:'no_aplica'}));ok(await body(nc(f).aceptar,{simulacion:true}));assert.equal(f.state.cerrado,false);assert.equal(f.p.paso_actual,7);assert.equal(f.state.eventos.at(-1).accion,'SIMULACION_LINIX_CIERRE');
});
test('clasificación inconsistente se rechaza; propuesta histórica conserva reglas anteriores',async()=>{
 const f=escenario();await confirmed(f);const d=ok(await prepare(f,mixed())).propuesta.detalle;assert.equal(inv.verificarCierre({lineas:[]} ),null);d.clasificacion_inversion.componente_verde_potencial++;assert.ok(inv.verificarCierre(d));d.clasificacion_inversion.componente_verde_potencial--;d.lineas=d.lineas.filter(l=>l.clave_linea!=='R:3');assert.ok(inv.verificarCierre(d));
});
test('HTML institucional diferencia las cuatro clases y no afirma cartera verde verificada',async()=>{
 const f=escenario();await confirmed(f);const p=ok(await prepare(f,mixed())).propuesta;const h=pdf.construirHtmlPropuesta(p);for(const t of ['Reemplazo','Expansión','Costo complementario','Producto no verde','Componente verde potencial','no cartera verde verificada','Comedor ampliado'])assert.ok(h.includes(t),t);assert.ok(!h.includes('adquisicion_nueva'));assert.doesNotMatch(h,/<h2>(Evaluación ambiental|Condiciones)<\/h2>/);assert.ok(!h.includes('No aplica cálculo de ahorro por reemplazo'));
});
test('catálogo y evaluación adicional verifican permisos y no incluyen productos indisponibles',async()=>{
 const f=escenario();await confirmed(f);const x=ok(await body(nc(f).catalogoAdicional,{}));assert.ok(x.productos.some(p=>p.id_item===21));assert.ok(!x.productos.some(p=>p.id_item===17));const c=negociacion({db:f.db,acceso:async()=>false});assert.equal((await body(c.catalogoAdicional,{})).code,403);assert.equal((await body(c.revisarAdicionales,{lineas_adicionales:mixed()})).code,403);
});

test('expansión respeta categoría habilitada y versión vigente en DEMO',async()=>{const f=escenario();await confirmed(f);f.state.taxonomia.find(t=>t.codigo==='VENTILADORES').habilitada=false;const x=ok(await review(f,[E()]));assert.equal(x.adicionales_evaluados[0].estado_ambiental,'pendiente_dato');assert.equal((await prepare(f,[E()])).code,422);});

// Phase 05.3: replay the confirmed calculation, compare the whole draft and verify immediately before PDF issuance.
const validacionEmision=require('../services/fveValidacionEmisionV3');
async function preview(f){
 const r=Object.assign(respuesta(),{headers:{},setHeader(k,v){this.headers[k]=v;},send(bytes){this.data=bytes;return this;}});
 await nc(f).vistaPreviaPdf({params:{idProceso:'7',idPropuesta:'9'},user:{id_usuario:6}},r);return r;
}
const referencias=f=>f.p.contexto_inicio.diagnostico.metricas.referencias_facturas_v3;
test('05.3 FVE004 verifica RA05 y RA07 de ambos recursos, sin atribuir ahorro a expansión o complementos',async()=>{
 const f=escenario();await confirmed(f);const d=ok(await prepare(f,mixed())).propuesta.detalle;
 const v=d.validacion_emision;assert.equal(v.version,validacionEmision.VERSION);assert.equal(v.ra05.energia.estado,'dentro_limite');close(v.ra05.energia.porcentaje,270/992.666667*100);close(v.ra05.agua.porcentaje,.5/26.833333*100);
 close(v.ra07.energia.ahorro_cop_mes,270*966.6785);close(v.ra07.agua.ahorro_cop_mes,.5*4312.22);close(v.ra07.ahorro_total_cop_mes,270*966.6785+.5*4312.22);
 assert.equal(v.ra07.energia.tarifa.mes_referencia,'2026-06');assert.equal(v.ra07.energia.tarifa.id_consumo,101);assert.equal(v.ra07.agua.tarifa.id_consumo,102);
 const h=pdf.construirHtmlPropuesta({detalle:d});assert.ok(h.includes('Ahorro económico mensual estimado'));assert.ok(h.includes('Energía: $ 966,6785/kWh (2026-06)'));assert.ok(h.includes('Agua: $ 4.312,22/m³ (2026-06)'));assert.ok(!h.includes('Ahorro económico estimado de agua'));assert.ok(!h.includes('Ahorro técnico estimado adicional de energía'));assert.doesNotMatch(h,/<h2>(Evaluación ambiental|Condiciones)<\/h2>/);assert.ok(!h.includes('RA-05'));assert.ok(!h.includes('Margen de estimación técnica'));
 const antes=structuredClone(f.state.propuesta),eventos=structuredClone(f.state.eventos);const r=await preview(f);assert.equal(r.code,200,JSON.stringify(r.data));assert.equal(r.headers['Content-Type'],'application/pdf');assert.deepEqual(f.state.propuesta,antes);assert.deepEqual(f.state.eventos,eventos);
 ok(await body(nc(f).presentar,{}));assert.equal(f.state.propuesta.estado,'presentada');assert.deepEqual(f.state.eventos.at(-1).detalle.validacion_emision,v);assert.deepEqual(f.state.propuesta.detalle,antes.detalle);
});
test('05.3 límite RA05: 60% exacto permite emitir y superar el umbral restringe publicación sin bloquear borrador',async()=>{
 const f=escenario();referencias(f).lineas_base.energia.consumo_mensual_promedio=450;await confirmed(f);const d=ok(await prepare(f,[])).propuesta.detalle;assert.equal(d.control_ra05.energia.porcentaje,60);assert.equal(d.control_ra05.energia.estado,'dentro_limite');ok(await body(nc(f).presentar,{}));
 const g=escenario();referencias(g).lineas_base.energia.consumo_mensual_promedio=449;await confirmed(g);const b=ok(await prepare(g,[])).propuesta.detalle;assert.deepEqual(b.validacion_emision.publicacion_ra05.recursos_pendientes,['energia']);assert.ok(pdf.construirHtmlPropuesta({detalle:b}).includes('Ahorro estimado pendiente de validación técnica'));ok(await body(nc(g).presentar,{}));assert.ok(g.state.eventos[0].detalle.lineas.every(l=>l.estado_ambiental==='elegible'));
});
test('05.3 falta de tarifa: no bloquea por sí sola, ni publica un ahorro total parcial como completo',async()=>{
 const f=escenario();delete referencias(f).tarifas.agua;await confirmed(f);const d=ok(await prepare(f,[])).propuesta.detalle;assert.equal(d.validacion_emision.ra07.agua.estado,'pendiente_dato');assert.equal(d.validacion_emision.ra07.agua.ahorro_cop_mes,null);assert.equal(d.validacion_emision.ra07.ahorro_total_cop_mes,null);assert.equal(d.resumen.ahorro_economico_mensual,null);assert.equal(d.validacion_emision.ra07.energia.estado,'calculado');const h=pdf.construirHtmlPropuesta({detalle:d});assert.ok(h.includes('No disponible'));assert.ok(h.includes('No se presenta un total cuando faltan consumos o tarifas necesarios.'));assert.ok(!h.includes('Energía: $'));assert.doesNotMatch(h,/<h2>(Evaluación ambiental|Condiciones)<\/h2>/);ok(await body(nc(f).presentar,{}));
});
test('05.3 sin facturas: RA05 y RA07 quedan pendientes, sin cambio de elegibilidad',async()=>{
 const f=escenario();Object.assign(referencias(f),{ids_facturas:[],tarifas:{},lineas_base:{}});await confirmed(f);const d=ok(await prepare(f,[])).propuesta.detalle;for(const r of ['energia','agua']){assert.equal(d.validacion_emision.ra05[r].estado,'pendiente_dato');assert.equal(d.validacion_emision.ra07[r].estado,'pendiente_dato');}assert.equal(d.validacion_emision.ra07.ahorro_total_cop_mes,null);assert.equal(d.resumen.reduccion_energia,270);assert.ok(d.lineas.every(l=>l.estado_ambiental==='elegible'));ok(await body(nc(f).presentar,{}));
});
test('05.3 expansión sola: controles y ahorro económico no aplican',async()=>{
 const f=escenario();await confirmed(f,true);const d=ok(await prepare(f,[E()])).propuesta.detalle;for(const r of ['energia','agua']){assert.equal(d.validacion_emision.ra05[r].estado,'no_aplica');assert.equal(d.validacion_emision.ra07[r].estado,'no_aplica');}assert.equal(d.validacion_emision.ra07.ahorro_total_cop_mes,null);assert.ok(!pdf.construirHtmlPropuesta({detalle:d}).includes('Ahorro económico mensual estimado'));ok(await body(nc(f).presentar,{}));
});
test('05.3 tarifa sin mes o factura coherentes no puede respaldar una propuesta',async()=>{
 for(const cambio of [t=>delete t.mes_referencia,t=>t.mes_referencia='2026-13',t=>t.id_consumo=999]){const f=escenario();cambio(referencias(f).tarifas.energia);await confirmed(f);assert.equal((await prepare(f,[])).code,409);assert.equal(f.state.propuesta,null);}
 const f=escenario();referencias(f).lineas_base.energia.id_consumo=102;await confirmed(f);assert.equal((await prepare(f,[])).code,409);
});
test('05.3 detecta alteraciones en el borrador antes de vista previa y emisión',async()=>{
 const cambios=[d=>d.lineas[0].cantidad=6,d=>d.lineas[0].metricas.reduccion_energia=999,d=>d.lineas[2].ra07.energia.ahorro_cop_mes=1,d=>d.referencias_facturas_v3.tarifas.agua.valor=1,d=>d.control_ra05.energia.porcentaje=0,d=>d.resumen.ahorro_economico_mensual=1,d=>d.clasificacion_inversion.componente_verde_potencial++,d=>d.validacion_emision.ra07.agua.ahorro_cop_mes=1,d=>d.lineas[0].referencia_evaluacion.id_evento='99'];
 for(const cambio of cambios){const f=escenario();await confirmed(f);ok(await prepare(f,mixed()));cambio(f.state.propuesta.detalle);assert.equal((await preview(f)).code,409);assert.equal((await body(nc(f).presentar,{})).code,409);assert.equal(f.state.propuesta.estado,'borrador');assert.ok(!f.state.eventos.some(e=>e.accion==='PROPUESTA_PRESENTADA'));}
});
test('05.3 detecta el importe de cabecera incompatible con las líneas',async()=>{
 const f=escenario();await confirmed(f);ok(await prepare(f,[]));f.state.propuesta.total_inversion++;assert.equal((await preview(f)).code,409);assert.equal((await body(nc(f).presentar,{})).code,409);
});
test('05.3 reevalúa criterios vigentes después de la vista previa, sin sobreescribir la evaluación histórica',async()=>{
 const f=escenario();await confirmed(f);ok(await prepare(f,[]));assert.equal((await preview(f)).code,200);const origen=structuredClone(f.state.eventos[0]);f.activos[0].habilitada=false;assert.equal((await body(nc(f).presentar,{})).code,409);assert.equal(f.state.propuesta.estado,'borrador');assert.deepEqual(f.state.eventos[0],origen);
});
test('05.3 no confía en un evento con ahorro y tarifa alterados',async()=>{
 const f=escenario();await confirmed(f);f.state.eventos[0].detalle.lineas[0].ra07.energia.ahorro_cop_mes=1;assert.equal((await prepare(f,[])).code,409);assert.equal(f.state.propuesta,null);
});
test('05.3 revalida precio y disponibilidad entre previsualización y emisión',async()=>{
 for(const cambio of [f=>f.productos[0].precio_base++,f=>f.productos[1].disponible=false,f=>f.productos[2].estado_proveedor='inactivo']){const f=escenario();await confirmed(f);ok(await prepare(f,[]));assert.equal((await preview(f)).code,200);cambio(f);assert.equal((await body(nc(f).presentar,{})).code,409);assert.equal(f.state.propuesta.estado,'borrador');}
});
test('05.3 borrador previo 05.2 se puede verificar sin regenerar si coincide; no reescribe datos',async()=>{
 const f=escenario();await confirmed(f);ok(await prepare(f,[]));delete f.state.propuesta.detalle.validacion_emision;const d=structuredClone(f.state.propuesta.detalle);assert.equal((await preview(f)).code,200);ok(await body(nc(f).presentar,{}));assert.deepEqual(f.state.propuesta.detalle,d);assert.equal(f.state.eventos.at(-1).detalle.validacion_emision.version,validacionEmision.VERSION);
});

// Phase 05.4: financial records belong to the immutable issued version, not the current catalog.
const finV3=require('../services/fveFinanciacionV3');
async function emitida(f=escenario(),adicionales=mixed()){
 await confirmed(f);ok(await prepare(f,adicionales));ok(await body(nc(f).presentar,{}));ok(await body(nc(f).decision,{id_propuesta:f.state.propuesta.id_propuesta,decision:'interesado'}));return f;
}
const modalidadMixta={modalidad:'mixta',recursos_propios:1500000,credito_solicitado:3986000};
const aprobadoCompleto={simulacion:true,recursos_propios_confirmados:true,escenario:'completo'};
const simPropios={simulacion:true,recursos_propios_confirmados:true,escenario:'no_aplica'};
const noEscriturasFinancieras=f=>{
 assert.equal(f.state.via,null);assert.equal(f.state.cerrado,false);
 assert.ok(!f.state.queries.some(q=>/INSERT INTO public\.fve_(viabilidad_propuesta|cierre_negociacion)|UPDATE public\.fve_(viabilidad_propuesta|cierre_negociacion)/.test(q)));
};
test('05.4 simulación: recursos propios sin acreditar y cierre ficticio sin crédito',async()=>{
 const f=await emitida();const snapshot=structuredClone(f.state.propuesta);
 ok(await body(nc(f).financiacion,{modalidad:'recursos_propios',recursos_propios:5486000}));
 const pendiente=ok(await body(nc(f).viabilidad,{...simPropios,recursos_propios_confirmados:false}));assert.equal(pendiente.simulacion_linix.estado,'pendiente_simulado');assert.equal(f.p.paso_actual,7);
 assert.equal((await body(nc(f).aceptar,{simulacion:true})).code,409);
 const viable=ok(await body(nc(f).viabilidad,simPropios));assert.equal(viable.simulacion_linix.estado,'viable_simulado');assert.equal(f.p.paso_actual,7);
 ok(await body(nc(f).aceptar,{simulacion:true}));assert.equal(f.state.eventos.at(-1).accion,'SIMULACION_LINIX_CIERRE');assert.equal(f.state.eventos.at(-1).detalle.cobertura_simulada.total_cubierto,5486000);assert.deepEqual(f.state.propuesta,snapshot);noEscriturasFinancieras(f);
});
test('05.4 simulación: mixta valida inversión emitida sin afirmar compra o cartera',async()=>{
 const f=escenario();f.productos.find(p=>p.id_item===21).id_proveedor=88;f.productos.find(p=>p.id_item===21).nombre_proveedor='Instalador DEMO';
 await emitida(f);ok(await body(nc(f).financiacion,modalidadMixta));
 const snapshot=structuredClone(f.state.propuesta);f.productos[0].precio_base=50000;
 const sim=ok(await body(nc(f).viabilidad,aprobadoCompleto)).simulacion_linix;
 assert.equal(sim.financiacion.credito_solicitado,3986000);assert.equal(sim.cobertura_simulada.total_cubierto,5486000);
 ok(await body(nc(f).aceptar,{simulacion:true}));assert.equal(f.p.paso_actual,7);assert.deepEqual(f.state.propuesta,snapshot);noEscriturasFinancieras(f);
 const p=finV3.verificarPropuesta(f.p,snapshot);assert.equal(p.clasificacion_inversion.componente_verde_potencial,5236000);assert.equal(p.proveedores.length,2);assert.equal(p.proveedores.find(p=>p.id_proveedor===88).total_inversion,100000);assert.equal(p.cartera_verde_verificada,null);
});
test('05.4 simulación: crédito total; solicitudes reales bloqueadas para asesor y administrador',async()=>{
 const f=await emitida();ok(await body(nc(f).financiacion,{modalidad:'credito_finanfuturo',credito_solicitado:5486000}));
 const a={estado_credito:'aprobado',monto_credito_aprobado:5486000,referencia_soporte:'AP-DEMO'};
 for(const rol of ['Asesor','Administrador','Super administrador'])assert.equal((await body(nc(f).viabilidad,a,rol)).code,409);
 assert.equal((await body(nc(f).viabilidad,{...a,simulacion:true})).code,422);
 for(const monto_parcial of [0,5486000,5486001,'1.000'])assert.equal((await body(nc(f).viabilidad,{simulacion:true,escenario:'parcial',recursos_propios_confirmados:false,monto_parcial})).code,422);
 const sim=ok(await body(nc(f).viabilidad,{...aprobadoCompleto,recursos_propios_confirmados:false})).simulacion_linix;assert.equal(sim.monto_credito_simulado,5486000);ok(await body(nc(f).aceptar,{simulacion:true}));noEscriturasFinancieras(f);
});
test('05.4 simulación: aprobación parcial permite reformular sin alterar propuesta',async()=>{
 const f=await emitida();ok(await body(nc(f).financiacion,modalidadMixta));
 const v=ok(await body(nc(f).viabilidad,{...aprobadoCompleto,escenario:'parcial',monto_parcial:3000000}));assert.equal(v.simulacion_linix.estado,'pendiente_simulado');assert.equal(f.state.eventos.at(-1).detalle.cobertura_simulada.faltante,986000);assert.equal(f.p.paso_actual,7);
 assert.equal((await body(nc(f).aceptar,{simulacion:true})).code,409);const snap=structuredClone(f.state.propuesta);ok(await body(nc(f).reformular,{simulacion:true}));assert.equal(f.p.paso_actual,3);assert.deepEqual(f.state.propuesta,snap);noEscriturasFinancieras(f);
});
test('05.4 simulación: crédito pendiente no permite reformular; rechazo conserva ruta de reformulación',async()=>{
 const f=await emitida();ok(await body(nc(f).financiacion,modalidadMixta));ok(await body(nc(f).viabilidad,{simulacion:true,escenario:'pendiente',recursos_propios_confirmados:true}));assert.equal((await body(nc(f).reformular,{simulacion:true})).code,409);
 ok(await body(nc(f).viabilidad,{simulacion:true,escenario:'rechazado',recursos_propios_confirmados:true}));ok(await body(nc(f).reformular,{simulacion:true}));assert.equal(f.p.paso_actual,3);noEscriturasFinancieras(f);
});
test('05.4: montos mal formados, incompletos o inconsistentes nunca guardan financiación',async()=>{
 const f=await emitida();for(const x of [{...modalidadMixta,credito_solicitado:3985999},{...modalidadMixta,recursos_propios:true},{...modalidadMixta,recursos_propios:'1.500.000'},{...modalidadMixta,recursos_propios:''},{...modalidadMixta,recursos_propios:1500000.1},{...modalidadMixta,modalidad:'recursos_propios'}])assert.equal((await body(nc(f).financiacion,x)).code,422);assert.equal(f.p.paso_actual,6);assert.equal(f.state.fin,null);
});
test('05.4 simulación: cambios de financiación, versión o clasificación invalidan el cierre ficticio',async()=>{
 for(const modificar of [f=>{f.state.fin.credito_solicitado='3985999';},f=>{f.state.fin.credito_solicitado='3985999';f.state.fin.recursos_propios='1500001';},f=>{f.state.fin.id_propuesta=8;},f=>{f.state.propuesta.pdf_sha256='b'.repeat(64);},f=>{f.state.propuesta.detalle.clasificacion_inversion.activos_verdes++;}]){
  const f=await emitida();ok(await body(nc(f).financiacion,modalidadMixta));ok(await body(nc(f).viabilidad,aprobadoCompleto));modificar(f);assert.ok([409,422].includes((await body(nc(f).aceptar,{simulacion:true})).code));noEscriturasFinancieras(f);
 }
});
test('05.4 simulación: otra versión no hereda decisión ni escenario previo',async()=>{
 const f=await emitida();ok(await body(nc(f).financiacion,modalidadMixta));ok(await body(nc(f).viabilidad,aprobadoCompleto));f.state.propuesta.id_propuesta=10;f.state.propuesta.numero_version=2;assert.equal((await body(nc(f).viabilidad,aprobadoCompleto)).code,409);assert.equal((await body(nc(f).aceptar,{simulacion:true})).code,409);noEscriturasFinancieras(f);
});
test('05.4 simulación: DEV y producción rechazan todos los POST simulados aun con rol administrador',async()=>{
 const f=await emitida();ok(await body(nc(f).financiacion,modalidadMixta));ok(await body(nc(f).viabilidad,aprobadoCompleto));const eventos=structuredClone(f.state.eventos);
 for(const db of ['finanzas_verdes_dev','finanzas_verdes','otro']){f.state.baseReal=db;for(const [accion,b] of [['viabilidad',aprobadoCompleto],['reformular',{simulacion:true}],['aceptar',{simulacion:true}]])assert.equal((await body(nc(f)[accion],b,'Administrador')).code,403);}
 assert.deepEqual(f.state.eventos,eventos);noEscriturasFinancieras(f);
});
test('05.4 simulación: acceso y cierre idempotente, nueva simulación no reutiliza cierre anterior',async()=>{
 const f=await emitida();ok(await body(nc(f).financiacion,modalidadMixta));const c=negociacion({db:f.db,acceso:async()=>false});assert.equal((await body(c.viabilidad,aprobadoCompleto)).code,403);
 ok(await body(nc(f).viabilidad,aprobadoCompleto));ok(await body(nc(f).aceptar,{simulacion:true}));const eventos=f.state.eventos.length;ok(await body(nc(f).aceptar,{simulacion:true}));assert.equal(f.state.eventos.length,eventos);
 ok(await body(nc(f).viabilidad,{...aprobadoCompleto,escenario:'parcial',monto_parcial:3000000}));assert.equal((await body(nc(f).aceptar,{simulacion:true})).code,409);ok(await body(nc(f).reformular,{simulacion:true}));noEscriturasFinancieras(f);
});
test('05.4: clasificación, referencia de diagnóstico y montos de emisión deben coincidir',async()=>{
 for(const mutar of [f=>{f.state.propuesta.total_inversion=1;},f=>{f.state.propuesta.detalle.id_diagnostico=25;},f=>{f.state.propuesta.detalle.clasificacion_inversion.activos_verdes++;},f=>{f.state.propuesta.detalle.lineas[0].precio_unitario++;},f=>{f.state.propuesta.detalle.lineas[0].id_proveedor=null;},f=>{f.state.propuesta.detalle.validacion_emision={estado:'validado'};}]){
  const f=await emitida();mutar(f);assert.equal((await body(nc(f).financiacion,modalidadMixta)).code,422);assert.equal(f.state.fin,null);
 }
});
test('05.4: expansión sin reemplazos se financia sin inventar RA05, RA07 o cartera verificada',async()=>{
 const f=escenario();await confirmed(f,true);ok(await prepare(f,[E()]));ok(await body(nc(f).presentar,{}));ok(await body(nc(f).decision,{id_propuesta:f.state.propuesta.id_propuesta,decision:'interesado'}));ok(await body(nc(f).financiacion,{modalidad:'recursos_propios',recursos_propios:240000}));ok(await body(nc(f).viabilidad,simPropios));ok(await body(nc(f).aceptar,{simulacion:true}));const c=finV3.verificarPropuesta(f.p,f.state.propuesta);noEscriturasFinancieras(f);assert.equal(c.validacion_emision.ra07.ahorro_total_cop_mes,null);assert.equal(c.clasificacion_inversion.componente_verde_potencial,240000);assert.equal(c.cartera_verde_verificada,null);
});
test('05.4: lectura de propuestas legadas no exige inventar clasificación V3',()=>{
 const p={id_proceso:7,id_mipyme:4,id_diagnostico:24};const a={id_propuesta:2,estado:'presentada',total_inversion:'1000',detalle:{lineas:[{estado_ambiental:'elegible'}]}};
 const f={id_propuesta:2,id_financiamiento:3,modalidad:'recursos_propios',recursos_propios:'1000',credito_solicitado:'0'};
 const v={id_propuesta:2,id_viabilidad:4,estado:'viable',estado_credito:'no_aplica',recursos_propios_confirmados:true,monto_credito_aprobado:'0'};
 const c=finV3.verificarCierre(p,a,f,v);assert.equal(c.es_v3,false);assert.equal(c.clasificacion_inversion,undefined);assert.equal(c.cobertura.total_cubierto,1000);
});

test('05.4 simulación: consulta recarga escenario y cierre ficticio sin heredar viabilidad operativa',async()=>{
 const f=await emitida();ok(await body(nc(f).financiacion,modalidadMixta));
 const antigua={id_propuesta:9,estado:'viable',monto_credito_aprobado:3986000};f.state.via=structuredClone(antigua);
 let x=ok(await body(nc(f).consultar,{}));assert.equal(x.integracion_linix.simulacion_habilitada,true);assert.equal(x.simulacion_linix,null);
 ok(await body(nc(f).viabilidad,aprobadoCompleto));x=ok(await body(nc(f).consultar,{}));assert.equal(x.simulacion_linix.puede_simular_cierre,true);assert.equal(x.proceso.paso_actual,7);
 ok(await body(nc(f).aceptar,{simulacion:true}));x=ok(await body(nc(f).consultar,{}));assert.equal(x.simulacion_linix.finalizada,true);assert.equal(x.cierre,null);assert.deepEqual(f.state.via,antigua);
 f.state.baseReal='finanzas_verdes_dev';x=ok(await body(nc(f).consultar,{}));assert.equal(x.integracion_linix.simulacion_habilitada,false);assert.equal(x.simulacion_linix,null);
});
test('05.4 simulación: escenario real de prueba FVE004 seis luminarias y $878.000 faltantes',async()=>{
 const f=escenario();f.lineas=parcial(f);await emitida(f);assert.equal(f.state.propuesta.total_inversion,5378000);
 ok(await body(nc(f).financiacion,{modalidad:'mixta',recursos_propios:2500000,credito_solicitado:2878000}));
 const r=ok(await body(nc(f).viabilidad,{simulacion:true,escenario:'parcial',recursos_propios_confirmados:true,monto_parcial:2000000})).simulacion_linix;
 assert.equal(r.cobertura_simulada.faltante,878000);assert.equal(r.cobertura_simulada.total_cubierto,4500000);assert.equal(r.puede_reformular,true);
 noEscriturasFinancieras(f);
});

// Regression: the commercial template omits both columns, even for legacy drafts.
test('PDF comercial: elimina el bloque detallado sin alterar el objeto de propuesta ni las observaciones',()=>{
 const d={nombre_mipyme:'DEMO',total_inversion:18000,observacion:'Observación de prueba',lineas:[{activo_nombre:'Luminaria anterior',producto_nombre:'LED',cantidad:1,precio_unitario:18000,subtotal:18000,estado_ambiental:'elegible',ahorro_estimado_anual:150,unidad_ahorro:'kWh/anio'}]};
 const original=structuredClone(d),h=pdf.construirHtmlPropuesta({detalle:d});
 assert.deepEqual(d,original);assert.match(h,/Luminaria anterior/);assert.match(h,/LED/);assert.match(h,/Observación de prueba/);assert.match(h,/18\.000/);
 assert.doesNotMatch(h,/<h2>(Evaluación ambiental|Condiciones)<\/h2>/);assert.ok(!h.includes('Ahorro técnico estimado'));assert.ok(!h.includes('Elegible según evaluación'));
});
