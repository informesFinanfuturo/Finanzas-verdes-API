// routes/user.routes.js
const express = require('express');
const router = express.Router();
const requirePermissions = require('../middleware/requirePermissions');
const g = require('../middleware/accesoRegistros').guardas;
const {
  getUsers,
  createUser,
  updateAsesor,
} = require('../controllers/asesor.controller');
const { createCalendario, getClientsWithMyCalendarToday, cancelarCalendario, updateCalendario, getClientsWithMyCalendarRange } = require('../controllers/calendario.controller');

// GET /api/calendario
router.get('/today', requirePermissions(["Obtener agenda de hoy"]), getClientsWithMyCalendarToday);
router.post('/range', requirePermissions(["Obtener calendario"]), getClientsWithMyCalendarRange);

// POST /api/calendario
router.post('/', requirePermissions(["Crear calendario"]), g.crearCita, createCalendario);

// PUT /api/calendario
router.put('/:id', requirePermissions(["Editar calendario"]), g.editarCita, updateCalendario);

// DELETE /api/calendario
router.delete('/:id', requirePermissions(["Eliminar calendario"]), g.editarCita, cancelarCalendario);

module.exports = router;
