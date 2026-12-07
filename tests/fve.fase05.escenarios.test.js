'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {evaluarActivoV3}=require('../services/fveMotorElegibilidadV3');
const m=require('../services/diagnosticoEvaluacionV3');const c=require('../services/fveConsumosV3');
const empresa={"codigo_ciiu": "5611", "municipio": "Manizales", "horario_operacion": {"version": 1, "confirmado": true, "dias": {"lunes": {"inicio": "08:00", "fin": "18:00"}, "martes": {"inicio": "08:00", "fin": "18:00"}, "miercoles": {"inicio": "08:00", "fin": "18:00"}, "jueves": {"inicio": "08:00", "fin": "18:00"}, "viernes": {"inicio": "08:00", "fin": "18:00"}, "sabado": {"inicio": "08:00", "fin": "18:00"}}}};
const lam={"categoria": "LUMINARIAS", "anterior": {"fuente_ficha_tecnica": "FICHA FICTICIA DEMO FVE-SV3-001; valores simulados, no certificacion real", "tecnologia_anterior": "Incandescente", "potencia_anterior_w": 60, "dias_anio": 300}, "nuevo": {"fuente_ficha_tecnica": "FICHA FICTICIA DEMO FVE-SV3-001; valores simulados, no certificacion real", "marca": "FVE DEMO", "modelo": "LUMINARIAS-N", "tecnologia": "LED", "potencia_w": 10}};
const ventilador={"categoria": "VENTILADORES", "anterior": {"fuente_ficha_tecnica": "FICHA FICTICIA DEMO FVE-SV3-001; valores simulados, no certificacion real", "tecnologia_motor_actual": "Motor convencional", "dias_anio": 300}, "nuevo": {"fuente_ficha_tecnica": "FICHA FICTICIA DEMO FVE-SV3-001; valores simulados, no certificacion real", "marca": "FVE DEMO", "modelo": "VENTILADORES-N", "caudal_aire_m3_h": 500, "potencia_w": 60, "tecnologia_motor": "EC", "tipo_motor": "Monofásico"}, "perfil": {"version": 1, "tipo_activo": "Ventiladores", "modo": "jornada", "mediciones": {"horas_uso_dia": 10, "horas_uso_semana": 60, "dias_uso_semana": 6}, "fuente": "declarado_empresa", "metodologia": "SV_V3"}};
const evaluar=(a,cantidad)=>evaluarActivoV3({...a,empresa,cantidad});
test('FVE006: elegible, no alcanza umbral y dato pendiente; no se inventa ahorro económico sin tarifa',()=>{
 const ok=evaluar(lam,2),no=evaluar({...lam,anterior:{...lam.anterior,potencia_anterior_w:11}},1),pend=evaluar(ventilador,1);
 assert.equal(ok.estado,'elegible');assert.equal(ok.ahorro_anual_estimado,300);assert.equal(no.estado,'no_alcanza_umbral');assert.equal(pend.estado,'pendiente_dato');
 assert.equal(m.calcularRA07(ok,{}).energia.ahorro_cop_mes,null);assert.equal(m.metricasSeleccion(ok,{precio_base:18000},2,{}).ahorro_economico_mensual,null);
 const ctx=c.contextoFacturas([]);const r=m.controlRA05([{id_activo:1,evaluacion_v3:ok},{id_activo:2,evaluacion_v3:no},{id_activo:3,evaluacion_v3:pend}],ctx);assert.equal(r.energia.estado,'pendiente_dato');assert.equal(r.energia.ahorro_anual,300);
});
test('FVE007: línea base exacta 250 kWh, 8/12/16 luminarias = 40/60/80 por ciento',()=>{
 const ctx=c.contextoFacturas([{id_consumo:9007,tipo:'Energía',periodo_fin:'2026-06-30',estado:'activo',costo_unitario:1000,consumo:{actual:250,anteriores:[250,250,250,250,250,250]}}]);
 for(const [q,p,ahorro] of [[8,40,100],[12,60,150],[16,80,200]]){const e=evaluar(lam,q);const r=m.controlRA05([{id_activo:1,evaluacion_v3:e}],ctx);assert.equal(e.estado,'elegible');assert.equal(r.energia.porcentaje,p);assert.equal(r.requiere_revision,p>60);assert.equal(e.ahorro_anual_estimado/12,ahorro);assert.equal(m.calcularRA07(e,ctx.tarifas).energia.ahorro_cop_mes,ahorro*1000);}
});
