'use strict';
const {clasificarActivo} = require('./fveClasificacionActivo');
const {datosEfectivos,norm} = require('./fveCapturaAsesorSV3');
const {tipoActivo,tipoProducto} = require('./fveRefrigeracionSV3');
const {evaluarActivoV3,CATEGORIAS,VERSION} = require('./fveMotorElegibilidadV3');
const {alternativasCompatibles} = require('./diagnosticoAlternativas');
const parametros = require('../config/parametros_sentido_verde_v3.json');
const fvConsumos = require('./fveConsumosV3');
const {normalizarCatalogoV3,aplicarControlDatos}=require('./fveNormalizacionCatalogoV3');
const obj = v => v && typeof v==='object' && !Array.isArray(v)?v:{};
const red = v => Number.isFinite(v)?Number(v.toFixed(6)):null;
const num = v => v===null||v===undefined||v===''||typeof v==='boolean'?null:Number.isFinite(Number(v))?Number(v):null;

async function cargarContexto(db,idMipyme,ids,idsFacturas=null) {
  const r=ids.length?await db.query(`SELECT a.id_activo,a.nombre,a.tipo,a.cantidad,a.datos,
    c.codigo_taxonomia,c.datos_tecnicos,c.tipo_intervencion,c.version_taxonomia,
    m.codigo_ciiu,m.municipio,m.horario_operacion,
    t.version_regla,t.habilitada
    FROM public.activo a JOIN public.mipyme m ON m.id_mipyme=a.id_mipyme
    LEFT JOIN public.fve_activo_caracterizacion c ON c.id_activo=a.id_activo
    LEFT JOIN public.fve_taxonomia_activo t ON t.codigo=c.codigo_taxonomia
    WHERE a.id_mipyme=$1 AND a.id_activo=ANY($2::int[]) AND a.estado IS DISTINCT FROM 'eliminado'`,[idMipyme,ids]):{rows:[]};
  const contexto=await fvConsumos.cargarFacturas(db,idMipyme,idsFacturas);
  return {activos:new Map(r.rows.map(a=>[Number(a.id_activo),a])),tarifas:contexto.tarifas,contextoFacturas:contexto};
}

function pendiente(categoria,motivo,fuera=false){return {version_taxonomia:VERSION,version_motor:'FVE-SV3-1.0.0',codigo_taxonomia:categoria,
  estado:fuera?'fuera_alcance':'pendiente_dato',pendientes:[motivo],cumple_criterio_producto:null,cumple_umbral_ahorro:null,
  ahorro_anual_estimado:null,ahorro_porcentual_central:null,ahorro_porcentual_minimo:null,ahorro_porcentual_maximo:null,
  es_ahorro_verificado:false,puede_reportarse_como_verde_confirmado:false};}
function metricasSeleccion(r,producto,cantidad,tarifas={}){
  const precio=num(producto.precio_base),inversion=precio!=null&&precio>=0&&cantidad>0?precio*cantidad:null;
  const m={consumo_energia_actual_mes:null,consumo_energia_proyectado_mes:null,consumo_agua_actual_mes:null,consumo_agua_proyectado_mes:null,
    ahorro_economico_mensual:null,costo_actual_mes:null,costo_proyectado_mes:null,reduccion_energia:null,reduccion_agua:null,
    reduccion_carbono:null,inversion_total_requerida:inversion,roi_5_anios:null,payback:null};
  // Only estimated eligible replacements contribute to the green scenario summary.
  if(r.estado!=='elegible'||r.ahorro_anual_estimado==null)return m;
  const energia=r.unidad==='kWh/anio';
  const a=r.consumo_anterior_anual/12,b=r.consumo_nuevo_anual/12;
  if(energia){m.consumo_energia_actual_mes=red(a);m.consumo_energia_proyectado_mes=red(b);m.reduccion_energia=red(a-b);m.reduccion_agua=0;m.reduccion_carbono=r.emisiones_evitadas_tco2e_anio==null?null:red(r.emisiones_evitadas_tco2e_anio*1000/12);}
  else{m.consumo_agua_actual_mes=red(a);m.consumo_agua_proyectado_mes=red(b);m.reduccion_agua=red(a-b);m.reduccion_energia=0;m.reduccion_carbono=0;
    if(r.energia_adicional){m.consumo_energia_actual_mes=red(r.energia_adicional.consumo_anterior_anual/12);m.consumo_energia_proyectado_mes=red(r.energia_adicional.consumo_nuevo_anual/12);m.reduccion_energia=red(r.energia_adicional.ahorro_kwh_anio/12);m.reduccion_carbono=red(r.energia_adicional.emisiones_evitadas_tco2e_anio*1000/12);}
    else if(r.codigo_taxonomia==='LAVAVAJILLAS_INDUSTRIAL'){m.reduccion_energia=null;m.reduccion_carbono=null;}}
  const usaEnergia=m.consumo_energia_actual_mes!=null,usaAgua=m.consumo_agua_actual_mes!=null;
  const te=tarifas.energia?.valor,ta=tarifas.agua?.valor;
  if((!usaEnergia||te>0)&&(!usaAgua||ta>0)&&!(r.codigo_taxonomia==='LAVAVAJILLAS_INDUSTRIAL'&&!usaEnergia)){
    m.costo_actual_mes=red((usaEnergia?m.consumo_energia_actual_mes*te:0)+(usaAgua?m.consumo_agua_actual_mes*ta:0));
    m.costo_proyectado_mes=red((usaEnergia?m.consumo_energia_proyectado_mes*te:0)+(usaAgua?m.consumo_agua_proyectado_mes*ta:0));
    const ra07=calcularRA07(r,tarifas);
    const importes=Object.values(ra07).filter(Boolean).map(x=>x.ahorro_cop_mes);
    m.ahorro_economico_mensual=importes.length&&importes.every(n=>n!==null)?red(importes.reduce((a,b)=>a+b,0)):null;
    if(inversion>0){m.roi_5_anios=red((m.ahorro_economico_mensual*60-inversion)/inversion*100);if(m.ahorro_economico_mensual>0)m.payback=red(inversion/m.ahorro_economico_mensual);}
  }
  return m;
}
function calcularRA07(r,tarifas={}){
  const result={energia:null,agua:null};
  if(r.estado!=='elegible'||r.ahorro_anual_estimado==null)return result;
  const ahorros=r.unidad==='kWh/anio'?{energia:r.ahorro_anual_estimado}:{agua:r.ahorro_anual_estimado,energia:r.energia_adicional?.ahorro_kwh_anio};
  for(const [k,v] of Object.entries(ahorros)){
    if(v==null)continue;
    const t=tarifas[k];
    result[k]={ahorro_anual:v,ahorro_cop_mes:t?.valor>0?red(v*t.valor/12):null,tarifa:t??null};
  }
  return result;
}
function evaluarProducto(ctx,idActivo,producto,{intervencion='reemplazo',cantidad=null}={}){
  const a=ctx.activos.get(Number(idActivo)),codigo=a?clasificarActivo(a.tipo,a.nombre):null;
  const q=cantidad??Number(a?.cantidad);
  let r,entrada=null,normalizacion=null,trazaInterna=null;
  if(!a)r=pendiente(null,'Activo no disponible');
  else if(!codigo||!CATEGORIAS.has(codigo))r=pendiente(codigo,'Categoría fuera del catálogo verde',true);
  else if(!alternativasCompatibles(a,[producto]).length){
    r=codigo==='NEVERAS_REFRIGERACION'?pendiente(codigo,'Compatibilidad comercial de refrigeración pendiente o no comparable'):pendiente(codigo,'Producto no compatible con el activo',true);
    if(codigo==='NEVERAS_REFRIGERACION')normalizacion=normalizarCatalogoV3(codigo,producto).traza;
  }
  else if(a.codigo_taxonomia!==codigo||a.version_regla!==VERSION||a.habilitada!==true||!a.datos_tecnicos)r=pendiente(codigo,'Completar o actualizar la ficha técnica del activo');
  else{
    const efectivos=datosEfectivos(codigo,a.datos_tecnicos,a.datos),anterior=efectivos.datos;
    trazaInterna=efectivos.traza;
    const normalizado=normalizarCatalogoV3(codigo,producto),nuevo=normalizado.nuevo;
    if(codigo==='NEVERAS_REFRIGERACION'){
      if(norm(anterior.tipo_refrigeracion)!==tipoActivo(a))anterior.tipo_refrigeracion=tipoActivo(a);
      if(norm(nuevo.tipo_refrigeracion)!==tipoProducto(producto))nuevo.tipo_refrigeracion=tipoProducto(producto);
    }
    normalizacion=normalizado.traza;
    const perfil=obj(a.datos).fve_perfil_uso,empresa={codigo_ciiu:a.codigo_ciiu,municipio:a.municipio,horario_operacion:a.horario_operacion};
    entrada={categoria:codigo,anterior,nuevo,perfil,empresa,intervencion,cantidad:q,parametros};
    r=aplicarControlDatos(evaluarActivoV3(entrada),normalizacion);
  }
  return {evaluacion_v3:r,ra07:calcularRA07(r,ctx.tarifas),metricas:metricasSeleccion(r,producto,q,ctx.tarifas),
    snapshot_v3:{version:VERSION,fecha:new Date().toISOString(),id_activo:Number(idActivo),id_item:Number(producto.id_item),entrada,...(normalizacion?{normalizacion_catalogo:normalizacion}:{}),...(trazaInterna&&Object.keys(trazaInterna).length?{evidencia_tecnica_interna:trazaInterna}:{}),resultado:r,tarifas:ctx.tarifas,ra07:calcularRA07(r,ctx.tarifas)}};
}
function controlRA05(alternativas,contexto){return fvConsumos.controlRA05(alternativas,contexto,parametros.control_doble_conteo);}
function resumenV3(alternativas){
  alternativas=alternativas.filter(a=>a.evaluacion_v3?.estado==='elegible');
  const s={};
  for(const k of ['ahorro_economico_mensual','inversion_total_requerida','reduccion_energia','reduccion_agua','reduccion_carbono']){
    const v=alternativas.map(a=>a.metricas?.[k]);s[k]=v.length&&v.every(n=>typeof n==='number'&&Number.isFinite(n))?red(v.reduce((a,b)=>a+b,0)):null;
  }
  s.roi=s.inversion_total_requerida>0&&s.ahorro_economico_mensual!=null?red((s.ahorro_economico_mensual*60-s.inversion_total_requerida)/s.inversion_total_requerida*100):null;
  s.payback=s.inversion_total_requerida>0&&s.ahorro_economico_mensual>0?red(s.inversion_total_requerida/s.ahorro_economico_mensual):null;
  return s;
}
function aplicarMetricasV3(metricas, alternativas){
  const mapa=new Map(alternativas.map(a=>[Number(a.id_activo),a]));
  const campos=Object.keys(metricasSeleccion({estado:'pendiente_dato'},{},0));
  for(const a of metricas.activos||[]){
    const anterior=a.metricas||{};
    a.metricas_ia_original=anterior;
    a.metricas={...anterior,...Object.fromEntries(campos.map(k=>[k,mapa.get(Number(a.id_activo))?.metricas?.[k]??null]))};
  }
  const elegibles=alternativas.filter(a=>a.evaluacion_v3?.estado==='elegible');
  const resumen=resumenV3(elegibles);
  metricas.metricas_ia_original=Object.fromEntries([...campos,'roi'].map(k=>[k,metricas[k]??null]));
  for(const k of [...campos,'roi']){
    const valores=elegibles.map(a=>a.metricas?.[k]);
    metricas[k]=Object.hasOwn(resumen,k)?resumen[k]:valores.length&&valores.every(v=>typeof v==='number'&&Number.isFinite(v))?red(valores.reduce((a,b)=>a+b,0)):null;
  }
  return metricas;
}
function beneficiosDeterministas(metricas){
  const alternativas=metricas.alternativas_seleccionadas??metricas.alternativas_preseleccionadas??[];
  const elegibles=alternativas.filter(a=>a.evaluacion_v3?.estado==='elegible');
  const fmt=n=>new Intl.NumberFormat('es-CO',{maximumFractionDigits:2}).format(n);
  const lineas=elegibles.map(a=>{
    const activo=(metricas.activos||[]).find(x=>Number(x.id_activo)===Number(a.id_activo));
    const m=a.metricas||{}, partes=[];
    for(const [k,u] of [['reduccion_energia','kWh/mes'],['reduccion_agua','m³/mes'],['reduccion_carbono','kg CO₂e/mes'],['ahorro_economico_mensual','COP/mes']]) if(typeof m[k]==='number'&&m[k]>0)partes.push(fmt(m[k])+' '+u);
    return (activo?.nombre_activo||'Activo')+': '+(partes.join(', ')||'Sin ahorro cuantificado.');
  });
  const resumen=`${elegibles.length} de ${alternativas.length} tecnologías consideradas cumplen los criterios evaluados.`;
  return {resumen,detalle:[resumen,...lineas,'Estimaciones de las tecnologías incluidas; no son ahorros medidos.'].join('\n')};
}
module.exports={calcularRA07,controlRA05,beneficiosDeterministas,aplicarMetricasV3,cargarContexto,evaluarProducto,metricasSeleccion,resumenV3,VERSION};
