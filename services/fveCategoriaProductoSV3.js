'use strict';
const {claseProducto,normalizar}=require('./diagnosticoAlternativas');
const {nombreCategoria,CODIGO_POR_CLASE:clases}=require('./fveCategoriasSV3');
const {tipoProducto}=require('./fveRefrigeracionSV3');
function clasificarProducto(p){
 const clase=claseProducto(p);
 const codigo=clase==='horno'&&/\b(?:gas|glp)\b/.test(normalizar(p?.nombre))?null:clases[clase]||null;
 const subtipo=codigo==='NEVERAS_REFRIGERACION'?tipoProducto(p):null;
 return {codigo_taxonomia:codigo,categoria_taxonomia:nombreCategoria(codigo),subtipo_refrigeracion:subtipo};
}
module.exports={clasificarProducto};
