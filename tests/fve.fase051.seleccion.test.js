'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Module=require('node:module');
const sv=require('../services/fveSeleccionV3');
const motor=require('../services/diagnosticoEvaluacionV3');
const negocio=require('../services/fveNegocio');
const load=Module._load;
Module._load=function(request,parent,isMain){
 if(request==='../db'&&/fve\.(seleccion|negociacion)\.controller\.js$/.test(parent?.filename??''))return {};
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
 const refs={ids_facturas:[101,102],tarifas:{energia:{valor:966.6785,id_consumo:101,mes_referencia:'2026-06'},agua:{valor:4312.22,id_consumo:102,mes_referencia:'2026-06'}},lineas_base:{energia:{consumo_mensual_promedio:992.666667},agua:{consumo_mensual_promedio:26.833333}}};
 const ctx={activos:new Map(activos.map(a=>[a.id_activo,a])),tarifas:refs.tarifas};
 const alternativas=activos.map((a,i)=>({id_activo:a.id_activo,id_item:productos[i].id_item,cantidad_activo:a.cantidad,...motor.evaluarProducto(ctx,a.id_activo,productos[i])}));
 const m={version_motor_diagnostico:motor.VERSION,activos:activos.map(a=>({id_activo:a.id_activo})),activos_seleccionados:[1,2,3],alternativas_seleccionadas:alternativas,referencias_facturas_v3:refs};
 const p={id_proceso:7,id_mipyme:4,id_diagnostico:24,paso_actual:2,version_flujo:8,estado:'en_preparacion',estado_diagnostico:'activo',diagnostico_estado:'activo',nombre_mipyme:'FVE004',contexto_inicio:{diagnostico:{metricas:structuredClone(m)},activos:structuredClone(activos)},metricas_actuales:m};
 const base=structuredClone(p.contexto_inicio);
 const state={p,activos,productos,eventos:[],guardadas:[],propuesta:null,queries:[],cerrado:false,backup:null};
 const res=(rows=[])=>({rowCount:rows.length,rows});
 const db={query:async(sql,params=[])=>{
  state.queries.push(sql);
  if(sql==='BEGIN'){state.backup=structuredClone({guardadas:state.guardadas,eventos:state.eventos,paso:p.paso_actual,propuesta:state.propuesta});return res();}
  if(sql==='ROLLBACK'){if(state.backup){const b=state.backup;state.guardadas=b.guardadas;state.eventos=b.eventos;p.paso_actual=b.paso;state.propuesta=b.propuesta;}return res();}
  if(sql==='COMMIT'){state.backup=null;return res();}
  if(sql.includes('FROM public.fve_proceso p'))return res([p]);
  if(sql.includes('FROM public.fve_cierre_negociacion'))return res(state.cerrado?[{id_cierre:1}]:[]);
  if(sql.includes('FROM public.activo a JOIN public.mipyme'))return res(activos.filter(a=>params[1].includes(a.id_activo)));
  if(sql.includes('FROM public.consumo'))return res([]); // source references must come from diagnostic, not current invoice state
  if(sql.includes('FROM public.activo')&&!sql.includes('JOIN public.activo'))return res(activos.filter(a=>params[1].includes(a.id_activo)));
  if(sql.includes('FROM public.item_catalogo i JOIN')||sql.includes('FROM public.item_catalogo i\n'))return res(productos.filter(a=>params[0].includes(a.id_item)));
  if(sql.includes('SELECT id_evento,detalle FROM public.fve_evento_negociacion'))return res(state.eventos.filter(e=>e.accion===params[1]).slice(-1));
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
  if(sql.includes('UPDATE public.fve_proceso SET paso_actual')){p.paso_actual=sql.includes('paso_actual=4')?4:Number(params[1]);return res();}
  if(sql.includes('INSERT INTO public.audit_log'))return res();
  if(sql.includes('FROM public.fve_propuesta_version'))return res(state.propuesta?[state.propuesta]:[]);
  if(sql.includes('INSERT INTO public.fve_propuesta_version')){state.propuesta={id_propuesta:9,numero_version:params[1],estado:'borrador',detalle:JSON.parse(params[2]),total_inversion:params[3]};return res([state.propuesta]);}
  if(sql.includes('UPDATE public.fve_propuesta_version SET detalle')){state.propuesta={...state.propuesta,detalle:JSON.parse(params[1]),total_inversion:params[2]};return res([state.propuesta]);}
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
test('FVE004 recupera 12, 2 y 1 desde selección confirmada V3',async()=>{
 const f=escenario(),r=await call(sc(f).leerSeleccion);assert.equal(r.code,200);assert.deepEqual(r.data.lineas.map(x=>x.cantidad),[12,2,1]);
 assert.equal(r.data.resumen.inversion_total_requerida,4896000);assert.equal(r.data.resumen.reduccion_energia,270);assert.equal(r.data.resumen.reduccion_agua,.5);assert.equal(f.state.eventos.length,0);
});
test('preview parcial calcula con motor real, no escribe ni confía en ahorros del cliente',async()=>{
 const f=escenario(),r=await call(sc(f).evaluarBorrador,parcial(f).map(l=>({...l,precio_base:1,metricas:{reduccion_energia:999}})));assert.equal(r.code,200);
 const l=r.data.lineas[0];assert.equal(l.metricas.inversion_total_requerida,108000);assert.equal(l.metricas.reduccion_energia,75);assert.equal(l.ahorro_estimado_anual,900);close(l.metricas.ahorro_economico_mensual,72500.8875);
 assert.equal(r.data.resumen.inversion_total_requerida,4788000);assert.equal(r.data.resumen.reduccion_energia,195);assert.equal(r.data.resumen.reduccion_agua,.5);assert.equal(f.state.eventos.length,0);assert.deepEqual(f.p.contexto_inicio,f.base);
});
test('nuevo producto se evalúa por su ficha y cantidad, no por las métricas de la recomendación',async()=>{
 const f=escenario(),q=parcial(f);q[0].id_item=14;const r=await call(sc(f).evaluarBorrador,q);assert.equal(r.code,200);assert.equal(r.data.lineas[0].metricas.reduccion_energia,72);assert.equal(r.data.lineas[0].metricas.inversion_total_requerida,96000);assert.equal(r.data.lineas[0].evaluacion_v3.ahorro_porcentual_central,80);
});
test('cantidad mayor al inventario, cero, fracción y duplicados se rechazan sin escritura',async()=>{
 for(const q of [13,0,1.5]){const f=escenario(),l=parcial(f);l[0].cantidad=q;const r=await call(sc(f).confirmarSeleccion,l);assert.ok([400,422].includes(r.code));assert.equal(f.state.eventos.length,0);}
 const f=escenario(),r=await call(sc(f).confirmarSeleccion,[...f.lineas,f.lineas[0]]);assert.equal(r.code,400);
});
test('si el inventario cambió no se altera la cantidad histórica automáticamente',async()=>{
 const f=escenario();f.activos[0].cantidad=10;const r=await call(sc(f).leerSeleccion);assert.equal(r.data.lineas[0].cantidad,12);assert.equal(r.data.lineas[0].cantidad_maxima,10);assert.equal(r.data.lineas[0].estado_ambiental,'pendiente_dato');assert.equal((await call(sc(f).confirmarSeleccion,f.lineas)).code,422);
});
test('rechaza selección ajena y producto no disponible',async()=>{
 const f=escenario();assert.equal((await call(sc(f).confirmarSeleccion,[{id_activo:999,id_item:11,cantidad:1}])).code,422);
 const l=parcial(f);l[0].id_item=17;assert.equal((await call(sc(f).confirmarSeleccion,l)).code,422);assert.equal(f.state.eventos.length,0);
});
test('no elegible o ficha faltante se permite revisar en borrador pero no confirmar',async()=>{
 for(const item of [15,16]){const f=escenario(),l=parcial(f);l[0].id_item=item;assert.equal((await call(sc(f).confirmarSeleccion,l)).code,422);assert.equal(f.state.eventos.length,0);const r=await call(sc(f).guardarBorrador,l);assert.equal(r.code,200);assert.equal(f.state.eventos[0].detalle.confirmado,false);assert.notEqual(f.state.eventos[0].detalle.lineas[0].estado_ambiental,'elegible');}
});
test('confirmación conserva evaluación, referencias de tarifa y diagnóstico; volver a editar crea historial',async()=>{
 const f=escenario();let r=await call(sc(f).confirmarSeleccion,f.lineas);assert.equal(r.code,200);assert.equal(f.p.paso_actual,3);
 const original=structuredClone(f.state.eventos[0]);r=await call(sc(f).guardarBorrador,parcial(f));assert.equal(r.code,200);r=await call(sc(f).confirmarSeleccion,parcial(f));assert.equal(r.code,200);
 assert.deepEqual(f.state.eventos[0],original);assert.equal(f.state.eventos.length,3);assert.deepEqual(f.p.contexto_inicio,f.base);
 assert.equal(f.activos[0].cantidad,12);assert.ok(!f.state.queries.some(x=>/UPDATE public\.(diagnostico|activo)\b/.test(x)));
 r=await call(sc(f).leerSeleccion);assert.equal(r.data.confirmado_v3,true);assert.equal(r.data.lineas[0].cantidad,6);assert.equal(r.data.lineas[0].referencia_evaluacion.id_evento,'3');assert.equal(r.data.lineas[0].ra07.energia.tarifa.mes_referencia,'2026-06');
});
test('propuesta toma el evento exacto, conserva dos recursos de lavavajillas y no usa evaluación legacy',async()=>{
 const f=escenario();assert.equal((await call(sc(f).confirmarSeleccion,parcial(f))).code,200);
 const r=await call(nc(f).prepararPropuesta,[]);assert.equal(r.code,200);const d=r.data.propuesta.detalle;assert.equal(d.total_inversion,4788000);assert.equal(d.lineas[0].cantidad,6);assert.equal(d.lineas[0].estado_ambiental,'elegible');assert.equal(d.lineas[0].ahorro_estimado_anual,900);assert.equal(d.lineas[0].referencia_evaluacion.id_evento,'1');assert.equal(d.lineas[2].metricas.reduccion_energia,100);assert.equal(d.lineas[2].metricas.reduccion_agua,.5);assert.equal(d.resumen.reduccion_energia,195);assert.equal(d.referencias_facturas_v3.tarifas.energia.valor,966.6785);
});
test('no usa evento de distinta cantidad, producto, precio o ficha',async()=>{
 for(const mutar of [f=>{f.state.guardadas[0].cantidad=5;},f=>{f.state.guardadas[0].id_item=14;},f=>{f.productos[0].precio_base=19000;},f=>{f.productos[0].especificaciones.potencia_w=12;}]){
  const f=escenario();assert.equal((await call(sc(f).confirmarSeleccion,parcial(f))).code,200);mutar(f);const r=await call(nc(f).prepararPropuesta,[]);assert.equal(r.code,409);assert.equal(f.state.propuesta,null);
 }
});
test('una selección V3 heredada sin evaluación exacta requiere reconfirmación',async()=>{
 const f=escenario();f.state.guardadas=structuredClone(f.lineas);f.p.paso_actual=3;assert.equal((await call(nc(f).prepararPropuesta,[])).code,409);assert.equal((await call(sc(f).leerSeleccion)).data.confirmado_v3,false);
});
test('RA-05 mantiene elegibilidad individual y permite propuesta con publicación restringida',async()=>{
 const f=escenario();f.p.contexto_inicio.diagnostico.metricas.referencias_facturas_v3.lineas_base.agua.consumo_mensual_promedio=.5;
 const r=await call(sc(f).confirmarSeleccion,f.lineas);assert.equal(r.code,200);assert.equal(f.state.eventos[0].detalle.lineas[2].estado_ambiental,'elegible');assert.equal(f.state.eventos[0].detalle.control_ra05.requiere_revision,true);const p=await call(nc(f).prepararPropuesta,[]);assert.equal(p.code,200);assert.deepEqual(p.data.propuesta.detalle.validacion_emision.publicacion_ra05.recursos_pendientes,['agua']);
});
test('sin tarifa de origen no inventa ahorro monetario ni cambia elegibilidad',async()=>{
 const f=escenario();f.p.contexto_inicio.diagnostico.metricas.referencias_facturas_v3.tarifas={};const e=await evaluar(f);assert.equal(e.resumen.reduccion_energia,270);assert.equal(e.resumen.ahorro_economico_mensual,null);assert.equal(e.lineas[0].estado_ambiental,'elegible');
});
test('no modifica procesos cerrados ni de empresa ajena',async()=>{
 const f=escenario();f.state.cerrado=true;assert.equal((await call(sc(f).confirmarSeleccion,f.lineas)).code,409);const c=seleccion({db:f.db,acceso:async()=>false});assert.equal((await call(c.evaluarBorrador,f.lineas)).code,403);assert.equal(f.state.eventos.length,0);
});
