'use strict';

const catalogo = require('../config/cuestionario_ambiental_v3.json');
const BLOQUES = ['1', '3', '4', '5'];
const esV3 = version => version === catalogo.codigo;
const redondear = (x, decimales) => Math.round((x + Number.EPSILON) * 10 ** decimales) / 10 ** decimales;

function verificarCatalogo(preguntas) {
  if (!Array.isArray(preguntas) || preguntas.length !== catalogo.preguntas.length) {
    throw new Error('Formulario ambiental V3 incompleto');
  }
  const mapa = new Map(preguntas.map(p => [Number(p.numero), p]));
  for (const esperado of catalogo.preguntas) {
    const p = mapa.get(esperado.numero);
    if (!p || Number(p.bloque) !== esperado.bloque || p.texto !== esperado.texto ||
        p.tipo !== esperado.tipo || p.opcional !== esperado.opcional ||
        JSON.stringify(p.opciones) !== JSON.stringify(esperado.opciones)) {
      throw new Error(`Criterio ambiental V3 ${esperado.criterio} no coincide con su version`);
    }
  }
}

function enriquecerPreguntas(preguntas) {
  verificarCatalogo(preguntas);
  const mapa = new Map(catalogo.preguntas.map(p => [p.numero, p]));
  return preguntas.map(p => ({ ...p, criterio: mapa.get(Number(p.numero)).criterio,
    verificacion: mapa.get(Number(p.numero)).verificacion }));
}

function calificarV3(respuestas, finalizar = false) {
  if (!respuestas || typeof respuestas !== 'object' || Array.isArray(respuestas)) {
    throw new Error('Formato de respuestas incorrecto');
  }
  const permitidas = new Set(catalogo.preguntas.map(p => String(p.numero)));
  for (const [id, r] of Object.entries(respuestas)) {
    if (!permitidas.has(id) || !r || typeof r !== 'object' || Array.isArray(r) ||
        (r.valor != null && !['Sí', 'No', 'No aplica'].includes(r.valor))) {
      throw new Error(`Respuesta ${id} invalida`);
    }
  }
  const puntajes = {};
  const faltantes = [];
  for (const bloque of BLOQUES) {
    const ps = catalogo.preguntas.filter(p => String(p.bloque) === bloque);
    const valores = ps.map(p => respuestas[String(p.numero)]?.valor);
    const sinRespuesta = ps.filter((p, i) => valores[i] == null);
    if (sinRespuesta.length) {
      faltantes.push(...sinRespuesta.map(p => p.criterio));
      continue;
    }
    const aplicables = valores.filter(v => v !== 'No aplica').length;
    const positivos = valores.filter(v => v === 'Sí').length;
    // null significa bloque completo sin criterios aplicables; ausente significa incompleto.
    puntajes[bloque] = aplicables === 0 ? null : redondear(5 * positivos / aplicables, 1);
  }
  if (finalizar && faltantes.length) throw new Error(`Responda los criterios obligatorios: ${faltantes.join(', ')}`);
  const notas = Object.values(puntajes).filter(v => v !== null);
  const indice = faltantes.length || notas.length === 0 ? null : redondear(notas.reduce((a, b) => a + b, 0) / notas.length, 2);
  return { puntajes, indice };
}

module.exports = { catalogo, esV3, verificarCatalogo, enriquecerPreguntas, calificarV3 };
