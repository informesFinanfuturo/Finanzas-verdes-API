'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {evaluarProducto,VERSION}=require('../services/diagnosticoEvaluacionV3');
const {evaluarActivoV3,CATEGORIAS}=require('../services/fveMotorElegibilidadV3');
const {CAMPOS}=require('../services/fveNormalizacionCatalogoV3');
const sv=require('../services/fveSeleccionV3');
const inv=require('../services/fveInversionV3');
const {verificarSeleccion}=require('../services/fveValidacionEmisionV3');
const empresa={codigo_ciiu:'5611',municipio:'Manizales'};
const fuente='Ficha ficticia de laboratorio, no certificación real';
const activo={id_activo:83,nombre:'Ventilador',tipo:'Ventiladores',cantidad:1,codigo_taxonomia:'VENTILADORES',version_regla:VERSION,habilitada:true,datos_tecnicos:{potencia_anterior_w:100,caudal_aire_actual_m3_h:500,fuente_ficha_tecnica:fuente,dias_anio:300},datos:{fve_perfil_uso:{metodologia:'SV_V3',modo:'horas',mediciones:{horas_uso_dia:8}}},...empresa};
const producto={id_item:9001,nombre:'Ventilador ficticio de prueba',tipo_item:'Ventiladores',precio_base:240000,disponible:true,estado:'activo',estado_proveedor:'activo',id_proveedor:7,nombre_proveedor:'DEMO',url_origen:'https://example.invalid/9001',especificaciones:{fuente_ficha_tecnica:fuente,'Caudal de aire':'500 m³/h','Tecnología del motor':'EC'},descripcion:'Potencia: 60 W'};
const evaluar=(p=producto,a=activo)=>evaluarProducto({activos:new Map([[a.id_activo,a]]),tarifas:{energia:{valor:1000}}},a.id_activo,p);
test('mapa coincide con categorías configuradas realmente',()=>assert.deepEqual(Object.keys(CAMPOS).sort(),[...CATEGORIAS].sort()));
test('adaptador normaliza, usa el motor real y conserva datos de catálogo',()=>{
 const original=structuredClone(producto),r=evaluar();assert.deepEqual(producto,original);assert.equal(r.snapshot_v3.entrada.nuevo.potencia_w,60);assert.equal(r.evaluacion_v3.estado,'elegible');assert.equal(r.evaluacion_v3.ahorro_anual_estimado,96);assert.equal(r.metricas.reduccion_energia,8);assert.equal(r.metricas.ahorro_economico_mensual,8000);
 assert.equal(r.snapshot_v3.normalizacion_catalogo.campos.potencia_w.evidencia[0].origen,'descripcion');
});
test('ficha ausente o caudal anterior ausente no son suplidos por normalización',()=>{
 const a=structuredClone(activo);delete a.datos_tecnicos.caudal_aire_actual_m3_h;const r=evaluar(producto,a);assert.equal(r.evaluacion_v3.estado,'pendiente_dato');assert.equal(r.metricas.reduccion_energia,null);
 const p=structuredClone(producto);delete p.especificaciones.fuente_ficha_tecnica;const sin=evaluar(p);assert.equal(sin.evaluacion_v3.estado,'pendiente_dato');assert.equal(sin.metricas.reduccion_energia,null);
});
test('motor convencional con ficha válida permanece no elegible',()=>{
 const p=structuredClone(producto);p.especificaciones['Tecnología del motor']='Motor convencional';assert.equal(evaluar(p).evaluacion_v3.estado,'no_elegible');
});
test('20% central con referencia V3 e incertidumbre 30% sigue sin alcanzar umbral',()=>{
 const a=structuredClone(activo);delete a.datos.fve_perfil_uso;const p=structuredClone(producto);p.descripcion='Potencia: 80 W';const r=evaluar(p,a);assert.equal(r.evaluacion_v3.ahorro_porcentual_central,20);assert.equal(r.evaluacion_v3.ahorro_porcentual_minimo,14);assert.equal(r.evaluacion_v3.estado,'no_alcanza_umbral');assert.equal(r.metricas.reduccion_energia,null);
});
test('conflicto impide estimaciones aunque otras condiciones estén completas',()=>{
 const p=structuredClone(producto);p.especificaciones.potencia_w=50;const r=evaluar(p);assert.equal(r.evaluacion_v3.estado,'pendiente_dato');assert.equal(r.evaluacion_v3.ahorro_anual_estimado,null);assert.equal(r.metricas.reduccion_energia,null);
});
test('límite exacto del 15% y datos canónicos no cambian',()=>{
 const a={...activo,id_activo:82,nombre:'Nevera',tipo:'Neveras',codigo_taxonomia:'NEVERAS_REFRIGERACION',datos_tecnicos:{capacidad_actual_l:220,tipo_refrigeracion:'Doméstica',consumo_actual_kwh_mes:100}};
 const p={...producto,nombre:'Nevera ficticia',tipo_item:'Neveras',descripcion:'',especificaciones:{capacidad:220,tipo_refrigeracion:'Doméstica',consumo_kwh_mes:85,clase_retiq:'A',reglamento_retiq:'2026',ahorro_relativo_pct:67,fuente_ficha_tecnica:fuente}};
 const r=evaluar(p,a);assert.deepEqual(r.snapshot_v3.entrada.nuevo,{...p.especificaciones,tipo_item:p.tipo_item});assert.equal(r.evaluacion_v3.estado,'elegible');assert.equal(r.evaluacion_v3.ahorro_porcentual_minimo,15);assert.deepEqual(r.evaluacion_v3,evaluarActivoV3(r.snapshot_v3.entrada));
});
test('consumo mínimo y una clase genérica nunca aprueban una nevera',()=>{
 const a={...activo,id_activo:82,nombre:'Nevera',tipo:'Refrigeración',codigo_taxonomia:'NEVERAS_REFRIGERACION',datos_tecnicos:{capacidad_actual_l:220,tipo_refrigeracion:'comercial cerrada',consumo_actual_kwh_mes:72}};
 const p={...producto,nombre:'Nevera Mabe prueba',tipo_item:'Neveras',descripcion:'',especificaciones:{'Almacenamiento':'229 Litros','Consumo Mínimo Energético':'17.4 kWh/Mes','Eficiencia Energética':'A'}};const r=evaluar(p,a);assert.equal(r.evaluacion_v3.estado,'pendiente_dato');assert.equal(r.snapshot_v3.normalizacion_catalogo.campos.consumo_kwh_mes.evidencia[0].valor,17.4);assert.equal(r.metricas.reduccion_energia,null);
});
test('confirmación y emisión comparan misma ficha normalizada; cambio de descripción se detecta',()=>{
 const e=evaluar();const l={id_item:producto.id_item,cantidad:1,precio_base:producto.precio_base,id_proveedor:producto.id_proveedor,estado_ambiental:'elegible',snapshot_v3:e.snapshot_v3};const actual={...producto,cantidad:1,cantidad_maxima:1};assert.equal(sv.verificarVigencia(l,actual),true);assert.equal(sv.verificarVigencia(l,{...actual,descripcion:'Potencia: 70 W'}),false);
 assert.equal(sv.verificarVigencia(l,{...actual,snapshot_v3:e.snapshot_v3,estado_ambiental:'elegible'}),true);
 const linea={...l,id_activo:83,evaluacion_v3:e.evaluacion_v3,metricas:e.metricas,ra07:e.ra07};const original={version:sv.VERSION,confirmado:true,referencias_facturas_v3:{ids_facturas:[],tarifas:{},lineas_base:{}},lineas:[linea],resumen:{},control_ra05:{}};const rec=structuredClone(original);assert.doesNotThrow(()=>verificarSeleccion(original,rec));rec.lineas[0].snapshot_v3.normalizacion_catalogo.campos.potencia_w.evidencia[0].original='60 Watts';assert.throws(()=>verificarSeleccion(original,rec),/evidencia técnica/);
});
test('selecciones anteriores canónicas no se invalidan solo por incorporar trazabilidad',()=>{
 const p={...producto,url_origen:undefined,descripcion:'',especificaciones:{potencia_w:60,caudal_aire_m3_h:500,tecnologia_motor:'EC',fuente_ficha_tecnica:fuente}};
 const e=evaluar(p),antes=structuredClone(e.snapshot_v3);delete antes.normalizacion_catalogo;const l={id_item:p.id_item,cantidad:1,precio_base:p.precio_base,id_proveedor:p.id_proveedor,estado_ambiental:'elegible',snapshot_v3:antes};assert.equal(sv.verificarVigencia(l,{...p,cantidad:1,cantidad_maxima:1}),true);assert.equal(sv.verificarVigencia(l,{...p,cantidad:1,cantidad_maxima:1,snapshot_v3:e.snapshot_v3}),true);
});
test('expansión usa misma normalización y no atribuye ahorro de reemplazo',()=>{
 const r=inv.evaluarAdicionales([{tipo:'expansion',id_item:producto.id_item,cantidad:1,espacio_instalacion:'Salón'}],[],new Map([[producto.id_item,producto]]),empresa,new Map([['VENTILADORES',{habilitada:true,version_regla:VERSION}]]));const l=r.filas[0];assert.equal(l.estado_ambiental,'elegible');assert.equal(l.ahorro_estimado_anual,null);assert.equal(l.snapshot_v3.entrada.nuevo.potencia_w,60);assert.ok(l.snapshot_v3.normalizacion_catalogo);
});
