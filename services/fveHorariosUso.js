'use strict';
const {TIPOS_OFICIALES} = require('./fveCategoriasSV3');

// FVE_HORARIOS_USO_V1: fuentes declaradas por empresa, NO mediciones.
const DIAS = new Set(['lunes','martes','miercoles','jueves','viernes','sabado','domingo']);
const TIPOS = new Set([
  ...TIPOS_OFICIALES,
  'Neveras','Televisores','Hornos','Climatización','Vitrinas','Refrigeración',
  'Secadoras','Iluminación','Lavadoras','Lava vajillas','Sanitarios','Grifos',
  'Reductores de caudal','Otro',
  'Aires acondicionados','Hornos eléctricos','Microondas','Vitrinas calientes','Calentadores de agua','Extractores','Ventiladores','Batidoras y molinos','Lavavajillas industrial','Lavavajillas',
]);
const MODOS = new Set([
  'apagado','continuo','espera','parcial','sin_uso','uso_fuera','desconocido',
  'jornada','horas','ciclos',
]);
const LIMITES = {
  horas_uso_dia: 24,
  horas_fuera_horario_dia: 24,
  porcentaje_encendido_fuera: 100,
  ciclos_semana: 10000,
  ciclos_dia: 10000,
  horas_uso_semana: 168,
  dias_uso_semana: 7,
  minutos_ciclo: 1440,
  minutos_uso_dia: 1440,
  descargas_dia: 10000,
  usos_dia: 10000,
};

function validarHora(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

function validarHorarioOperacion(entrada) {
  if (entrada === null) return null;
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada) || entrada.version !== 1 ||
      !entrada.dias || typeof entrada.dias !== 'object' || Array.isArray(entrada.dias)) {
    throw new Error('Formato de horario de empresa invalido');
  }
  const salida = {};
  for (const [dia, turno] of Object.entries(entrada.dias)) {
    if (!DIAS.has(dia) || !turno || typeof turno !== 'object' || Array.isArray(turno) ||
        !validarHora(turno.inicio) || !validarHora(turno.fin)) {
      throw new Error(`Horario invalido para ${dia}`);
    }
    salida[dia] = {inicio: turno.inicio, fin: turno.fin};
  }
  if (entrada.confirmado !== undefined && typeof entrada.confirmado !== 'boolean') throw new Error('Confirmacion de horario invalida');
  return Object.keys(salida).length ? {version: 1, dias: salida, ...(entrada.confirmado === undefined ? {} : {confirmado: entrada.confirmado})} : null;
}

function validarPerfilUso(entrada, tipoActual = null) {
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada) || entrada.version !== 1 ||
      !TIPOS.has(entrada.tipo_activo) || !MODOS.has(entrada.modo) ||
      entrada.fuente !== 'declarado_empresa') {
    throw new Error('Perfil de uso invalido');
  }
  if (tipoActual && tipoActual !== entrada.tipo_activo) {
    throw new Error('El perfil de uso no corresponde al tipo de activo');
  }
  const raw = entrada.mediciones ?? {};
  if (typeof raw !== 'object' || !raw || Array.isArray(raw)) {
    throw new Error('Mediciones de uso invalidas');
  }
  const mediciones = {};
  for (const [codigo, valor] of Object.entries(raw)) {
    if (!Object.prototype.hasOwnProperty.call(LIMITES, codigo) ||
        typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0 || valor > LIMITES[codigo]) {
      throw new Error(`Valor de uso invalido: ${codigo}`);
    }
    mediciones[codigo] = valor;
  }
  const nuevo = entrada.metodologia === 'SV_V3';
  if (entrada.metodologia !== undefined && !nuevo) throw new Error('Metodologia de uso invalida');
  if (nuevo) {
    const {modo, tipo_activo: tipo} = entrada;
    const ciclos = ['Lavadoras','Secadoras'].includes(tipo) ? 'ciclos_semana' :
      ['Lava vajillas','Lavavajillas industrial','Lavavajillas'].includes(tipo) ? 'ciclos_dia' : null;
    const claves = Object.keys(mediciones);
    const exacto = esperadas => claves.length === esperadas.length && esperadas.every(k => Object.hasOwn(mediciones,k));
    if (modo === 'desconocido' && !exacto([])) throw new Error('Uso desconocido no admite mediciones');
    if (modo === 'ciclos' && (!ciclos || !exacto([ciclos]) || !Number.isInteger(mediciones[ciclos]))) throw new Error('Ciclos invalidos');
    if (modo === 'horas' && (ciclos || !exacto(['horas_uso_dia']))) throw new Error('Horas invalidas');
    if (modo === 'jornada' && (ciclos || !exacto(['horas_uso_dia','horas_uso_semana','dias_uso_semana']) ||
        !Number.isInteger(mediciones.dias_uso_semana) || mediciones.dias_uso_semana < 1 ||
        Math.abs(mediciones.horas_uso_dia * mediciones.dias_uso_semana - mediciones.horas_uso_semana) > 0.001)) throw new Error('Jornada invalida');
    if (!['desconocido','ciclos','horas','jornada'].includes(modo)) throw new Error('Modo V3 invalido');
  } else if (['jornada','horas','ciclos'].includes(entrada.modo)) throw new Error('Modo requiere metodologia V3');
  // El perfil V3 conserva sus campos y reglas; la declaración histórica se adjunta
  // sin sustituir sus mediciones ni intervenir en el motor oficial.
  let usoReal;
  if (Object.prototype.hasOwnProperty.call(entrada, 'uso_real')) {
    const real = entrada.uso_real;
    if (!nuevo || !real || typeof real !== 'object' || Array.isArray(real) ||
        Object.prototype.hasOwnProperty.call(real, 'uso_real') || real.metodologia !== undefined) {
      throw new Error('Declaracion de uso real invalida');
    }
    usoReal = validarPerfilUso(real, entrada.tipo_activo);
  }
  return {version: 1, tipo_activo: entrada.tipo_activo, modo: entrada.modo,
    mediciones, fuente: 'declarado_empresa', ...(nuevo ? {metodologia:'SV_V3'} : {}),
    ...(usoReal ? {uso_real: usoReal} : {})};
}

// Los campos antiguos permanecen disponibles para el motor anterior y para el historial.
// No se vuelven a pedir en la ficha: el perfil V3 centraliza el uso.
const CAMPOS_USO = new Set(['horas_dia','dias_anio','ciclos_semana','ciclos_dia','minutos_dia','descargas_dia']);
function camposCapturaActivo(campos, categoria) {
  const salida = campos.filter(c => !CAMPOS_USO.has(c.codigo)).map(c => ({...c}));
  if (salida.length && !salida.some(c => c.codigo === 'anio_equipo_anterior')) {
    salida.push({codigo:'anio_equipo_anterior', etiqueta:'Año aproximado de fabricación o compra', tipo:'entero', requerido:false});
  }
  if (salida.length && !salida.some(c => c.codigo === 'fuente_ficha_tecnica')) {
    salida.push({codigo:'fuente_ficha_tecnica', etiqueta:'Fuente de la ficha técnica (si está disponible)', tipo:'texto', requerido:false});
  }
  if (categoria === 'AIRES_ACONDICIONADOS') salida.push({codigo:'consumo_actual_kwh_mes',etiqueta:'Consumo actual (kWh/mes), si está disponible',tipo:'numero',requerido:false});
  if (categoria === 'SANITARIOS') salida.push({codigo:'sanitario_antiguo',etiqueta:'¿Es un sanitario antiguo?',tipo:'texto',requerido:false,opciones:['Sí','No','No se conoce']});
  if (['GRIFERIA','REDUCTORES_CAUDAL'].includes(categoria)) salida.push({codigo:'grifo_sin_aireador',etiqueta:'¿El grifo actual no tiene aireador?',tipo:'texto',requerido:false,opciones:['Sí','No','No se conoce']});
  for (const c of salida) {
    if (c.codigo === 'anio_equipo_anterior') c.etiqueta = 'Año aproximado de fabricación o compra';
    if (categoria === 'CALENTADORES_AGUA' && c.codigo === 'tecnologia_anterior') {
      c.opciones = ['Resistencia eléctrica de acumulación','Eléctrico de paso','Bomba de calor','Solar térmico','Gas de paso','Gas con acumulación','Otra'];
    }
    if (categoria === 'CALENTADORES_AGUA' && c.codigo === 'energia_anterior') {
      c.opciones = ['Electricidad','Gas natural','GLP','Solar con respaldo eléctrico','Solar sin respaldo','Otra'];
    }
    if (c.codigo === 'tipo_punto_agua') {
      c.etiqueta = 'Punto de agua'; c.opciones = ['Cocina','Lavamanos','Ducha','Otro'];
    }
  }
  return salida;
}
module.exports = {validarHorarioOperacion, validarPerfilUso, camposCapturaActivo};
