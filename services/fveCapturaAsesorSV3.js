'use strict';
const {camposExistentes,validarDatosExistentes} = require('./fveClasificacionActivo');
const {camposCapturaActivo} = require('./fveHorariosUso');
// Captura de secciones 3 y 4.1; perfil de uso aprobado permanece separado.
const VISIBLES = Object.freeze({
  "NEVERAS_REFRIGERACION": [
    "consumo_actual_kwh_mes",
    "capacidad_actual_l"
  ],
  "AIRES_ACONDICIONADOS": [
    "capacidad_actual_btu_h"
  ],
  "LUMINARIAS": [
    "tecnologia_anterior",
    "potencia_anterior_w"
  ],
  "HORNOS": [
    "capacidad_actual_l"
  ],
  "LAVADORAS": [
    "capacidad_actual_kg"
  ],
  "SECADORAS": [
    "capacidad_actual_kg"
  ],
  "CALENTADORES_AGUA": [
    "tecnologia_anterior",
    "capacidad_actual_l"
  ],
  "TELEVISORES": [
    "tamano_actual_pulgadas"
  ],
  "MICROONDAS_VITRINAS": [
    "potencia_anterior_w"
  ],
  "EXTRACTORES": [
    "potencia_anterior_w"
  ],
  "VENTILADORES": [
    "potencia_anterior_w"
  ],
  "BATIDORAS_MOLINOS": [
    "potencia_anterior_w",
    "capacidad_actual_l",
    "capacidad_actual_kg"
  ],
  "SANITARIOS": [
    "descarga_anterior_l"
  ],
  "GRIFERIA": [
    "tipo_punto_agua",
    "caudal_anterior_l_min"
  ],
  "REDUCTORES_CAUDAL": [
    "tipo_punto_agua",
    "caudal_anterior_l_min"
  ],
  "LAVAVAJILLAS_INDUSTRIAL": [
    "consumo_actual_l_ciclo",
    "consumo_actual_kwh_ciclo"
  ]
});

const obj = v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const norm = v=>String(v??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase().replace(/\s+/g,' ');
const presente = v=>v!==null&&v!==undefined&&String(v).trim()!==''&&!/^(?:no se conoce|no sabe|desconocid[oa]|sin dato|no disponible|n\/?a)$/i.test(norm(v));
function politica(codigo){
 const campos=camposCapturaActivo(camposExistentes(codigo),codigo);
 if(codigo==='LUMINARIAS') {
  const tecnologia=campos.find(c=>c.codigo==='tecnologia_anterior');
  if(tecnologia)tecnologia.opciones=["Incandescente","Halógena","Fluorescente compacta","Tubo fluorescente T8","Fluorescente (tipo no identificado)","LED"];
 }
 const permitidos=new Set(['anio_equipo_anterior',...(VISIBLES[codigo]||[])]);
 const visibles=campos.filter(c=>permitidos.has(c.codigo)).map(c=>({...c}));
 // El consumo del equipo existente puede faltar: SV admite una referencia documentada.
 if(codigo==='NEVERAS_REFRIGERACION')for(const c of visibles)if(c.codigo==='consumo_actual_kwh_mes')c.requerido=false;
 const internos=campos.filter(c=>!permitidos.has(c.codigo)).map(c=>({...c,requerido:false}));
 return {visibles,internos,campos};
}
const fuentes=new Set(['placa','etiqueta','fotografia','manual','ficha_tecnica','fabricante']);
function evidenciaValida(item,campo){
 if(!item||item.estado!=='sugerido'||!fuentes.has(norm(item.fuente))||typeof item.evidencia!=='string'||item.evidencia.trim().length<8||item.evidencia.length>500)return null;
 // No trasladar al motor extrapolaciones, estimaciones o referencias de modelos similares.
 if(/\b(?:estimad[oa]s?|aproximad[oa]s?|supuest[oa]s?|inferid[oa]s?|probable|similar(?:es)?|equivalente(?:s)?|no se (?:conoce|observa|verifica)|sin confirmar)\b/.test(norm(item.evidencia)))return null;
 if(!presente(item.valor))return null;
 const v=validarDatosExistentes({[campo.codigo]:item.valor},[{...campo,requerido:false}]);
 if(v.error||!Object.hasOwn(v.normalizados,campo.codigo))return null;
 const valor=v.normalizados[campo.codigo];
 if(typeof valor==='number'&&valor<=0)return null;
 return {valor,fuente:item.fuente,evidencia:item.evidencia};
}
// Los datos extraidos por IA permanecen en activo.datos.fve_sugerencias_ia.
// Solo se completan datos internos faltantes, nunca se reemplaza una declaracion confirmada.
// El resultado es una entrada de evaluacion nueva, no una escritura ni una medicion.
function datosEfectivos(codigo,guardados,datosActivo){
 const datos={...obj(guardados)},traza={};
 const sugerencias=obj(obj(datosActivo).fve_sugerencias_ia);
 for(const campo of politica(codigo).internos){
  if(campo.codigo==='fuente_ficha_tecnica'||presente(datos[campo.codigo]))continue;
  const e=evidenciaValida(sugerencias[campo.codigo],campo);
  if(!e)continue;
  // Para tipo de refrigeracion solo aceptar valores inequivocos.
  if(campo.codigo==='tipo_refrigeracion'&&!['domestica','comercial cerrada','comercial abierta'].includes(norm(e.valor)))continue;
  datos[campo.codigo]=e.valor;traza[campo.codigo]={...e,origen:'ia_evidencia_equipo_actual'};
 }
 // Identificar una ficha solo si existe evidencia explicita de manual/fabricante/ficha
 // y corresponde al mismo valor de consumo o potencia utilizado. No usar la placa como ficha.
 if(!presente(datos.fuente_ficha_tecnica)){
  const magnitudes=['consumo_actual_kwh_mes','consumo_actual_kwh_ciclo','consumo_actual_l_ciclo','potencia_anterior_w','caudal_anterior_l_min','descarga_anterior_l'];
  for(const k of magnitudes){
   const c=politica(codigo).campos.find(x=>x.codigo===k);
   const e=c&&evidenciaValida(sugerencias[k],c);
   if(e&&['manual','ficha_tecnica','fabricante'].includes(norm(e.fuente))&&presente(datos[k])&&Number(datos[k])===Number(e.valor)){
    datos.fuente_ficha_tecnica=(`${e.fuente}: ${e.evidencia}`).slice(0,200);
    traza.fuente_ficha_tecnica={...e,origen:'ia_evidencia_equipo_actual',campo:k};break;
   }
  }
 }
 return {datos,traza};
}
module.exports={VISIBLES,politica,datosEfectivos,evidenciaValida,norm};
