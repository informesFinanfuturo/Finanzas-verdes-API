'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {FICHAS,clasificarActivo,camposExistentes,validarDatosExistentes}=require('../services/fveClasificacionActivo');
const {validarPerfilUso}=require('../services/fveHorariosUso');
const catalogo=require('../config/taxonomia_sentido_verde_v3.json');
const p=require('../config/parametros_sentido_verde_v3.json');
test('16 categorias y 16 fichas con codigos coherentes',()=>{
  assert.equal(catalogo.length,16);assert.equal(Object.keys(FICHAS).length,16);
  assert.deepEqual(catalogo.map(x=>x.codigo).sort(),Object.keys(FICHAS).sort());
  for(const c of catalogo){assert.ok(camposExistentes(c.codigo).length);assert.ok(p.uso[c.codigo]);}
});
test('nuevas categorias y compatibilidad de tipos anteriores',()=>{
  for(const [tipo,nombre,esperado] of [
    ['Neveras','Nevera','NEVERAS_REFRIGERACION'],['Climatización','Ventilador','VENTILADORES'],
    ['Hornos','Microondas','MICROONDAS_VITRINAS'],['Hornos','Horno a gas',null],
    ['Vitrinas','Vitrina',null],['Vitrinas','Vitrina refrigerada','NEVERAS_REFRIGERACION'],
    ['Secadoras','Secadora','SECADORAS'],['Calentadores de agua','Calentador','CALENTADORES_AGUA'],
    ['Extractores','Extractor','EXTRACTORES'],['Batidoras y molinos','Molino','BATIDORAS_MOLINOS'],
    ['Lava vajillas','Lavavajillas','LAVAVAJILLAS_INDUSTRIAL'],['Otro','Licuadora',null]]){
    assert.equal(clasificarActivo(tipo,nombre),esperado);
  }
});
test('valores por defecto no se guardan como medicion',()=>{
  assert.deepEqual(validarDatosExistentes({},camposExistentes('SECADORAS')).normalizados,{});
  assert.equal(p.uso.SECADORAS.ciclos_semana,14);assert.equal(p.umbral_ahorro,0.15);
  const perfil=validarPerfilUso({version:1,tipo_activo:'Ventiladores',modo:'desconocido',fuente:'declarado_empresa',mediciones:{}},'Ventiladores');
  assert.deepEqual(perfil.mediciones,{});
});
