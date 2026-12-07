// routes/roles.routes.js
const express = require('express');
const router = express.Router();
const { createItem, getItemsMyCatalog, getItemById, updateItem, uploadImagenItem, deleteImagenItem } = require('../controllers/catalogo.controller');
const requirePermissions = require('../middleware/requirePermissions');
const upload = require('../upload');
const requireAdministrator = require('../middleware/requireAdministrator');
const { getCatalogoAdmin, getSyncHistory, getSyncById } = require('../controllers/adminCompat.controller');
const { iniciarSincronizacionManual } = require('../controllers/catalogo.sync.controller');
const { getSyncLogs } = require('../controllers/catalogo.logs.controller');
const fotosCatalogo = require('../controllers/catalogo.imagenes.controller');
const { getDetalleProductoAdmin, getImagenProductoAdmin } = require('../controllers/catalogo.detalle.admin.controller');

// GET /api/roles
//router.get('/', getRols);
router.get('/', requirePermissions(["Obtener catálogo"]), getItemsMyCatalog);
router.get('/admin', requireAdministrator, getCatalogoAdmin);
router.get('/admin/:id', requireAdministrator, getDetalleProductoAdmin);
router.get('/admin/:id/imagenes/:idArchivo', requireAdministrator, getImagenProductoAdmin);
router.get('/sync/history', requireAdministrator, getSyncHistory);
router.get('/sync/:id/logs', requireAdministrator, getSyncLogs);
router.get('/sync/:id', requireAdministrator, getSyncById);
// Auth is already applied at the /api/catalogo mount. Each photo rechecks item visibility.
router.get('/:id/fotografias', fotosCatalogo.list);
router.get('/:id/fotografias/portada', fotosCatalogo.cover);
router.get('/:id/fotografias/:tipo/:foto', fotosCatalogo.photo);
router.get('/:id', requirePermissions(["Obtener item catálogo"]), getItemById);

// POST /api/roles
router.post('/', requirePermissions(["Crear item catálogo"]), createItem);
router.post('/upload', upload.single('image'), uploadImagenItem);
router.post('/sync', requireAdministrator, iniciarSincronizacionManual);
router.post('/refresh', requireAdministrator, iniciarSincronizacionManual);

// PATCH /api/roles
router.patch('/:id', requirePermissions(["Editar item catálogo"]), updateItem);

// DELETE /api/catalogo
router.delete('/image/:id_archivo', requirePermissions(["Eliminar imagen catálogo"]), deleteImagenItem);


module.exports = router;
