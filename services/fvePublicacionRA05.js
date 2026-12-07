'use strict';
// Proyeccion de publicacion: no altera calculos, seleccion, ni snapshots historicos.
const VERSION='FVE-PUBLICACION-RA05-2026-12-02-1';
const MENSAJE='Ahorro estimado pendiente de validación técnica';
const RECURSOS=['energia','agua'];
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const arr=v=>Array.isArray(v)?v:[];
const num=v=>typeof v==='number'&&Number.isFinite(v)?v:null;
function pendientes(control){
 const c=obj(control),r=RECURSOS.filter(k=>c[k]?.estado==='requiere_revision');
 // Registros heredados sin detalle: no deducir cual recurso es publicable.
 return !r.length&&c.requiere_revision===true?[...RECURSOS]:r;
}
function estado(control){const p=pendientes(control);return {version:VERSION,recursos_pendientes:p,...(p.length?{mensaje:MENSAJE}:{})};}
function economiaPublicable(ra07,control){
 const p=pendientes(control),salida={};
 for(const r of RECURSOS){const a=obj(ra07?.[r]);
  salida[r]=p.includes(r)?{estado:'pendiente_validacion_tecnica',ahorro_cop_mes:null}:
   {estado:a.estado??(num(a.ahorro_cop_mes)!==null?'calculado':'pendiente_dato'),ahorro_cop_mes:num(a.ahorro_cop_mes)};
 }
 salida.ahorro_total_cop_mes=p.length?null:num(ra07?.ahorro_total_cop_mes);
 return salida;
}
const camposEnergia=['consumo_energia_actual_mes','consumo_energia_proyectado_mes','reduccion_energia','reduccion_carbono'];
const camposAgua=['consumo_agua_actual_mes','consumo_agua_proyectado_mes','reduccion_agua'];
const camposMixtos=['ahorro_economico_mensual','costo_actual_mes','costo_proyectado_mes','roi','roi_5_anios','payback'];
function metricasPublicables(raw,control,recursosLinea=null){
 const p=pendientes(control),m=obj(raw),r={};
 const ocultos=new Set([...p.includes('energia')?camposEnergia:[],...p.includes('agua')?camposAgua:[],...(p.length&&(!recursosLinea||p.some(r=>recursosLinea.includes(r))))?camposMixtos:[]]);
 for(const k of [...camposEnergia,...camposAgua,...camposMixtos,'inversion_total_requerida','cantidad','cantidad_activos']){
  if(Object.hasOwn(m,k))r[k]=ocultos.has(k)?null:num(m[k]);
 }
 return r;
}
function economiaAlternativas(alternativas,control){
 const p=pendientes(control),result={};
 for(const r of RECURSOS){
  if(p.includes(r)){result[r]={estado:'pendiente_validacion_tecnica',ahorro_cop_mes:null};continue;}
  const a=arr(alternativas).filter(x=>x.evaluacion_v3?.estado==='elegible');
  const v=[];
  for(const x of a){const e=x.evaluacion_v3;const aplica=r==='energia'?(e.unidad==='kWh/anio'||e.energia_adicional||e.codigo_taxonomia==='LAVAVAJILLAS_INDUSTRIAL'):e.unidad==='m3/anio';if(aplica)v.push(num(x.ra07?.[r]?.ahorro_cop_mes));}
  const completo=v.length>0&&v.every(x=>x!==null);
  result[r]={estado:!v.length?'no_aplica':completo?'calculado':'pendiente_dato',ahorro_cop_mes:completo?Number(v.reduce((a,b)=>a+b,0).toFixed(6)):null};
 }
 return result;
}
function alternativaPublicable(a,c){
 const r={};for(const k of ['id_activo','id_item','nombre','tipo_item','precio_base','cantidad_activo','fuente'])if(Object.hasOwn(a,k))r[k]=a[k];
 if(a.proveedor)r.proveedor={id_proveedor:a.proveedor.id_proveedor,nombre:a.proveedor.nombre};
 const e=a.evaluacion_v3;
 const aplica=e?.unidad==='kWh/anio'?['energia']:e?.unidad==='m3/anio'?(e.energia_adicional||e.codigo_taxonomia==='LAVAVAJILLAS_INDUSTRIAL'?['energia','agua']:['agua']):null;
 r.metricas=metricasPublicables(a.metricas,c,aplica);
 if(a.evaluacion_v3)r.evaluacion_v3={estado:a.evaluacion_v3.estado};
 // No enviar trazas, entradas, resultados de simulacion ni narrativas IA al cliente.
 return r;
}
function diagnosticoPublicable(d){
 const m=obj(d?.metricas),c=obj(m.control_ra05),pre=obj(m.control_ra05_preseleccion);
 if(!pendientes(c).length&&!pendientes(pre).length)return d;
 const tieneSeleccion=Array.isArray(m.alternativas_seleccionadas)&&!!m.resumen_seleccionado;
 // Si el escenario inicial estaba marcado, nunca reutilizar sus resultados en una seleccion posterior.
 const control=tieneSeleccion&&Object.hasOwn(c,'requiere_revision')?c:(pendientes(c).length?c:pre);
 const alternativas=tieneSeleccion?m.alternativas_seleccionadas:arr(m.alternativas_preseleccionadas);
 const alt=alternativas.map(a=>alternativaPublicable(a,control)),porId=new Map(alt.map(a=>[Number(a.id_activo),a]));
 const activos=arr(m.activos).filter(a=>!tieneSeleccion||porId.has(Number(a.id_activo))).map(a=>{
  const a0=porId.get(Number(a.id_activo));
  return {id_activo:a.id_activo,nombre_activo:a.nombre_activo,prioridad:a.prioridad,estado_cobertura:a.estado_cobertura,metricas:a0?.metricas??{},...(a0?{producto_recomendado:a0}:{})};
 });
 const pub=estado(control),resumen={...metricasPublicables(tieneSeleccion?m.resumen_seleccionado:m,control),publicacion_ra05:pub,ra07_por_recurso:economiaAlternativas(alternativas,control)};
 const controlPublico={version:c.version,umbral_porcentaje:c.umbral_porcentaje,requiere_revision:pub.recursos_pendientes.length>0};
 for(const r of RECURSOS){const x=obj(control[r]);controlPublico[r]=pub.recursos_pendientes.includes(r)?{estado:'requiere_revision'}:{estado:x.estado,porcentaje:num(x.porcentaje),ahorro_anual:num(x.ahorro_anual)};}
 return {...d,problema:{},beneficios:pub.recursos_pendientes.length?{resumen:MENSAJE,detalle:pub.recursos_pendientes.map(r=>r==='energia'?'Energía':'Agua').join(' y ')}:{},evidencia_catalogo:[],metricas:{...resumen,activos,activos_seleccionados:tieneSeleccion?arr(m.activos_seleccionados):[],alternativas_seleccionadas:tieneSeleccion?alt:[],...(tieneSeleccion?{resumen_seleccionado:resumen}:{}),control_ra05:controlPublico,version_motor_diagnostico:m.version_motor_diagnostico}};
}
module.exports={VERSION,MENSAJE,pendientes,estado,economiaPublicable,metricasPublicables,economiaAlternativas,diagnosticoPublicable};
