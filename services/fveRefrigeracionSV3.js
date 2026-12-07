'use strict';
const {datosEfectivos,norm} = require('./fveCapturaAsesorSV3');
const {normalizarCatalogoV3} = require('./fveNormalizacionCatalogoV3');
const TIPOS = new Set(['domestica','comercial cerrada','comercial abierta']);
function canon(v){
 const t=norm(v);
 if(TIPOS.has(t))return t;
 if(/^(?:refrigeracion |nevera |refrigerador )?domestic[oa]$/.test(t))return 'domestica';
 if(/^(?:refrigeracion |refrigerador )?comercial cerrad[oa]$/.test(t))return 'comercial cerrada';
 if(/^(?:refrigeracion |refrigerador )?comercial abiert[oa]$/.test(t))return 'comercial abierta';
 return null;
}
function nombreExplicito(nombre){
 const t=norm(nombre);
 const candidatos=[];
 if(/\b(?:nevera|refrigerador|refrigeracion) domestic[oa]\b/.test(t))candidatos.push('domestica');
 if(/\b(?:refrigeracion|refrigerador|nevera|exhibidor|vitrina) comercial cerrad[oa]\b/.test(t))candidatos.push('comercial cerrada');
 if(/\b(?:refrigeracion|refrigerador|nevera|exhibidor|vitrina) comercial abiert[oa]\b/.test(t))candidatos.push('comercial abierta');
 return candidatos.length===1?candidatos[0]:null;
}
function tipoActivo(a){
 const codigo=a?.codigo_taxonomia??a?.caracterizacion?.codigo_taxonomia;
 const guardados=(!codigo||codigo==='NEVERAS_REFRIGERACION')?(a?.datos_tecnicos??a?.caracterizacion?.datos_tecnicos):null;
 const {datos}=datosEfectivos('NEVERAS_REFRIGERACION',guardados,a?.datos);
 const t=canon(datos.tipo_refrigeracion),n=nombreExplicito(a?.nombre)||canon(a?.tipo);
 return t&&n&&t!==n?null:t||n||null;
}
function tipoProducto(p){
 const r=normalizarCatalogoV3('NEVERAS_REFRIGERACION',p||{});
 if(r.traza.conflictos.includes('tipo_refrigeracion'))return null;
 const t=canon(r.nuevo.tipo_refrigeracion), n=nombreExplicito(p?.nombre)||canon(p?.tipo_item);
 return t&&n&&t!==n?null:t||n||null;
}
function compatibilidadRefrigeracion(a,p){
 const actual=tipoActivo(a), nuevo=tipoProducto(p);
 return {actual,nuevo,compatible:!!actual&&actual===nuevo};
}
module.exports={canon,tipoActivo,tipoProducto,compatibilidadRefrigeracion};
