'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {evaluarActivoV3,CATEGORIAS,horario}=require('../services/fveMotorElegibilidadV3');
const {preseleccionar}=require('../services/diagnosticoPreseleccionV3');
const {evaluarProducto,metricasSeleccion,resumenV3}=require('../services/diagnosticoEvaluacionV3');
const restaurante={codigo_ciiu:'5611',municipio:'Manizales',horario_operacion:{confirmado:true,dias:{lunes:{inicio:'08:00',fin:'18:00'},martes:{inicio:'08:00',fin:'16:00'}}}};
const alojamiento={...restaurante,codigo_ciiu:'5511'};
const fuente={fuente_ficha_tecnica:'Ficha de prueba'};
const perfil={metodologia:'SV_V3',modo:'horas',mediciones:{horas_uso_dia:8}};
const ciclos={metodologia:'SV_V3',modo:'ciclos',mediciones:{ciclos_semana:14,ciclos_dia:10}};
const fecha=new Date('2026-11-27T12:00:00Z');
const evaluar=(categoria,anterior,nuevo,opts={})=>evaluarActivoV3({categoria,anterior:{...fuente,...anterior},nuevo:{...fuente,...nuevo},perfil,empresa:restaurante,fecha,...opts});
const casos=[
 ['NEVERAS_REFRIGERACION',{capacidad_actual_l:300,tipo_refrigeracion:'Doméstica',consumo_actual_kwh_mes:100},{capacidad:300,tipo_refrigeracion:'Doméstica',clase_retiq:'A',reglamento_retiq:'2026',ahorro_relativo_pct:67,consumo_kwh_mes:60}],
 ['AIRES_ACONDICIONADOS',{capacidad_actual_btu_h:12000,potencia_anterior_w:1000,dias_anio:300},{capacidad_btu_h:12000,tecnologia:'Inverter',potencia_w:600}],
 ['LUMINARIAS',{tecnologia_anterior:'Incandescente',potencia_anterior_w:60,dias_anio:300},{tecnologia:'LED',potencia_w:10}],
 ['HORNOS',{capacidad_actual_l:100,energia_anterior:'Electricidad',consumo_actual_kwh_mes:100},{tipo_horno:'Eléctrico',capacidad_litros:100,clase_retiq:'A',reglamento_retiq:'2026',indice_eficiencia_cavidad:70,consumo_kwh_mes:60}],
 ['LAVADORAS',{capacidad_actual_kg:10,consumo_actual_kwh_ciclo:2},{capacidad_kg:10,tecnologia:'Automática',clase_retiq:'A',reglamento_retiq:'2026',factor_energia:150,consumo_kwh_ciclo:1},{empresa:alojamiento,perfil:ciclos}],
 ['SECADORAS',{capacidad_actual_kg:10,consumo_actual_kwh_ciclo:3},{capacidad_kg:10,consumo_kwh_ciclo:1},{empresa:alojamiento,perfil:ciclos}],
 ['CALENTADORES_AGUA',{tecnologia_anterior:'Resistencia eléctrica de acumulación',energia_anterior:'Electricidad',capacidad_actual_l:80,potencia_anterior_w:1500},{tecnologia:'Bomba de calor',capacidad_l:80,consumo_kwh_dia:2},{empresa:alojamiento}],
 ['TELEVISORES',{tamano_actual_pulgadas:32,potencia_anterior_w:100},{tamano_pulgadas:32,potencia_w:60}],
 ['MICROONDAS_VITRINAS',{potencia_anterior_w:1500},{tipo_item:'Microondas',potencia_w:900}],
 ['EXTRACTORES',{caudal_aire_actual_m3_h:500,potencia_anterior_w:100},{caudal_aire_m3_h:500,potencia_w:60,tecnologia_motor:'EC'}],
 ['VENTILADORES',{caudal_aire_actual_m3_h:500,potencia_anterior_w:100},{caudal_aire_m3_h:500,potencia_w:60,tecnologia_motor:'DC sin escobillas'}],
 ['BATIDORAS_MOLINOS',{capacidad_actual_l:10,potencia_anterior_w:1000},{capacidad_l:10,potencia_w:600,tecnologia_motor:'Inverter'}],
 ['SANITARIOS',{descarga_anterior_l:12},{descarga_solidos_l:6,descarga_liquidos_l:3}],
 ['GRIFERIA',{caudal_anterior_l_min:12,tipo_punto_agua:'Cocina'},{caudal_l_min:6}],
 ['REDUCTORES_CAUDAL',{caudal_anterior_l_min:12,tipo_punto_agua:'Lavamanos'},{caudal_l_min:6}],
 ['LAVAVAJILLAS_INDUSTRIAL',{consumo_actual_l_ciclo:10,consumo_actual_kwh_ciclo:2},{consumo_l_ciclo:5,consumo_kwh_ciclo:1},{perfil:ciclos}],
];
for(const [categoria,anterior,nuevo,opts] of casos)test('V3 evalúa '+categoria,()=>{
 const r=evaluar(categoria,anterior,nuevo,opts);assert.equal(r.estado,'elegible',JSON.stringify(r));assert.ok(r.ahorro_anual_estimado>0);assert.ok(r.ahorro_porcentual_minimo>=15);assert.equal(r.es_ahorro_verificado,false);
});
test('las 16 categorías tienen un caso ejecutado',()=>assert.equal(new Set(casos.map(x=>x[0])).size,CATEGORIAS.size));
test('20% central con ±30% da 14%, no alcanza',()=>{
 const r=evaluar('GRIFERIA',{caudal_anterior_l_min:7.5,tipo_punto_agua:'Cocina'},{caudal_l_min:6});
 assert.equal(r.ahorro_porcentual_central,20);assert.equal(r.ahorro_porcentual_minimo,14);assert.equal(r.estado,'no_alcanza_umbral');
});
test('límite exacto 15% con confianza alta es suficiente',()=>{
 const r=evaluar('NEVERAS_REFRIGERACION',{capacidad_actual_l:300,tipo_refrigeracion:'Doméstica',consumo_actual_kwh_mes:100},{capacidad:300,tipo_refrigeracion:'Doméstica',clase_retiq:'A',reglamento_retiq:'2026',ahorro_relativo_pct:67,consumo_kwh_mes:85});assert.equal(r.ahorro_porcentual_minimo,15);assert.equal(r.estado,'elegible');
});
test('expansión con criterio de producto claro no atribuye ahorro',()=>{
 const r=evaluar('VENTILADORES',{},{tecnologia_motor:'EC',potencia_w:60},{intervencion:'adquisicion_nueva'});assert.equal(r.estado,'elegible');assert.equal(r.ahorro_anual_estimado,null);assert.equal(r.umbral_exigido,null);
});
test('ampliación por Regla B queda pendiente sin equipo retirado',()=>assert.equal(evaluar('SECADORAS',{},{capacidad_kg:10,consumo_kwh_ciclo:1},{empresa:alojamiento,intervencion:'adquisicion_nueva'}).estado,'pendiente_dato'));
test('fuente ausente no permite aprobar',()=>assert.equal(evaluar('GRIFERIA',{caudal_anterior_l_min:12,tipo_punto_agua:'Cocina'},{caudal_l_min:6,fuente_ficha_tecnica:''}).estado,'pendiente_dato'));
test('motor convencional no cumple Regla A',()=>assert.equal(evaluar('VENTILADORES',{caudal_aire_actual_m3_h:500,potencia_anterior_w:100},{caudal_aire_m3_h:500,potencia_w:50,tecnologia_motor:'Motor convencional'}).estado,'no_elegible'));
test('caudal no comparable queda pendiente',()=>assert.equal(evaluar('VENTILADORES',{caudal_aire_actual_m3_h:500,potencia_anterior_w:100},{caudal_aire_m3_h:400,potencia_w:50,tecnologia_motor:'EC'}).estado,'pendiente_dato'));
test('horario empresarial confirmado y nocturno, no confía en horario sin confirmar',()=>{
 assert.equal(horario(restaurante.horario_operacion),9);assert.equal(horario({...restaurante.horario_operacion,confirmado:false}),null);
 assert.equal(horario({confirmado:true,dias:{lunes:{inicio:'18:00',fin:'02:00'}}}),8);
 const r=evaluar('LUMINARIAS',{tecnologia_anterior:'Incandescente',potencia_anterior_w:60,dias_anio:300},{tecnologia:'LED',potencia_w:10});assert.equal(r.ahorro_anual_estimado,135);
});
test('cero declarado no se sustituye por defecto',()=>assert.equal(evaluar('VENTILADORES',{caudal_aire_actual_m3_h:500,potencia_anterior_w:100},{caudal_aire_m3_h:500,potencia_w:50,tecnologia_motor:'EC'},{perfil:{metodologia:'SV_V3',modo:'horas',mediciones:{horas_uso_dia:0}}}).estado,'pendiente_dato'));
test('TV a partir de 26-06-2027 requiere RETIQ',()=>assert.equal(evaluar('TELEVISORES',{tamano_actual_pulgadas:32,potencia_anterior_w:100},{tamano_pulgadas:32,potencia_w:50},{fecha:new Date('2027-06-26T12:00:00Z')}).estado,'pendiente_dato'));
test('subsector fuera del alcance no puede aprobarse',()=>assert.equal(evaluar('SECADORAS',{capacidad_actual_kg:10,consumo_actual_kwh_ciclo:3},{capacidad_kg:10,consumo_kwh_ciclo:1}).estado,'fuera_alcance'));
const activo={id_activo:4,tipo:'Neveras',nombre:'Nevera negocio',cantidad:2,datos_tecnicos:{tipo_refrigeracion:'domestica'}};
const prod={id_item:9,tipo_item:'Nevera',nombre:'Nevera eficiente',especificaciones:{tipo_refrigeracion:'domestica'},precio_base:1500000,id_proveedor:8,nombre_proveedor:'Proveedor',disponible:true,estado:'activo',estado_proveedor:'activo',url_origen:'https://example.com/a'};
const diag={metricas:{activos:[{id_activo:4,nombre_activo:'Nevera negocio',metricas:{}}],evidencia_catalogo:[{activo_relacionado:'Nevera negocio',producto:'Nevera eficiente',url:'https://example.com/a',proveedor:'8'}]}};
test('preselección única se guarda como borrador IA, no como confirmación',()=>{
 const r=preseleccionar(diag,[activo],[prod]);assert.equal(r.length,1);assert.equal(r[0].id_item,9);assert.equal(r[0].fuente,'ia');assert.equal(r[0].cantidad_activo,2);assert.equal(diag.metricas.alternativas_seleccionadas,undefined);
});
test('producto inactivo o no compatible no queda preseleccionado',()=>{
 assert.deepEqual(preseleccionar(diag,[activo],[{...prod,estado_proveedor:'inactivo'}]),[]);
 assert.deepEqual(preseleccionar(diag,[activo],[{...prod,tipo_item:'Servicio'}]),[]);
});
test('recomendación ambigua no se preselecciona',()=>assert.deepEqual(preseleccionar(diag,[activo],[prod,{...prod,id_item:10}]),[]));
test('adapter no usa datos de IA para aprobar',()=>{
 const a={...activo,codigo_taxonomia:'NEVERAS_REFRIGERACION',version_regla:'HORECA-V3-2026-11-19',habilitada:true,datos_tecnicos:{},datos:{fve_estimaciones_ia:{campos:{consumo_actual_kwh_mes:100}}},...restaurante};
 const r=evaluarProducto({activos:new Map([[4,a]]),tarifas:{}},4,prod);assert.equal(r.evaluacion_v3.estado,'pendiente_dato');assert.equal(r.metricas.ahorro_economico_mensual,null);assert.equal(r.metricas.inversion_total_requerida,3000000);
});
test('sin elegibilidad o sin consumo no se suma ahorro verde',()=>{
 const m=metricasSeleccion({estado:'no_alcanza_umbral',ahorro_anual_estimado:100},prod,2,{});assert.equal(m.reduccion_energia,null);assert.equal(resumenV3([{metricas:m}]).reduccion_energia,null);
});
test('clases comerciales singulares compatibles',()=>{
 const {claseActivo}=require('../services/diagnosticoAlternativas');
 for(const [nombre,clase] of [['Calentador de agua','calentador'],['Extractor','extractor'],['Ventilador','ventilador'],['Televisor','televisor'],['Refrigerador','nevera'],['Congelador','congelador']])assert.equal(claseActivo({nombre}),clase);
});
test('la IA no conserva valores oficiales sin alternativa verificada',()=>{
 const {aplicarMetricasV3}=require('../services/diagnosticoEvaluacionV3');
 const m={reduccion_energia:50,activos:[{id_activo:4,metricas:{reduccion_energia:50}}]};
 aplicarMetricasV3(m,[]);assert.equal(m.reduccion_energia,null);assert.equal(m.activos[0].metricas.reduccion_energia,null);assert.equal(m.activos[0].metricas_ia_original.reduccion_energia,50);
});
