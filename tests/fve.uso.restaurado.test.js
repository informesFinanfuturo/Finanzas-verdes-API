'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {validarPerfilUso} = require('../services/fveHorariosUso');
const {evaluarActivoV3} = require('../services/fveMotorElegibilidadV3');
const real = (tipo, modo, mediciones={}) => ({version:1,tipo_activo:tipo,modo,mediciones,fuente:'declarado_empresa'});
const v3 = (tipo, modo, mediciones) => ({...real(tipo,modo,mediciones),metodologia:'SV_V3'});
test('refrigeracion recupera los tres modos originales sin inventar horas', () => {
  for (const p of [real('Neveras','apagado'),real('Neveras','continuo'),real('Neveras','parcial',{horas_fuera_horario_dia:2.5}),real('Neveras','parcial'),real('Neveras','desconocido')]) {
    assert.deepEqual(validarPerfilUso(p,'Neveras'),p);
  }
});
test('mantiene los perfiles historicos de agua y calentadores', () => {
  for (const p of [real('Sanitarios','sin_uso',{descargas_dia:12}),real('Grifos','uso_fuera',{usos_dia:20,minutos_uso_dia:10}),real('Reductores de caudal','desconocido'),real('Calentadores de agua','parcial',{horas_fuera_horario_dia:3})]) assert.deepEqual(validarPerfilUso(p,p.tipo_activo),p);
});
test('mantiene el perfil metodologico V3 y adjunta declaracion original', () => {
  const p={...v3('Televisores','horas',{horas_uso_dia:8}),uso_real:real('Televisores','espera')};
  assert.deepEqual(validarPerfilUso(p,'Televisores'),p);
  const q={...v3('Lavadoras','ciclos',{ciclos_semana:14}),uso_real:real('Lavadoras','uso_fuera')};
  assert.deepEqual(validarPerfilUso(q),q);
});
test('rechaza declarar otro activo, valores invalidos o anidamiento', () => {
  const p=v3('Televisores','horas',{horas_uso_dia:8});
  assert.throws(()=>validarPerfilUso({...p,uso_real:real('Neveras','continuo')}));
  assert.throws(()=>validarPerfilUso({...p,uso_real:real('Televisores','parcial',{horas_fuera_horario_dia:25})}));
  assert.throws(()=>validarPerfilUso({...p,uso_real:{...real('Televisores','apagado'),uso_real:real('Televisores','apagado')}}));
  assert.throws(()=>validarPerfilUso({...p,uso_real:v3('Televisores','horas',{horas_uso_dia:1})}));
  assert.throws(()=>validarPerfilUso({...p,uso_real:null}));
  assert.throws(()=>validarPerfilUso({...real('Televisores','apagado'),uso_real:real('Televisores','apagado')}));
});
test('no altera resultado oficial para refrigeracion con uso declarado', () => {
  const entrada={categoria:'NEVERAS_REFRIGERACION',anterior:{capacidad_actual_l:220,tipo_refrigeracion:'comercial cerrada',consumo_actual_kwh_mes:72},nuevo:{capacidad_l:220,tipo_refrigeracion:'comercial cerrada',consumo_kwh_mes:40,clase_retiq:'A',reglamento_retiq:'2026',ier_pct:35,fuente_ficha_tecnica:'FICHA FICTICIA DEMO'},empresa:{codigo_ciiu:'5611',municipio:'Manizales'},fecha:new Date('2026-12-03T12:00:00Z')};
  const r=evaluarActivoV3(entrada);
  assert.equal(r.consumo_anterior_anual,864);
  for(const perfil of [real('Neveras','apagado'),real('Neveras','continuo'),real('Neveras','parcial',{horas_fuera_horario_dia:2})]) assert.deepEqual(evaluarActivoV3({...entrada,perfil}),r);
});
test('el uso declarado adicional no cambia los calculos V3 por horas', () => {
  const perfil=v3('Ventiladores','horas',{horas_uso_dia:8});
  const entrada={categoria:'VENTILADORES',anterior:{potencia_anterior_w:100,caudal_aire_actual_m3_h:500,dias_anio:300},nuevo:{potencia_w:50,caudal_aire_m3_h:500,tecnologia_motor:'EC',fuente_ficha_tecnica:'FICHA FICTICIA DEMO'},empresa:{codigo_ciiu:'5611',municipio:'Manizales'},fecha:new Date('2026-12-03T12:00:00Z'),perfil};
  const r=evaluarActivoV3(entrada);
  assert.equal(r.consumo_anterior_anual,240);
  assert.deepEqual(evaluarActivoV3({...entrada,perfil:validarPerfilUso({...perfil,uso_real:real('Ventiladores','parcial',{horas_fuera_horario_dia:3})})}),r);
});
