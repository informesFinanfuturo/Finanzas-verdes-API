'use strict';
// Nombres oficiales: Documento Tecnico SV V3, seccion 3, paginas impresas 9-10.
const NOMBRES = Object.freeze({
  "NEVERAS_REFRIGERACION": "Neveras y refrigeración",
  "AIRES_ACONDICIONADOS": "Aires acondicionados",
  "LUMINARIAS": "Luminarias",
  "HORNOS": "Hornos eléctricos",
  "LAVADORAS": "Lavadoras",
  "SECADORAS": "Secadoras",
  "CALENTADORES_AGUA": "Calentadores de agua",
  "TELEVISORES": "Televisores",
  "MICROONDAS_VITRINAS": "Microondas y vitrinas calientes",
  "EXTRACTORES": "Extractores",
  "VENTILADORES": "Ventiladores",
  "BATIDORAS_MOLINOS": "Batidoras y molinos",
  "SANITARIOS": "Sanitarios",
  "GRIFERIA": "Grifería",
  "REDUCTORES_CAUDAL": "Reductores de caudal",
  "LAVAVAJILLAS_INDUSTRIAL": "Lavavajillas industrial"
});
const nombreCategoria = codigo => NOMBRES[codigo] || null;
const TIPOS_OFICIALES = Object.freeze(Object.values(NOMBRES));
const CODIGO_POR_CLASE = Object.freeze({nevera:'NEVERAS_REFRIGERACION',congelador:'NEVERAS_REFRIGERACION',aire:'AIRES_ACONDICIONADOS',iluminacion:'LUMINARIAS',horno:'HORNOS',lavadora:'LAVADORAS',secadora:'SECADORAS',calentador:'CALENTADORES_AGUA',televisor:'TELEVISORES',microondas:'MICROONDAS_VITRINAS',vitrina_caliente:'MICROONDAS_VITRINAS',extractor:'EXTRACTORES',ventilador:'VENTILADORES',batidora:'BATIDORAS_MOLINOS',molino:'BATIDORAS_MOLINOS',sanitario:'SANITARIOS',griferia:'GRIFERIA',reductor:'REDUCTORES_CAUDAL',lavavajillas:'LAVAVAJILLAS_INDUSTRIAL'});
module.exports = {NOMBRES,nombreCategoria,TIPOS_OFICIALES,CODIGO_POR_CLASE};
