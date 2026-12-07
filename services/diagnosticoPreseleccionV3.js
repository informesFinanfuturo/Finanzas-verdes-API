'use strict';
const {alternativasCompatibles,normalizar} = require('./diagnosticoAlternativas');
const {resolverSugerencia} = require('./diagnosticoSugerenciaCatalogo');

// A draft is not a confirmed selection and never a green approval.
function preseleccionar(diagnostico, activos, catalogo) {
  const ids = new Map(activos.map(a => [Number(a.id_activo), a]));
  const result = [];
  const vistos = new Set();
  for (const a of diagnostico.metricas?.activos || []) {
    const id = Number(a?.id_activo);
    if (!Number.isSafeInteger(id) || id <= 0 || !ids.has(id) || vistos.has(id)) continue;
    vistos.add(id);
    const actual = ids.get(id);
    if ((diagnostico.metricas?.activos || []).filter(x=>normalizar(x.nombre_activo)===normalizar(a.nombre_activo)).length!==1) continue;
    const opciones = alternativasCompatibles(actual, catalogo.filter(p => p.disponible === true && p.estado === 'activo' && p.estado_proveedor === 'activo'));
    const sugerencia = resolverSugerencia({diagnostico, idActivo:id, alternativas:opciones});
    // Do not auto-select a product inferred only from historical prices/models.
    if (!sugerencia || sugerencia.origen !== 'evidencia_catalogo') continue;
    const producto = opciones.find(p => Number(p.id_item) === sugerencia.id_item);
    if (!producto) continue;
    result.push({
      id_activo:id, id_item:Number(producto.id_item), nombre:producto.nombre,
      tipo_item:producto.tipo_item, precio_base:producto.precio_base,
      proveedor:{id_proveedor:producto.id_proveedor,nombre:producto.nombre_proveedor},
      cantidad_activo:actual.cantidad ?? 1, fuente:'ia',
      origen_recomendacion:sugerencia.origen,
      proyeccion_ia:{consumo_energia_proyectado_mes:sugerencia.consumo_energia_proyectado_mes,
        consumo_agua_proyectado_mes:sugerencia.consumo_agua_proyectado_mes},
      consumo_referencia_ia:sugerencia.consumo_referencia_ia,
    });
  }
  return result;
}
module.exports = {preseleccionar};
