// routes/roles.routes.js
const express = require('express');
const router = express.Router();
const requirePermissions = require('../middleware/requirePermissions');
const g = require('../middleware/accesoRegistros').guardas;
const carga = require('../middleware/cargaPrivada').carga;
const {
  createActivo,
  getActivoById,
  updateActivo,
  uploadImagenActivo,
  deleteImagenActivo,
  analizarActivo,
  deleteActivo,
} = require('../controllers/activo.controller');
const estimacionesIA = require('../controllers/activo.estimaciones.controller');

// POST /api/activo
router.post('/', requirePermissions(["Crear activo"]), createActivo);
router.post('/upload', g.unoDe(['Crear activo','Editar activo']), carga('activo','image','id_activo'), uploadImagenActivo);
router.post('/analizar/:id', requirePermissions(["Analizar activo"]), g.porId('activo'), analizarActivo);

// Consulta y busqueda web voluntaria del asesor.
router.get('/:id/estimaciones', requirePermissions(["Obtener activo"]), estimacionesIA.estado);
router.post('/:id/estimaciones/investigar', requirePermissions(["Analizar activo"]), estimacionesIA.investigarActivo);

// GET /api/activo
router.get('/:id', requirePermissions(["Obtener activo"]), g.porId('activo'), getActivoById);

// PATCH /api/activo
router.patch('/:id', requirePermissions(["Editar activo"]), g.porId('activo'), g.actor, updateActivo);

// DELETE /api/activo
router.delete('/image/:id_archivo', requirePermissions(["Eliminar imagen activo"]), g.borrarArchivo('activo'), deleteImagenActivo);
router.delete('/:id', requirePermissions(["Eliminar activo"]), g.borrarActivo, deleteActivo);

module.exports = router;
