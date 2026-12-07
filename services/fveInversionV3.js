'use strict';
// Clasificación PROYECTADA; la factura del proveedor verifica la compra en una fase posterior.
const {evaluarActivoV3,VERSION}=require('./fveMotorElegibilidadV3');
const {claseProducto}=require('./diagnosticoAlternativas');
const {clasificarProducto}=require('./fveCategoriaProductoSV3');
const {metricasSeleccion}=require('./diagnosticoEvaluacionV3');
const {normalizarCatalogoV3,aplicarControlDatos}=require('./fveNormalizacionCatalogoV3');
const {isDeepStrictEqual}=require('node:util');
const VERSION_INVERSION='FVE-INVERSION-SV3-1.0.0';
const tipos=new Set(['expansion','complementario','no_verde']);
const costos=new Set(['instalacion','materiales','adecuacion_electrica']);
const tipoComplementario=x=>/^(servicio|instalacion|materiales?|adecuacion electrica)$/.test(String(x??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim());
const id=x=>{const n=Number(x);return Number.isSafeInteger(n)&&n>0?n:null;};
const texto=(x,max)=>typeof x==='string'&&x.trim().length<=max?x.trim():'';
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x)?x:{};
const disponible=x=>x?.disponible===true&&x.estado==='activo'&&x.estado_proveedor==='activo';
const precio=x=>x?.precio_base!=null&&x.precio_base!==''&&Number.isSafeInteger(Number(x.precio_base))&&Number(x.precio_base)>=0&&Number(x.precio_base)<=1e12;
const clave=(l)=>l.tipo==='expansion'?`E:${l.id_item}`:l.tipo==='complementario'?`C:${l.id_item}:${l.vinculo_verde}`:`N:${l.id_item}`;
function validarEntradas(raw){
 if(!Array.isArray(raw)||raw.length>100)throw Error('Lista de productos adicionales inválida.');
 const vistos=new Set();
 return raw.map(x=>{
  const tipo=x?.tipo,id_item=id(x?.id_item),cantidad=Number(x?.cantidad);
  if(!tipos.has(tipo)||!id_item||!Number.isSafeInteger(cantidad)||cantidad<1||cantidad>10000)throw Error('Tipo, producto o cantidad adicional inválidos.');
  const l={tipo,id_item,cantidad};
  if(tipo==='expansion'){
   l.espacio_instalacion=texto(x.espacio_instalacion,300);
   if(!l.espacio_instalacion)throw Error('Registra el espacio de instalación del equipo adicional.');
  }else{
   l.justificacion=texto(x.justificacion,500);
   if(!l.justificacion)throw Error('Indica la relación de este producto con el proyecto.');
   if(tipo==='complementario'){
    l.tipo_costo=texto(x.tipo_costo,40);l.vinculo_verde=texto(x.vinculo_verde,50);
    if(!costos.has(l.tipo_costo)||!(/^[RE]:[1-9]\d*$/.test(l.vinculo_verde)))throw Error('El costo complementario necesita un tipo válido y un activo verde vinculado.');
   }
  }
  const k=clave(l);if(vistos.has(k))throw Error('Producto adicional repetido: ajusta la cantidad de la línea existente.');vistos.add(k);
  return l;
 });
}
function reemplazos(lineas){return lineas.map(l=>({...l,tipo_linea:'reemplazo',ruta_intervencion:'reemplazo',clave_linea:`R:${l.id_activo}`,clasificacion_inversion:l.estado_ambiental==='elegible'?'verde':'pendiente'}));}
function expansion(l,item,empresa,taxonomia){
 const categoria=clasificarProducto(item).codigo_taxonomia;
 const normalizado=normalizarCatalogoV3(categoria,item),nuevo=normalizado.nuevo;
 if(categoria==='NEVERAS_REFRIGERACION'&&require('./fveCapturaAsesorSV3').norm(nuevo.tipo_refrigeracion)!==clasificarProducto(item).subtipo_refrigeracion)nuevo.tipo_refrigeracion=clasificarProducto(item).subtipo_refrigeracion;
 const entrada={categoria,anterior:{},nuevo,perfil:{},empresa,intervencion:'adquisicion_nueva',cantidad:l.cantidad};
 const vigente=taxonomia.get(categoria);
 const evaluacion=categoria&&vigente?.habilitada===true&&vigente.version_regla===VERSION?aplicarControlDatos(evaluarActivoV3(entrada),normalizado.traza):categoria?{estado:'pendiente_dato',version_taxonomia:VERSION,pendientes:['Categoría V3 no habilitada o desactualizada.'],ahorro_anual_estimado:null,emisiones_evitadas_tco2e_anio:null}:{estado:'fuera_alcance',version_taxonomia:VERSION,pendientes:['Producto fuera del catálogo verde identificado.'],ahorro_anual_estimado:null,emisiones_evitadas_tco2e_anio:null};
 // No se modifica ni se relaja ningún criterio de expansión del motor actual.
 return {estado_ambiental:evaluacion.estado,clasificacion_inversion:evaluacion.estado==='elegible'?'verde':'pendiente',ruta_intervencion:'adquisicion_nueva',
  evaluacion_v3:evaluacion,version_regla:VERSION,metricas:metricasSeleccion(evaluacion,item,l.cantidad),snapshot_v3:{version:VERSION,entrada,normalizacion_catalogo:normalizado.traza,resultado:evaluacion},
  ahorro_estimado_anual:null,unidad_ahorro:null,ra07:null,espacio_instalacion:l.espacio_instalacion};
}
function evaluarAdicionales(raw,reemplazo,productos,empresa,taxonomia=new Map()){
 const entradas=validarEntradas(raw);
 if(entradas.length+reemplazo.length>100)throw Error('La propuesta admite hasta 100 líneas.');
 const verdes=new Map(reemplazos(reemplazo).filter(l=>l.clasificacion_inversion==='verde').map(l=>[l.clave_linea,l]));
 const filas=entradas.map(l=>{
  const i=productos.get(l.id_item);
  if(!disponible(i)||!precio(i))throw Error('Producto adicional sin disponibilidad o precio válido: '+l.id_item);
  const subtotal=Number(i.precio_base)*l.cantidad;
  if(!Number.isSafeInteger(subtotal))throw Error('Valor monetario fuera de rango.');
  const base={...l,tipo_linea:l.tipo,clave_linea:clave(l),id_activo:null,id_evaluacion:null,activo_nombre:l.tipo==='expansion'?'Equipo adicional':l.tipo==='complementario'?'Costo complementario':'Otro producto del proyecto',
   producto_nombre:i.nombre,id_proveedor:id(i.id_proveedor),proveedor_nombre:i.nombre_proveedor,cantidad:l.cantidad,precio_unitario:Number(i.precio_base),subtotal,
   especificaciones_catalogo:obj(i.especificaciones),tipo_item:i.tipo_item,ahorro_estimado_anual:null,unidad_ahorro:null,metricas:null,ra07:null};
  if(l.tipo==='expansion'){
   const f={...base,...expansion(l,i,empresa,taxonomia)};if(f.clasificacion_inversion==='verde')verdes.set(f.clave_linea,f);return f;
  }
  return {...base,estado_ambiental:'no_aplica',clasificacion_inversion:l.tipo==='no_verde'?'no_verde':'pendiente'};
 });
 for(const f of filas.filter(x=>x.tipo_linea==='complementario')){
  // A cost must be a necessary installation/material/electrical adaptation, not another classified appliance.
  if(!tipoComplementario(f.tipo_item)||claseProducto({tipo_item:f.tipo_item,nombre:f.producto_nombre})){
   f.motivo_pendiente='El costo debe corresponder a un servicio, instalación o material del catálogo, no a otro equipo.';continue;
  }
  if(!verdes.has(f.vinculo_verde)){f.motivo_pendiente='El costo debe estar asociado a un activo verde elegible incluido en la propuesta.';continue;}
  f.clasificacion_inversion='complementario';
 }
 return {entradas,filas};
}
function clasificar(lineas){
 const r={version:VERSION_INVERSION,estado:'proyectado',activos_verdes:0,costos_complementarios:0,activos_no_verdes:0,pendientes:0,total_inversion:0,componente_verde_potencial:0,porcentaje_verde_potencial:null};
 for(const l of lineas){
  const sub=l.subtotal??Number(l.precio_unitario??l.precio_base)*Number(l.cantidad);
  if(!Number.isSafeInteger(sub)||sub<0||!Number.isSafeInteger(r.total_inversion+sub))throw Error('Valor monetario fuera de rango.');
  r.total_inversion+=sub;
  const k={verde:'activos_verdes',complementario:'costos_complementarios',no_verde:'activos_no_verdes'}[l.clasificacion_inversion]??'pendientes';r[k]+=sub;
 }
 r.componente_verde_potencial=r.activos_verdes+r.costos_complementarios;
 if(r.total_inversion>0)r.porcentaje_verde_potencial=r.componente_verde_potencial/r.total_inversion*100;
 r.puede_confirmarse=lineas.some(l=>l.clasificacion_inversion==='verde')&&lineas.every(l=>['verde','complementario','no_verde'].includes(l.clasificacion_inversion));
 return r;
}
function verificarCierre(detalle){
 if(detalle?.clasificacion_inversion?.version!==VERSION_INVERSION)return null;
 const lineas=detalle.lineas??[];const verdes=new Set(lineas.filter(l=>l.clasificacion_inversion==='verde'&&l.estado_ambiental==='elegible').map(l=>l.clave_linea));
 if(!verdes.size)return 'La propuesta debe incluir al menos un activo verde elegible.';
 if(lineas.some(l=>l.clasificacion_inversion==='verde'?!verdes.has(l.clave_linea):l.clasificacion_inversion==='complementario'?l.tipo_linea!=='complementario'||!verdes.has(l.vinculo_verde):l.clasificacion_inversion!=='no_verde'||l.tipo_linea!=='no_verde'))return 'Existen líneas sin clasificación válida o complementos sin activo verde asociado.';
 const actual=clasificar(lineas);if(!actual.puede_confirmarse||!isDeepStrictEqual(actual,detalle.clasificacion_inversion)||actual.total_inversion!==detalle.total_inversion)return 'Clasificación de inversión inconsistente.';
 return '';
}
module.exports={VERSION_INVERSION,validarEntradas,reemplazos,evaluarAdicionales,clasificar,verificarCierre};
