'use strict';
const motor=require('./diagnosticoEvaluacionV3');
const {isDeepStrictEqual}=require('node:util');
const v=require('./fveSeleccionValidaciones');
const {normalizarCatalogoV3}=require('./fveNormalizacionCatalogoV3');
const VERSION='FVE-SELECCION-SV3-1.0.0';
const ACCION='SELECCION_V3_EVALUADA';
const cantidadValida=x=>{const n=Number(x);return Number.isSafeInteger(n)&&n>=1&&n<=10000?n:null;};
function metricasOrigen(p){
  const foto=v.objeto(v.objeto(v.objeto(p.contexto_inicio).diagnostico).metricas);
  const vivo=v.objeto(p.metricas_actuales);
  // For V3, use the explicitly confirmed origin of this process, not a later edit.
  if(foto.version_motor_diagnostico===motor.VERSION&&v.lista(foto.activos_seleccionados).length)return foto;
  if(foto.version_motor_diagnostico===motor.VERSION&&vivo.version_motor_diagnostico!==motor.VERSION)return foto;
  return vivo.version_motor_diagnostico===motor.VERSION?vivo:null;
}
function alternativaOrigen(m,id){
  return [...v.lista(m?.alternativas_seleccionadas),...v.lista(m?.alternativas_preseleccionadas)]
    .find(a=>Number(a.id_activo)===Number(id));
}
function cantidadEvaluada(p,m,a){
  const alt=alternativaOrigen(m,a.id_activo);
  const foto=v.lista(v.objeto(p.contexto_inicio).activos).find(x=>Number(x.id_activo)===Number(a.id_activo));
  const evaluada=cantidadValida(alt?.snapshot_v3?.entrada?.cantidad)??cantidadValida(alt?.cantidad_activo)??cantidadValida(foto?.cantidad);
  const vigente=cantidadValida(a.cantidad);
  return {cantidad_existente:vigente,cantidad_evaluada:evaluada,
    cantidad_maxima:vigente==null?null:Math.min(vigente,evaluada??vigente)};
}
function semilla(p,m,activos){
  const alts=new Map(v.lista(m.alternativas_seleccionadas).map(a=>[Number(a.id_activo),a]));
  return [...new Set(v.lista(m.activos_seleccionados).map(v.id).filter(Boolean))].map(id=>{
    const a=activos.get(id);const lim=a?cantidadEvaluada(p,m,a):null;const q=lim?(lim.cantidad_evaluada??lim.cantidad_existente):null;
    return {id_activo:id,id_item:v.id(alts.get(id)?.id_item),cantidad:q,origen:'diagnostico_v3'};
  });
}
const disponible=i=>i?.disponible===true&&i.estado==='activo'&&i.estado_proveedor==='activo';
const precioValido=i=>i?.precio_base!=null&&i.precio_base!==''&&Number.isSafeInteger(Number(i.precio_base))&&Number(i.precio_base)>=0&&Number(i.precio_base)<=1e12;
function validarCantidad(p,m,a,q){
  const max=cantidadEvaluada(p,m,a).cantidad_maxima;
  if(!cantidadValida(q)||max==null||Number(q)>max)throw Error('La cantidad de reemplazo del activo '+a.id_activo+' debe estar entre 1 y '+(max??0)+'.');
  return max;
}
function camposEvaluacion(e){
  const r=e?.evaluacion_v3;
  return {estado_ambiental:r?.estado??'pendiente_dato',ahorro_estimado_anual:r?.estado==='elegible'?r.ahorro_anual_estimado:null,
    unidad_ahorro:r?.unidad??null,version_regla:r?.version_taxonomia??motor.VERSION,
    evaluacion_v3:r??null,metricas:e?.metricas??null,ra07:e?.ra07??null,snapshot_v3:e?.snapshot_v3??null};
}
async function evaluarLineas(db,p,m,lineas,activos,productos){
  const ctx=await motor.cargarContexto(db,p.id_mipyme,lineas.map(l=>Number(l.id_activo)),m.referencias_facturas_v3?.ids_facturas??null);
  // Preserve the original tariff and baseline when a V3 diagnosis captured them.
  const refs=m.referencias_facturas_v3;
  if(refs&&typeof refs==='object'&&refs.tarifas&&refs.lineas_base){ctx.tarifas=refs.tarifas;ctx.contextoFacturas=refs;}
  const filas=[];
  for(const l of lineas){
    const id=Number(l.id_activo),a=activos.get(id),item=productos.get(Number(l.id_item));
    const q=Number(l.cantidad);
    let e=null;
    if(a&&item&&disponible(item)&&precioValido(item)&&cantidadValida(q)&&q<=cantidadEvaluada(p,m,a).cantidad_maxima&&v.verificarCompatibilidad(a,item)){
      const c=ctx.activos.get(id),origen=alternativaOrigen(m,id)?.snapshot_v3;
      if(c&&c.tipo_intervencion!=='adquisicion_nueva'&&origen?.entrada?.intervencion!=='adquisicion_nueva'){
        // Original technical baseline, if present; new product data always come from the catalog.
        const entrada=origen?.entrada;
        if(entrada&&origen.version===motor.VERSION&&Number(origen.id_activo)===id&&entrada.categoria===c.codigo_taxonomia){
          ctx.activos.set(id,{...c,datos_tecnicos:entrada.anterior,datos:{...v.objeto(c.datos),fve_sugerencias_ia:{},fve_perfil_uso:entrada.perfil},...entrada.empresa});
        }
        e=motor.evaluarProducto(ctx,id,item,{intervencion:'reemplazo',cantidad:q});
        if(e.snapshot_v3)e.snapshot_v3.fuente_linea_base=entrada&&origen.version===motor.VERSION&&Number(origen.id_activo)===id&&entrada.categoria===c.codigo_taxonomia?'diagnostico_origen':'inventario_vigente';
      }
    }
    filas.push({id_activo:id,id_item:v.id(l.id_item),cantidad:l.cantidad==null?null:q,
      activo_nombre:a?.nombre??l.activo_nombre??`Activo #${id}`,nombre_producto:item?.nombre??null,
      nombre_proveedor:item?.nombre_proveedor??null,id_proveedor:item?.id_proveedor??null,
      precio_base:precioValido(item)?Number(item.precio_base):null,disponible:disponible(item),
      origen:l.origen??'asesor_fve',...(a?cantidadEvaluada(p,m,a):{cantidad_existente:null,cantidad_evaluada:null,cantidad_maxima:null}),
      ...camposEvaluacion(e)});
  }
  const {facturas: _facturas,...referencias}=ctx.contextoFacturas;
  return {version:VERSION,id_diagnostico:Number(p.id_diagnostico),lineas:filas,
    resumen:motor.resumenV3(filas),control_ra05:motor.controlRA05(filas,referencias),referencias_facturas_v3:referencias};
}
function claves(lineas){return lineas.map(l=>`${Number(l.id_activo)}:${v.id(l.id_item)??''}:${Number(l.cantidad)}`).sort().join('|');}
function eventoCoincide(evento,p,lineas){
  const d=evento?.detalle;
  return !!(evento?.id_evento&&d?.version===VERSION&&Number(d.id_diagnostico)===Number(p.id_diagnostico)&&Array.isArray(d.lineas)&&d.lineas.length===lineas.length&&claves(d.lineas)===claves(lineas));
}
async function recuperarEvento(db,p,lineas){
  const r=await db.query(`SELECT id_evento,detalle FROM public.fve_evento_negociacion WHERE id_proceso=$1 AND accion=$2 ORDER BY id_evento DESC LIMIT 1`,[p.id_proceso,ACCION]);
  const e=r.rows[0];return eventoCoincide(e,p,lineas)?e:null;
}
function referencia(e,l){return {tipo:'fve_evento_negociacion',id_evento:String(e.id_evento),id_activo:Number(l.id_activo),version:VERSION};}
function conReferencia(e){return e.detalle.lineas.map(l=>({...l,referencia_evaluacion:referencia(e,l)}));}
function evaluarConfirmacion(filas){
  if(filas.some(l=>!l.id_item||!l.disponible||l.precio_base==null||l.estado_ambiental!=='elegible'))throw Error('Confirma solamente productos disponibles y elegibles con su evaluación V3. Revisa los activos pendientes o que no cumplen.');
}
function verificarVigencia(l,f){
  const nuevo=l.snapshot_v3?.entrada?.nuevo,traza=l.snapshot_v3?.normalizacion_catalogo;
  const reevaluado=f&&Object.hasOwn(f,'especificaciones')&&traza?normalizarCatalogoV3(l.snapshot_v3.entrada.categoria,f):null;
  const actual=f?.snapshot_v3?.entrada?.nuevo??reevaluado?.nuevo??(f&&Object.hasOwn(f,'especificaciones')?{...v.objeto(f.especificaciones),tipo_item:f.tipo_item}:null);
  if(reevaluado&&actual===reevaluado.nuevo&&l.snapshot_v3.entrada.categoria==='NEVERAS_REFRIGERACION'&&nuevo?.tipo_refrigeracion){
    const {tipoProducto}=require('./fveRefrigeracionSV3');
    const {norm}=require('./fveCapturaAsesorSV3');
    if(norm(actual.tipo_refrigeracion)!==tipoProducto(f))actual.tipo_refrigeracion=tipoProducto(f);
  }
  const trazaActual=f?.snapshot_v3?.normalizacion_catalogo??reevaluado?.traza;
  if(traza&&!isDeepStrictEqual(traza,trazaActual))return false;
  return !!(f&&nuevo&&actual&&(!Object.hasOwn(f,'estado_ambiental')||f.estado_ambiental===l.estado_ambiental)&&isDeepStrictEqual(nuevo,actual)&&Number(l.id_item)===Number(f.id_item)&&Number(l.cantidad)===Number(f.cantidad)&&
    f.disponible===true&&precioValido({precio_base:f.precio_base})&&Number(l.precio_base)===Number(f.precio_base)&&
    Number(l.cantidad)<=Number(f.cantidad_maxima)&&Number(l.id_proveedor)===Number(f.id_proveedor));
}
module.exports={VERSION,ACCION,metricasOrigen,semilla,cantidadEvaluada,validarCantidad,cantidadValida,disponible,precioValido,evaluarLineas,evaluarConfirmacion,eventoCoincide,recuperarEvento,conReferencia,verificarVigencia,referencia};
