// index.js
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const auth = require('./middleware/auth');
const rolesRoutes = require('./routes/rol.routes');
const userRoutes = require('./routes/user.routes');
const servicesRoutes = require('./routes/services.routes');
const permissionRoutes = require('./routes/permission.routes');
const loginRoutes = require('./routes/login.routes');
const clientRoutes = require('./routes/client.routes');
const asesorRoutes = require('./routes/asesor.routes');
const activoRoutes = require('./routes/activo.routes');
const consumoRoutes = require('./routes/consumo.routes');
const proveedorRoutes = require('./routes/proveedor.routes');
const catalogoRoutes = require('./routes/catalogo.routes');
const diagnosticoRoutes = require('./routes/diagnostico.routes');
const planTrabajoRoutes = require('./routes/plan.trabajo.routes');
const calendarioRoutes = require('./routes/calendario.routes');
const fveRoutes = require('./routes/fve.routes');
const fveIntegralRoutes = require('./routes/fve.integral.routes');
const fveInventarioRoutes = require('./routes/fve.inventario.routes');
const fveEvaluacionRoutes = require('./routes/fve.evaluacion.routes');
const ambientalRoutes = require('./routes/ambiental.routes');
const prospectoRoutes = require('./routes/prospecto.routes');

const { createBrowserPolicy, responseSecurity } = require('./middleware/browserSecurity');
const browserPolicy = createBrowserPolicy();
const app = express();
app.disable('x-powered-by');
app.use(responseSecurity);
app.use(browserPolicy.enforceOrigin);
app.use(cors(browserPolicy.corsOptions));
app.use(express.json());

// ruta de prueba
app.get('/api/ping', (req, res) => {
  res.json({ msg: 'API FINANZAS VERDES ok 👌' });
});

// montar rutas de roles bajo /api/roles
app.use('/api/login', loginRoutes);
app.use('/api/rol', auth, rolesRoutes);
app.use('/api/user', auth, userRoutes);
app.use('/api/services', servicesRoutes);
app.use('/api/permission', auth, permissionRoutes);
app.use('/api/client', auth, clientRoutes);
app.use('/api/asesor', auth, asesorRoutes);
app.use('/api/uploads', auth, require('./routes/archivoSeguro.routes'));
app.use('/api/activo', auth, activoRoutes);
app.use('/api/consumo', auth, consumoRoutes);
app.use('/api/proveedor', auth, proveedorRoutes);
app.use('/api/catalogo', auth, catalogoRoutes);
app.use('/api/diagnostico', auth, diagnosticoRoutes);
app.use('/api/plantrabajo', auth, planTrabajoRoutes);
app.use('/api/calendario', auth, calendarioRoutes);
app.use('/api/fve', auth, fveRoutes);
app.use('/api/fve', auth, fveIntegralRoutes);
app.use('/api/fve', auth, fveInventarioRoutes);
app.use('/api/fve', auth, fveEvaluacionRoutes);
app.use('/api/ambiental', auth, ambientalRoutes);
app.use('/api/prospecto', auth, prospectoRoutes);

app.use(
  '/uploads',
  auth, require('./routes/archivoSeguro.routes')
);


const PORT = 4000;

const {
  iniciarScheduler
} = require('./services/scheduler');
 
if (process.env.FV_DEMO_WEB_COOKIE_MODE === '1') {
  const { startDemoWeb } = require('./services/demoWebServer');
  startDemoWeb({app,express,pool:require('./db')}).catch(err => {
    console.error('Arranque de prueba web DEMO detenido:', err?.code || err?.message || 'Error');
    process.exit(1);
  });
} else {
  if (process.env.DISABLE_SCHEDULER !== 'true') {
    iniciarScheduler();
  }
  app.listen(PORT, () => {
    console.log(`Servidor finanzas verdes escuchando en http://localhost:${PORT}`);
  });
}
