'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {politica}=require('../services/fveCapturaAsesorSV3');
const {validarDatosExistentes}=require('../services/fveClasificacionActivo');
const {evaluarActivoV3}=require('../services/fveMotorElegibilidadV3');
const opciones=["Incandescente", "Halógena", "Fluorescente compacta", "Tubo fluorescente T8", "Fluorescente (tipo no identificado)", "LED"];
const campos=()=>politica('LUMINARIAS').visibles;
const campo=()=>campos().find(c=>c.codigo==='tecnologia_anterior');
const evaluar=(tecnologia,watts)=>evaluarActivoV3({categoria:'LUMINARIAS',anterior:{tecnologia_anterior:tecnologia,...(watts==null?{}:{potencia_anterior_w:watts}),dias_anio:300},nuevo:{tecnologia:'LED',potencia_w:10,fuente_ficha_tecnica:'Ficha DEMO de prueba'},empresa:{codigo_ciiu:'5611',horario_operacion:{confirmado:true,dias:{lunes:{inicio:'08:00',fin:'18:00'}}}},cantidad:1});
test('la ficha devuelve el selector sin agregar campos ni solicitar informacion tecnica interna',()=>{
 assert.deepEqual(campo().opciones,opciones);
 assert.deepEqual(campos().map(c=>c.codigo),['tecnologia_anterior','potencia_anterior_w','anio_equipo_anterior']);
 assert.equal(politica('NEVERAS_REFRIGERACION').visibles.some(c=>c.codigo==='tecnologia_anterior'),false);
 assert.ok(politica('CALENTADORES_AGUA').visibles.find(c=>c.codigo==='tecnologia_anterior').opciones.includes('Bomba de calor'));
});
test('opciones validas conservan la potencia declarada y el texto historico',()=>{
 for(const tecnologia of [...opciones,'Tubo fluorescente T12 anterior']){
  const v=validarDatosExistentes({tecnologia_anterior:tecnologia,potencia_anterior_w:30},campos());
  assert.deepEqual(v.normalizados,{tecnologia_anterior:tecnologia,potencia_anterior_w:30});
 }
 assert.deepEqual(validarDatosExistentes({tecnologia_anterior:''},campos()).normalizados,{});
});
test('las referencias de potencia vigentes siguen aplicandose sin modificar el motor',()=>{
 for(const [tecnologia,potencia] of [['Incandescente',60],['Halógena',50],['Fluorescente compacta',20],['Tubo fluorescente T8',40]]){
  const r=evaluar(tecnologia);assert.equal(r.estado,'elegible');
  assert.equal(r.consumo_anterior_anual,potencia*10*300/1000);
  assert.ok(r.supuestos.some(s=>s.campo==='potencia_anterior_w'&&s.origen==='referencia_V3'&&s.valor===potencia));
 }
});
test('tipo fluorescente no identificado no inventa potencia y LED a LED no cumple',()=>{
 assert.equal(evaluar('Fluorescente (tipo no identificado)').estado,'pendiente_dato');
 assert.equal(evaluar('Fluorescente (tipo no identificado)',40).estado,'elegible');
 assert.equal(evaluar('LED',20).estado,'no_elegible');
 assert.equal(evaluar('',40).estado,'pendiente_dato');
});
