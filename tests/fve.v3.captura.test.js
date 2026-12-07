'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {FICHAS, camposExistentes} = require('../services/fveClasificacionActivo');
const {validarHorarioOperacion, validarPerfilUso, camposCapturaActivo} = require('../services/fveHorariosUso');
const {createInventarioHandlers} = require('../controllers/fve.inventario.controller');
const base = (tipo, modo, mediciones) => ({version:1, metodologia:'SV_V3', tipo_activo:tipo, modo, mediciones, fuente:'declarado_empresa'});
test('las 16 fichas eliminan preguntas de uso duplicadas y conservan el anio', () => {
  assert.equal(Object.keys(FICHAS).length, 16);
  for (const codigo of Object.keys(FICHAS)) {
    const antes = camposExistentes(codigo);
    const despues = camposCapturaActivo(antes,codigo);
    assert.ok(despues.some(c => c.codigo === 'anio_equipo_anterior'));
    for (const c of despues) assert.ok(!['horas_dia','dias_anio','ciclos_semana','ciclos_dia','minutos_dia','descargas_dia'].includes(c.codigo));
    assert.deepEqual(antes,camposExistentes(codigo));
  }
  assert.ok(camposCapturaActivo(camposExistentes('CALENTADORES_AGUA'),'CALENTADORES_AGUA').find(c=>c.codigo==='tecnologia_anterior').opciones.includes('Resistencia eléctrica de acumulación'));
});
test('el horario conserva la confirmacion explicita y no da por confirmado el historico', () => {
  const h={version:1,dias:{lunes:{inicio:'18:00',fin:'02:00'}}};
  assert.deepEqual(validarHorarioOperacion(h),h);
  assert.deepEqual(validarHorarioOperacion({...h,confirmado:true}),{...h,confirmado:true});
  assert.deepEqual(validarHorarioOperacion({...h,confirmado:false}),{...h,confirmado:false});
  assert.throws(()=>validarHorarioOperacion({...h,confirmado:'true'}));
  assert.throws(()=>validarHorarioOperacion({...h,dias:{lunes:{inicio:'25:00',fin:'02:00'}}}));
});
test('jornada confirmada admite horarios variables sin perder total semanal', () => {
  const p=base('Ventiladores','jornada',{horas_uso_dia:9,horas_uso_semana:45,dias_uso_semana:5});
  assert.deepEqual(validarPerfilUso(p,'Ventiladores'),p);
  assert.throws(()=>validarPerfilUso({...p,mediciones:{...p.mediciones,horas_uso_semana:40}}));
  assert.throws(()=>validarPerfilUso({...p,mediciones:{...p.mediciones,dias_uso_semana:0}}));
});
test('ciclos semanales y diarios son distintos, y cero es un valor declarado', () => {
  for (const [tipo,mediciones] of [['Lavadoras',{ciclos_semana:14}],['Secadoras',{ciclos_semana:0}],['Lavavajillas industrial',{ciclos_dia:10}]]) {
    const p=base(tipo,'ciclos',mediciones);assert.deepEqual(validarPerfilUso(p,tipo),p);
  }
  assert.throws(()=>validarPerfilUso(base('Lavavajillas industrial','ciclos',{ciclos_semana:14})));
  assert.throws(()=>validarPerfilUso(base('Lavadoras','ciclos',{ciclos_semana:1.5})));
  assert.throws(()=>validarPerfilUso(base('Lavadoras','horas',{horas_uso_dia:4})));
});
test('no se guardan valores por defecto como datos declarados', () => {
  const p=base('Hornos','desconocido',{});assert.deepEqual(validarPerfilUso(p),p);
  assert.throws(()=>validarPerfilUso(base('Hornos','desconocido',{horas_uso_dia:4})));
  assert.throws(()=>validarPerfilUso(base('Hornos','horas',{horas_uso_dia:25})));
  const cero=base('Hornos','horas',{horas_uso_dia:0});assert.deepEqual(validarPerfilUso(cero),cero);
});
test('se acepta el perfil historico sin convertirlo a V3', () => {
  const p={version:1,tipo_activo:'Calentadores de agua',modo:'parcial',mediciones:{horas_uso_dia:5,horas_fuera_horario_dia:1},fuente:'declarado_empresa'};
  assert.deepEqual(validarPerfilUso(p),p);
});
test('editar ficha conserva valores de uso historicos y no los solicita como pendientes', async () => {
  const previa={codigo_taxonomia:'CALENTADORES_AGUA',datos_tecnicos:{horas_dia:5,capacidad_actual_l:50}};
  let guardado;
  const db={async query(sql,params=[]){
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/.test(sql)) return {rows:[]};
    if (sql.includes('FROM public.activo')&&sql.includes('FOR UPDATE')) return {rowCount:1,rows:[{id_activo:1,id_mipyme:2,tipo:'Calentadores de agua',nombre:'Calentador'}]};
    if (sql.includes('FROM public.fve_taxonomia_activo')) return {rowCount:1,rows:[{codigo:'CALENTADORES_AGUA',nombre:'Calentadores',subsector:'Alojamiento',version_regla:'HORECA-V3-2026-11-19'}]};
    if (sql.includes('FROM public.fve_activo_caracterizacion')) return {rowCount:1,rows:[previa]};
    if (sql.includes('INSERT INTO public.fve_activo_caracterizacion')) {guardado={datos_tecnicos:JSON.parse(params[3]),campos_pendientes:JSON.parse(params[6])};return {rows:[guardado]};}
    if (sql.includes('INSERT INTO public.audit_log')) return {rows:[]};
    throw Error(sql);
  },release(){}};
  const res={status(c){this.code=c;return this;},json(v){this.body=v;return this;}};
  await createInventarioHandlers({connect:async()=>db},async()=>true).guardar({params:{idActivo:'1'},user:{id_usuario:1},body:{datos_tecnicos:{capacidad_actual_l:80,potencia_anterior_w:1500}}},res);
  assert.equal(res.code??200,200);
  assert.equal(guardado.datos_tecnicos.horas_dia,5);
  assert.equal(guardado.datos_tecnicos.capacidad_actual_l,80);
  assert.ok(!guardado.campos_pendientes.includes('horas_dia'));
});
