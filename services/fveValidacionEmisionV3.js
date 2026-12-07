'use strict';
const {isDeepStrictEqual}=require('node:util');
const motor=require('./diagnosticoEvaluacionV3');
const seleccion=require('./fveSeleccionV3');
const inversion=require('./fveInversionV3');
const negocio=require('./fveNegocio');
const VERSION='FVE-EMISION-SV3-1.0.0';
const normal=x=>x===undefined?null:JSON.parse(JSON.stringify(x));
const igual=(a,b)=>isDeepStrictEqual(normal(a),normal(b));
const exigir=(cond,msg)=>{if(!cond)throw Error(msg);};
const recursos=['energia','agua'];
const red=n=>Number(n.toFixed(6));
function validarTarifas(refs){
 exigir(refs&&typeof refs==='object'&&refs.tarifas&&refs.lineas_base,'Faltan las referencias de facturas de la evaluación V3.');
 for(const r of recursos){
  const t=refs.tarifas[r];if(t==null)continue;
  const b=refs.lineas_base[r];
  exigir(typeof t.valor==='number'&&Number.isFinite(t.valor)&&t.valor>0&&negocio.id(t.id_consumo)&&
   typeof t.mes_referencia==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(t.mes_referencia)&&!t.mes_referencia.startsWith('0000')&&
   Array.isArray(refs.ids_facturas)&&refs.ids_facturas.some(id=>Number(id)===Number(t.id_consumo))&&b&&
   (b.id_consumo==null||Number(b.id_consumo)===Number(t.id_consumo))&&
   (b.periodo_fin==null||String(b.periodo_fin).slice(0,7)===t.mes_referencia)&&
   (t.periodo_fin==null||String(t.periodo_fin).slice(0,7)===t.mes_referencia),
   `La tarifa de ${r} no tiene una referencia de factura y mes coherente. Confirma nuevamente la evaluación.`);
 }
}
function verificarSeleccion(original,recalculada){
 exigir(original?.version===seleccion.VERSION&&original.confirmado===true&&Array.isArray(original.lineas),'Falta una selección V3 confirmada.');
 validarTarifas(original.referencias_facturas_v3);
 exigir(igual(original.referencias_facturas_v3,recalculada.referencias_facturas_v3)&&igual(original.control_ra05,recalculada.control_ra05)&&igual(original.resumen,recalculada.resumen),'Cambiaron los resultados ambientales o las referencias de consumo. Vuelve a confirmar los reemplazos.');
 const mapa=new Map(recalculada.lineas.map(l=>[Number(l.id_activo),l]));
 exigir(mapa.size===original.lineas.length&&original.lineas.length===recalculada.lineas.length,'La selección ya no coincide con la evaluación confirmada.');
 for(const l of original.lineas){
  const actual=mapa.get(Number(l.id_activo));
  exigir(actual&&actual.estado_ambiental==='elegible','Una tecnología ya no cumple la evaluación V3. Vuelve a confirmar los reemplazos.');
  for(const k of ['id_item','cantidad','precio_base','id_proveedor','estado_ambiental','ahorro_estimado_anual','unidad_ahorro','version_regla','evaluacion_v3','metricas','ra07']){
   exigir(igual(l[k],actual[k]),'Cambió la evaluación o el importe de un reemplazo. Vuelve a confirmar la selección.');
  }
  for(const k of ['version','entrada','resultado','tarifas','ra07','fuente_linea_base']){
   exigir(igual(l.snapshot_v3?.[k],actual.snapshot_v3?.[k]),'La ficha técnica, línea base o versión de evaluación cambió. Vuelve a confirmar los reemplazos.');
  }
  if(l.snapshot_v3?.normalizacion_catalogo)exigir(igual(l.snapshot_v3.normalizacion_catalogo,actual.snapshot_v3?.normalizacion_catalogo),'Cambió la evidencia técnica del catálogo. Vuelve a confirmar los reemplazos.');
  mapa.delete(Number(l.id_activo));
 }
}
function resumenEmision(detalle){
 const refs=detalle.referencias_facturas_v3;validarTarifas(refs);
 const reemplazos=detalle.lineas.filter(l=>l.tipo_linea==='reemplazo');
 const control=motor.controlRA05(reemplazos,refs);
 exigir(igual(control,detalle.control_ra05),'El control de ahorro agregado no coincide con los resultados de la selección.');
 exigir(!inversion.verificarCierre(detalle),'La clasificación de la inversión no coincide con las líneas seleccionadas.');
 const ra07={};
 for(const r of recursos){
  const aplicables=[];
  for(const l of reemplazos){
   const esperado=motor.calcularRA07(l.evaluacion_v3,refs.tarifas);
   exigir(igual(l.ra07,esperado),'El ahorro económico no corresponde a la evaluación y tarifa de referencia.');
   if(esperado[r])aplicables.push(esperado[r].ahorro_cop_mes);
   else if(r==='energia'&&l.evaluacion_v3?.codigo_taxonomia==='LAVAVAJILLAS_INDUSTRIAL'&&!l.evaluacion_v3.energia_adicional)aplicables.push(null);
  }
  const estado=!aplicables.length?'no_aplica':aplicables.every(n=>typeof n==='number'&&Number.isFinite(n))?'calculado':'pendiente_dato';
  ra07[r]={estado,ahorro_cop_mes:estado==='calculado'?red(aplicables.reduce((a,b)=>a+b,0)):null,tarifa:estado==='no_aplica'?null:refs.tarifas[r]??null};
 }
 const valores=Object.values(ra07).filter(x=>x.estado!=='no_aplica');
 const total=valores.length&&valores.every(x=>x.estado==='calculado')?red(valores.reduce((a,b)=>a+b.ahorro_cop_mes,0)):null;
 // Compare rounded sums within the accumulated rounding of each line (six decimals).
 const ahorro=detalle.resumen?.ahorro_economico_mensual??null;
 exigir(total===null?ahorro===null:typeof ahorro==='number'&&Math.abs(total-ahorro)<=1e-6*Math.max(1,reemplazos.length),'El ahorro económico total no coincide con las líneas de reemplazo.');
 const publicacion=require('./fvePublicacionRA05');
 const publicacionRA05=publicacion.estado(control);
 return {version:VERSION,estado:'validado',ra05:control,ra07:{...ra07,ahorro_total_cop_mes:total},referencia_evaluacion_v3:detalle.referencia_evaluacion_v3,...(publicacionRA05.recursos_pendientes.length?{publicacion_ra05:publicacionRA05}:{})};
}
function verificarBorrador(actual,p,sel,adicional){
 const d=actual?.detalle;
 exigir(d&&Number(d.id_proceso)===Number(p.id_proceso)&&Number(d.id_diagnostico)===Number(p.id_diagnostico),'El borrador no pertenece al diagnóstico de origen.');
 exigir(String(d.referencia_evaluacion_v3)===sel.referencia_evaluacion_v3,'Regenera el borrador con la selección V3 confirmada.');
 const esperado=negocio.crearDetalle(sel.lineas,{permitirVacio:true});
 const lineas=inversion.reemplazos(esperado.lineas).concat(adicional.adicionales_evaluados);
 exigir(igual(lineas,d.lineas)&&igual(adicional.lineas_adicionales,d.lineas_adicionales)&&igual(adicional.clasificacion_inversion,d.clasificacion_inversion)&&d.total_inversion===adicional.clasificacion_inversion.total_inversion&&Number(actual.total_inversion)===d.total_inversion,'La propuesta no coincide con los productos, cantidades, precios o clasificación vigentes. Regenera el borrador.');
 exigir(igual(d.control_ra05,sel.control_ra05)&&igual(d.resumen,sel.resumen)&&igual(d.referencias_facturas_v3,sel.referencias_facturas_v3),'El borrador contiene resultados o tarifas distintos de la selección confirmada. Regenera el borrador.');
 const validacion=resumenEmision(d);
 exigir(d.validacion_emision==null||igual(d.validacion_emision,validacion),'La validación ambiental del borrador no coincide con los resultados. Regenera el borrador.');
 return validacion;
}
module.exports={VERSION,validarTarifas,verificarSeleccion,resumenEmision,verificarBorrador};
