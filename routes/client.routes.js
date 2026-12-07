// routes/user.routes.js
const express = require('express');
const router = express.Router();
const requirePermissions = require('../middleware/requirePermissions');
const g = require('../middleware/accesoRegistros').guardas;
const { obtenerClaveBorrador } = require('../controllers/sessionDraft.controller');
const {
  getClients,
  createClient,
  updateClient,
  getClienteFull,
  createMipyme,
  updateMipyme,
  getPreviewInfoClient,
  getMipymeByUsuario,
  getActivosByUsuario,
  getConsumosByUsuario,
  createClientWithMipyme,
  inactiveClient,
  searchClientByNitOrDocumento,
  getClientsByEstado,
} = require('../controllers/client.controller');

// GET /api/client
router.get('/', requirePermissions(["Obtener clientes"]), g.listar, getClients);
router.get('/estado', requirePermissions(["Obtener clientes"]), g.listar, getClientsByEstado);
router.get('/images/:id', requirePermissions(["Obtener cliente"]), g.porId('cliente'), getPreviewInfoClient);
router.get('/mipyme/:id/draft-key', requirePermissions(['Obtener mipyme']), obtenerClaveBorrador);
router.get('/mipyme/:id', requirePermissions(["Obtener mipyme"]), g.porId('cliente'), getMipymeByUsuario);
router.get('/activo/:id', requirePermissions(["Obtener activos"]), g.porId('cliente'), getActivosByUsuario);
router.get('/consumo/:id', requirePermissions(["Obtener consumos"]), g.porId('cliente'), getConsumosByUsuario);
router.get('/search', requirePermissions(["Buscar cliente"]), g.listar, searchClientByNitOrDocumento);
router.get('/:id', requirePermissions(["Obtener cliente"]), g.porId('cliente'), getClienteFull);

// POST /api/client
router.post('/', requirePermissions(["Crear cliente"]), soloAltaDirectaAdministrativa, g.actor, createClient);
router.post('/mipyme', requirePermissions(["Crear mipyme"]), soloAltaDirectaAdministrativa, g.porBody('cliente','id_usuario'), g.actor, createMipyme);
// PARCHE_PROSPECTO_ALTA_DIRECTA_V1
// El asesor registra un prospecto y lo convierte; el alta directa se reserva a Administracion.
function soloAltaDirectaAdministrativa(req, res, next) {
  const rol = String(req.user?.nombre_rol || '').toLowerCase();
  if (rol !== 'administrador' && rol !== 'super administrador') {
    return res.status(403).json({ error: 'Use el flujo Prospectos -> Convertir en cliente' });
  }
  next();
}
router.post('/client-mipyme', requirePermissions(["Crear mipyme", "Crear cliente"]),
  soloAltaDirectaAdministrativa, g.actor, createClientWithMipyme);

// PUT /api/user
router.patch('/:id', requirePermissions(["Editar cliente"]), g.porId('cliente'), g.actor, updateClient);
router.patch('/mipyme/:id', requirePermissions(["Editar mipyme"]), updateMipyme);

// DELETE /api/user
router.delete('/:id', requirePermissions(["Desactivar cliente"]), g.porId('cliente'), inactiveClient);

module.exports = router;
