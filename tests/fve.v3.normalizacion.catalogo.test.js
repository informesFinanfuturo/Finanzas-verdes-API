'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {CAMPOS,VERSION_NORMALIZACION,normalizarCatalogoV3:normalizar,aplicarControlDatos}=require('../services/fveNormalizacionCatalogoV3');
const p=(especificaciones,descripcion='',tipo_item='Ventiladores')=>({especificaciones,descripcion,tipo_item,url_origen:'https://example.invalid/prueba'});
const casos=[
 ['NEVERAS_REFRIGERACION',{'Almacenamiento':'229 Litros','Consumo energético':'30.3 kWh/mes'},'capacidad_l',229],
 ['AIRES_ACONDICIONADOS',{'Capacidad (BTU/h)':'12000'},'capacidad_btu_h',12000],
 ['LUMINARIAS',{'Potencia':'10 W'},'potencia_w',10],
 ['HORNOS',{'Capacidad (L)':'120'},'capacidad_litros',120],
 ['LAVADORAS',{'Capacidad de carga':'10 kg'},'capacidad_kg',10],
 ['SECADORAS',{'Consumo de energía por ciclo':'2,4 kWh/ciclo'},'consumo_kwh_ciclo',2.4],
 ['CALENTADORES_AGUA',{'Capacidad':'80 litros','Consumo diario':'2 kWh/día'},'capacidad_l',80],
 ['TELEVISORES',{'Tamaño de pantalla':'32 pulgadas'},'tamano_pulgadas',32],
 ['MICROONDAS_VITRINAS',{'Potencia de entrada':'0,9 kW'},'potencia_w',900],
 ['EXTRACTORES',{'Caudal de aire':'500 m³/h'},'caudal_aire_m3_h',500],
 ['VENTILADORES',{'Potencia':'45W'},'potencia_w',45],
 ['BATIDORAS_MOLINOS',{'Capacidad':'5 litros'},'capacidad_l',5],
 ['SANITARIOS',{'Consumo por descarga':'4,8 L/descarga'},'descarga_l',4.8],
 ['GRIFERIA',{'Caudal nominal':'6 L/min'},'caudal_l_min',6],
 ['REDUCTORES_CAUDAL',{'Caudal':'0,1 L/s'},'caudal_l_min',6],
 ['LAVAVAJILLAS_INDUSTRIAL',{'Consumo de agua por ciclo':'5 L/ciclo'},'consumo_l_ciclo',5],
];
for(const [categoria,original,campo,valor] of casos)test('Normaliza '+categoria,()=>{
 const producto=p(original);const antes=structuredClone(producto);const r=normalizar(categoria,producto);
 assert.equal(r.nuevo[campo],valor);assert.equal(r.traza.campos[campo].valor,valor);assert.equal(r.traza.version,VERSION_NORMALIZACION);assert.deepEqual(producto,antes);assert.deepEqual(r.traza.conflictos,[]);
});
test('cobertura del normalizador para las 16 categorías',()=>assert.deepEqual(Object.keys(CAMPOS).sort(),casos.map(x=>x[0]).sort()));
test('Kalley 230 Watts recuperado de descripción etiquetada',()=>{
 const r=normalizar('VENTILADORES',p({},'Características:\n\nPotencia: 230 Watts\nVoltaje: 110 V'));assert.equal(r.nuevo.potencia_w,230);assert.equal(r.traza.campos.potencia_w.evidencia[0].origen,'descripcion');
 assert.equal(r.nuevo.fuente_ficha_tecnica,undefined);
});
test('No usa potencia equivalente, ni publicidad, ni velocidad de aire como caudal',()=>{
 const r=normalizar('VENTILADORES',p({'Flujo de Aire':'1.7 Mts X Seg','Tamaño Aspas':'16 Pulgadas'},'Ahorra hasta 67% con motor eficiente. Potencia equivalente: 60 W'));
 assert.equal(r.nuevo.caudal_aire_m3_h,undefined);assert.equal(r.nuevo.potencia_w,undefined);assert.equal(r.nuevo.tecnologia_motor,undefined);
});
test('No infiere una magnitud sin unidades en una etiqueta genérica',()=>{
 assert.equal(normalizar('VENTILADORES',p({'Potencia':'45'})).nuevo.potencia_w,undefined);
 assert.equal(normalizar('NEVERAS_REFRIGERACION',p({'Almacenamiento':'229'})).nuevo.capacidad_l,undefined);
});
test('No confunde números de otras magnitudes ni acepta miles ambiguos',()=>{
 for(const valor of ['45 V','45 W / 60 Hz','45-60 W','1,000 W','-45 W','45 W máximos','45 W equivalentes'])assert.equal(normalizar('VENTILADORES',p({'Potencia':valor})).nuevo.potencia_w,undefined);
});
test('Mabe: consumo mínimo declarado no se usa como consumo comparable ni clase A como RETIQ',()=>{
 const r=normalizar('NEVERAS_REFRIGERACION',p({'Almacenamiento':'229 Litros','Consumo Mínimo Energético':'17.4 kWh/Mes','Eficiencia Energética':'A'}));
 assert.equal(r.nuevo.capacidad_l,229);assert.equal(r.nuevo.consumo_kwh_mes,undefined);assert.equal(r.traza.campos.consumo_kwh_mes.evidencia[0].valor,17.4);assert.deepEqual(r.traza.calificadores,['consumo_kwh_mes']);assert.equal(r.nuevo.clase_retiq,undefined);assert.equal(r.nuevo.reglamento_retiq,undefined);
});
test('Kilovatio-hora/Mes con espacio no separable conserva mínimo',()=>{
 const r=normalizar('NEVERAS_REFRIGERACION',p({'Consumo Mínimo Energético':'17.4\u00a0Kilovatio-hora/Mes'}));assert.equal(r.traza.campos.consumo_kwh_mes.evidencia[0].valor,17.4);
});
test('Capacidad bruta/neta y del dispensador no se confunden con volumen comparable',()=>{
 const r=normalizar('NEVERAS_REFRIGERACION',p({'Capacidad':'Capacidad de 211 Litros Brutos y 205 Litros Netos','Capacidad (L) despachador de agua':'2'}));assert.equal(r.nuevo.capacidad_l,undefined);assert.deepEqual(r.traza.calificadores,['capacidad_l']);
 const s=normalizar('NEVERAS_REFRIGERACION',p({'Capacidad':'394 litros','Capacidad de refrigeración':'294 litros','Capacidad del congelador':'100 litros'}));assert.deepEqual(s.traza.conflictos,['capacidad_l']);assert.equal(s.nuevo.capacidad_l,undefined);
});
test('Consumo anual explícito a mensual; nunca potencia a consumo',()=>{
 const r=normalizar('NEVERAS_REFRIGERACION',p({'Consumo energético':'360 kWh/año','Potencia':'250 W'}));assert.equal(r.nuevo.consumo_kwh_mes,30);
 assert.equal(normalizar('NEVERAS_REFRIGERACION',p({'Consumo energético':'250 W'})).nuevo.consumo_kwh_mes,undefined);
});
test('Conflicto de potencia entre descripción y ficha elimina valor canónico y legado',()=>{
 const r=normalizar('VENTILADORES',p({potencia_w:60,potencia:60},'Potencia: 45 W'));assert.equal(r.nuevo.potencia_w,undefined);assert.equal(r.nuevo.potencia,undefined);assert.deepEqual(r.traza.conflictos,['potencia_w']);
 const m=aplicarControlDatos({estado:'elegible',cumple_criterio_producto:true,cumple_umbral_ahorro:true,ahorro_anual_estimado:100,energia_adicional:{}},r.traza);assert.equal(m.estado,'pendiente_dato');assert.equal(m.ahorro_anual_estimado,null);assert.equal(m.energia_adicional,undefined);
});
test('Fuentes y RETIQ no se fabrican desde URL o texto promocional',()=>{
 const r=normalizar('NEVERAS_REFRIGERACION',p({'Eficiencia Energética':'A'},'Fuente de la ficha técnica: ficha supuesta\nReglamento RETIQ: 2026\nAhorra hasta 67% de energía.'));assert.equal(r.nuevo.fuente_ficha_tecnica,undefined);assert.equal(r.nuevo.reglamento_retiq,undefined);assert.equal(r.nuevo.ahorro_relativo_pct,undefined);
});
test('No confunde un campo de respaldo inválido con otro valor válido',()=>{
 const r=normalizar('VENTILADORES',p({potencia_w:'sin dato','Potencia':'45W'}));assert.deepEqual(r.traza.conflictos,['potencia_w']);assert.equal(r.nuevo.potencia_w,undefined);
});
test('Datos DEMO ya canónicos conservados exactamente; repetición idéntica no es conflicto',()=>{
 const original={marca:'FVE DEMO',modelo:'VENTILADORES-N',potencia_w:60,tipo_motor:'Monofásico',caudal_aire_m3_h:500,tecnologia_motor:'EC',fuente_ficha_tecnica:'Ficha ficticia DEMO'};
 const r=normalizar('VENTILADORES',p(original,'Potencia: 60 W'));assert.deepEqual(r.nuevo,{...original,tipo_item:'Ventiladores'});assert.deepEqual(r.traza.conflictos,[]);
 const nevera={capacidad:300,consumo_kwh_mes:60,tipo_refrigeracion:'Doméstica',clase_retiq:'A',reglamento_retiq:'2026',ahorro_relativo_pct:67,fuente_ficha_tecnica:'Ficha ficticia DEMO'};assert.deepEqual(normalizar('NEVERAS_REFRIGERACION',p(nevera,'','Nevera')).nuevo,{...nevera,tipo_item:'Nevera'});
});
test('Trazabilidad estable tras serializar JSON y reordenar claves',()=>{
 const a=p({'Potencia':'45 W','Caudal de aire':'500 m³/h'}),b=p({'Caudal de aire':'500 m³/h','Potencia':'45 W'});assert.deepEqual(normalizar('VENTILADORES',a),normalizar('VENTILADORES',b));
});
