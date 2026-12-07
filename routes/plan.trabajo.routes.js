// routes/roles.routes.js
const express = require('express');
const router = express.Router();
const requirePermissions = require('../middleware/requirePermissions');
const g = require('../middleware/accesoRegistros').guardas;
const { createPlanTrabajo, getPlanesTrabajo, updatePlanTrabajo, completarTarea, toggleEstadoTarea, getMisPlanesTrabajo } = require('../controllers/plan.trabajo.controller');

// GET /api/plantrabajo
router.get('/mipyme/:id', requirePermissions(["Obtener planes de trabajo"]), g.porId('empresa'), getPlanesTrabajo);
router.get('/', requirePermissions(["Obtener planes de trabajo"]), getMisPlanesTrabajo);

// POST /api/plantrabajo
router.post('/', requirePermissions(["Crear plan de trabajo"]), g.porBody('empresa','id_mipyme'), g.actor, createPlanTrabajo);

// PATCH /api/plantrabajo
router.patch('/tarea/:idTarea/toggle', requirePermissions(["Completar tarea"]), g.porId('tarea','idTarea'), g.actor, toggleEstadoTarea);
router.patch('/:id', requirePermissions(["Editar plan de trabajo"]), g.porId('plan'), g.actor, updatePlanTrabajo);

module.exports = router;
