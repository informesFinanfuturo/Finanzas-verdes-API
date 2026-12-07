'use strict';

const { isDeepStrictEqual } = require('node:util');
const VERSION = 1; // Esquema JSONB existente.
const VERSION_CAPTURA = 4; // Tres duraciones obligatorias, en años enteros.
const CAMPOS = ['experiencia', 'negocio', 'ubicacion'];
const ETIQUETAS = {
  experiencia: 'Experiencia en la actividad', negocio: 'Antiguedad del negocio propio',
  ubicacion: 'Antiguedad en la ubicacion actual'
};
const esObjeto = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const idPositivo = n => Number.isSafeInteger(n) && n > 0 && n <= 2147483647;
const error = (m, status = 400) => Object.assign(new Error(m), { status });

function hoyColombia(instante = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(instante).map(p => [p.type, p.value]));
  return `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}`;
}
function fechaValida(v, hoy) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v.slice(0, 4) === '0000' || v > hoy) return false;
  const n = new Date(v + 'T00:00:00Z');
  return Number.isFinite(n.getTime()) && n.toISOString().slice(0, 10) === v;
}
function claves(v, permitidas) {
  return esObjeto(v) && Object.keys(v).every(k => permitidas.includes(k));
}
function datoCapturado(raw, campo, hoy) {
  const label = ETIQUETAS[campo];
  if (!claves(raw, ['modo','anios']) || raw.modo !== 'aproximado' || !Number.isSafeInteger(raw.anios) || raw.anios < 0 || raw.anios > Number(hoy.slice(0,4))) {
    throw error(`${label}: ingresa una cantidad valida de anos (entera, cero o mayor).`);
  }
  return {modo:'aproximado', anios:raw.anios === 0 ? 0 : raw.anios};
}
function validarCaptura(raw, hoy = hoyColombia()) {
  if (!claves(raw, ['version', 'revision_esperada', ...CAMPOS]) || raw.version !== VERSION_CAPTURA || !Number.isSafeInteger(raw.revision_esperada) || raw.revision_esperada < 0) throw error('Trayectoria empresarial invalida. Recarga la informacion.');
  const experiencia = datoCapturado(raw.experiencia, 'experiencia', hoy);
  const negocio = datoCapturado(raw.negocio, 'negocio', hoy);
  const ubicacion = datoCapturado(raw.ubicacion, 'ubicacion', hoy);
  return { version: VERSION_CAPTURA, revision_esperada: raw.revision_esperada, experiencia, negocio, ubicacion };
}
function datoOriginal(d) {
  if (!esObjeto(d)) return null;
  switch (d.modo) {
    case 'fecha': return {modo: d.modo, fecha: d.fecha};
    case 'anio': return {modo: d.modo, anio: d.anio};
    case 'aproximado': return {modo: d.modo, anios: d.anios};
    case 'no_sabe': case 'no_aplica': return {modo: d.modo};
    default: return null;
  }
}
// Años completos: no se adelanta un aniversario por redondeo.
function aniosActuales(d, hoy) {
  if (d?.modo !== 'aproximado' || !Number.isSafeInteger(d.anios) || d.anios < 0 || !fechaValida(d.fecha_declaracion, hoy)) return null;
  const completos = Number(hoy.slice(0,4)) - Number(d.fecha_declaracion.slice(0,4)) - (hoy.slice(5) < d.fecha_declaracion.slice(5) ? 1 : 0);
  return d.anios + completos;
}
function guardarDato(d, anterior, hoy, origen = 'declarado') {
  if (anterior && anterior.origen === origen && fechaValida(anterior.fecha_declaracion, hoy)) {
    if (d.modo === 'aproximado' && anterior.modo === 'aproximado' && aniosActuales(anterior,hoy) === d.anios) return anterior;
    if (d.modo !== 'aproximado' && isDeepStrictEqual(datoOriginal(anterior),d)) return anterior;
  }
  return { ...d, origen, fecha_declaracion: hoy };
}
function prepararTrayectoria(captura, anterior, idEmpresario, hoy = hoyColombia()) {
  if (!idPositivo(idEmpresario)) throw error('Empresario invalido.');
  const revision = anterior?.revision ?? 0;
  if (anterior && (anterior.version !== VERSION || !Number.isSafeInteger(revision) || revision < 1)) throw error('Version de trayectoria no compatible. Recarga la informacion.', 409);
  if (captura.revision_esperada !== revision) throw error('Otra persona actualizo la trayectoria. Recarga la empresa antes de guardar.', 409);
  const mismo = anterior?.id_empresario === idEmpresario;
  const previa = mismo ? anterior : null;
  const ubicacion = guardarDato(captura.ubicacion, previa?.ubicacion, hoy);
  const siguiente = {
    version: VERSION, version_captura: VERSION_CAPTURA, id_empresario: idEmpresario,
    experiencia: guardarDato(captura.experiencia, previa?.experiencia, hoy),
    negocio: guardarDato(captura.negocio, previa?.negocio, hoy),
    ubicacion,
    // Compatibilidad con CHECK v1: no son respuestas del empresario.
    // La captura v4 retira ambos datos; el registro previo completo queda en audit_log.
    preexistente: 'no_sabe',
    establecimiento: {modo:'no_sabe', origen:'retirado_de_captura'},
    referencia_establecimiento: null
  };
  if (anterior) {
    const {revision: _r, ...antes} = anterior;
    if (isDeepStrictEqual(antes, siguiente)) return { valor: anterior, cambio: false };
  }
  return { valor: {...siguiente, revision: revision + 1}, cambio: true };
}
function trayectoriaParaEmpresario(actual, idEmpresario) {
  if (!actual) return null;
  if (actual.id_empresario === idEmpresario) return actual;
  // Si cambia el propietario, no atribuirle la experiencia del anterior.
  return {version: VERSION, version_captura: actual.version_captura ?? 1, revision: actual.revision, id_empresario: idEmpresario,
    experiencia: null, negocio: null, ubicacion: null};
}

// UPDATE y auditoria en una sola sentencia: si falla cualquiera, no se guarda nada.
// Los parametros fields/values son construidos exclusivamente por el controlador.
async function actualizarConTrayectoria(db, {fields = [], values = [], idMipyme, anterior, preparado, actor, revisionEmpresa}) {
  const f = [...fields], v = [...values];
  if (preparado.cambio) {
    if (!idPositivo(actor)) throw error('Usuario no autenticado.', 401);
    v.push(JSON.stringify(preparado.valor)); f.push(`trayectoria_empresarial = $${v.length}::jsonb`);
  }
  if (!f.length) return null;
  v.push(idMipyme); const id = `$${v.length}`;
  v.push(anterior == null ? null : JSON.stringify(anterior)); const prev = `$${v.length}::jsonb`;
  let guardia = '';
  if (revisionEmpresa !== undefined) {
    if (typeof revisionEmpresa !== 'string' || !/^[1-9][0-9]{0,9}$/.test(revisionEmpresa) || Number(revisionEmpresa) > 4294967295) throw error('Revision de empresa invalida');
    v.push(revisionEmpresa); guardia = ` AND xmin::text = $${v.length}`;
  }
  const update = `UPDATE public.mipyme SET ${f.join(', ')} WHERE id_mipyme = ${id} AND trayectoria_empresarial IS NOT DISTINCT FROM ${prev}${guardia} RETURNING *`;
  let sql = update;
  if (preparado.cambio) {
    v.push(actor); const a = `$${v.length}`;
    sql = `WITH actualizada AS (${update}), auditada AS (
      INSERT INTO public.audit_log (id_usuario_actor, accion, entidad, id_entidad, datos_anteriores, datos_nuevos, motivo)
      SELECT ${a}, 'MIPYME_TRAYECTORIA_GUARDADA', 'mipyme', id_mipyme, ${prev}, trayectoria_empresarial, 'Caracterizacion empresarial declarada'
      FROM actualizada RETURNING id_audit
    ) SELECT actualizada.* FROM actualizada CROSS JOIN auditada`;
  }
  const r = await db.query(sql, v);
  if (!r.rows.length) {
    const e = error('La informacion de la empresa cambio. Recarga antes de guardar.', 409);
    if (revisionEmpresa !== undefined) e.code = 'EMPRESA_REVISION_CONFLICTO';
    throw e;
  }
  return r;
}

module.exports = { hoyColombia, fechaValida, validarCaptura, prepararTrayectoria, trayectoriaParaEmpresario, actualizarConTrayectoria };
