// routes/roles.routes.js
const express = require('express');
const router = express.Router();
const requirePermissions = require('../middleware/requirePermissions');
const g = require('../middleware/accesoRegistros').guardas;
const carga = require('../middleware/cargaPrivada').carga;
const { 
  createConsumo,
  updateConsumo,
  getConsumoById,
  uploadImagenConsumo,
  deleteArchivoConsumo,
  analizarConsumo,
  deleteConsumo,
  uploadDocumentoConsumo,
} = require('../controllers/consumo.controller');

// GET /api/roles
router.get('/:id', g.unoDe(['Obtener consumos','Obtener consumo']), g.porId('consumo'), getConsumoById);

// POST /api/roles
router.post('/', requirePermissions(["Crear consumo"]), g.porBody('empresa','id_mipyme'), g.actor, createConsumo);
router.post('/upload', g.unoDe(['Crear consumo','Editar consumo']), carga('consumo','image','id_consumo'), uploadImagenConsumo);
router.post('/documento/upload', g.unoDe(['Crear consumo','Editar consumo']), carga('consumo','documento','id_consumo'), uploadDocumentoConsumo);
router.post('/analizar/:id', requirePermissions(["Analizar consumo"]), g.porId('consumo'), analizarConsumo);


// PATCH /api/roles
router.patch('/:id', requirePermissions(["Editar consumo"]), g.porId('consumo'), updateConsumo);

// DELETE /api/activo
router.delete('/archivo/:id_archivo', requirePermissions(["Eliminar archivo consumo"]), g.borrarArchivo('consumo'), deleteArchivoConsumo);
router.delete('/:id', requirePermissions(["Eliminar consumo"]), g.porId('consumo'), deleteConsumo);

module.exports = router;
