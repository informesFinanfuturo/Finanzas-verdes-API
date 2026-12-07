'use strict';
const {isDeepStrictEqual}=require('node:util');
const n=require('./fveNegocio');
const inv=require('./fveInversionV3');
const emision=require('./fveValidacionEmisionV3');
const VERSION='FVE-FINANCIACION-SV3-1.0.0';
const exigir=(ok,msg)=>{if(!ok)throw Error(msg);};
const normal=x=>JSON.parse(JSON.stringify(x));
const mismaId=(a,b)=>a!=null&&b!=null&&String(a)===String(b);
function importe(v){
 exigir(typeof v==='number'||(typeof v==='string'&&/^\d+$/.test(v)),'Indica un monto entero en pesos colombianos.');
 return n.monto(v);
}
function verificarPropuesta(p,actual){
 exigir(actual?.estado==='presentada'&&n.id(actual.id_propuesta),'No existe propuesta emitida válida.');
 const total=importe(actual.total_inversion);
 const d=actual.detalle;
 exigir(d&&Array.isArray(d.lineas)&&d.lineas.length>0,'La propuesta no contiene líneas.');
 const esV3=d.clasificacion_inversion?.version===inv.VERSION_INVERSION;
 if(!esV3)return {total_inversion:total,es_v3:false};
 exigir(mismaId(d.id_proceso,p.id_proceso)&&mismaId(d.id_diagnostico,p.id_diagnostico)&&n.id(p.id_mipyme),'La propuesta no corresponde al establecimiento y diagnóstico de origen.');
 exigir(d.total_inversion===total,'La inversión de la propuesta emitida es inconsistente.');
 const validacion=emision.resumenEmision(d);
 exigir(d.validacion_emision==null||isDeepStrictEqual(normal(d.validacion_emision),normal(validacion)),'La validación de emisión no corresponde a la propuesta.');
 const proveedores=new Map();
 for(const l of d.lineas){
  const id=n.id(l.id_proveedor);exigir(id,'Existe una línea sin proveedor identificado.');
  const subtotal=importe(l.subtotal),precio=importe(l.precio_unitario),cantidad=n.cantidad(l.cantidad);
  exigir(subtotal===precio*cantidad,'El subtotal no corresponde al precio y cantidad emitidos.');
  let r=proveedores.get(id);
  if(!r){r={id_proveedor:id,proveedor_nombre:n.texto(l.proveedor_nombre,300),total_inversion:0,activos_verdes:0,costos_complementarios:0,activos_no_verdes:0,lineas:[]};proveedores.set(id,r);}
  const k={verde:'activos_verdes',complementario:'costos_complementarios',no_verde:'activos_no_verdes'}[l.clasificacion_inversion];
  exigir(k,'Existe una línea sin clasificación de inversión válida.');
  r[k]+=subtotal;r.total_inversion+=subtotal;
  r.lineas.push({clave_linea:l.clave_linea,id_item:l.id_item,cantidad,precio_unitario:precio,subtotal,clasificacion_inversion:l.clasificacion_inversion});
 }
 const porProveedor=[...proveedores.values()];
 exigir(porProveedor.reduce((s,r)=>s+r.total_inversion,0)===total,'Los subtotales por proveedor no coinciden con la inversión emitida.');
 return {version:VERSION,es_v3:true,id_mipyme:p.id_mipyme,id_proceso:p.id_proceso,id_diagnostico:p.id_diagnostico,
  id_propuesta:actual.id_propuesta,numero_version:actual.numero_version,pdf_sha256:actual.pdf_sha256??null,total_inversion:total,
  clasificacion_inversion:d.clasificacion_inversion,proveedores:porProveedor,validacion_emision:validacion,
  verificacion_compra:'pendiente',pago_proveedor:'pendiente',cartera_verde_verificada:null};
}
function validarFinanciacion(body,total){
 return n.validarModalidad({modalidad:body?.modalidad,recursos_propios:importe(body?.recursos_propios??0),credito_solicitado:importe(body?.credito_solicitado??0)},importe(total));
}
function validarViabilidad(body,fin){
 return n.validarViabilidad({...body,monto_credito_aprobado:importe(body?.monto_credito_aprobado??0)},fin);
}
function cobertura(fin,via){
 const propios=via.recursos_propios_confirmados?fin.recursos_propios:0;
 const aprobado=via.estado_credito==='aprobado'?via.monto_credito_aprobado:0;
 return {recursos_propios_confirmados:propios,credito_aprobado:aprobado,total_cubierto:propios+aprobado,
  faltante:fin.recursos_propios+fin.credito_solicitado-propios-aprobado};
}
function verificarCierre(p,actual,fin,via){
 const propuesta=verificarPropuesta(p,actual);
 exigir(fin&&via&&mismaId(fin.id_propuesta,actual.id_propuesta)&&mismaId(via.id_propuesta,actual.id_propuesta),'Falta financiación o viabilidad de esta versión de propuesta.');
 const f=validarFinanciacion(fin,propuesta.total_inversion);
 const v=validarViabilidad(via,f);
 const c=cobertura(f,v);
 exigir(via.estado==='viable'&&v.estado==='viable'&&c.faltante===0,'La financiación registrada no cubre la propuesta o falta confirmar su soporte.');
 return { ...propuesta,financiacion:{id_financiamiento:fin.id_financiamiento,...f},
  viabilidad:{id_viabilidad:via.id_viabilidad,...v},cobertura:c };
}
function permiteReformular(fin,via){
 return via.estado==='no_viable'||(via.estado_credito==='aprobado'&&importe(via.monto_credito_aprobado)<fin.credito_solicitado);
}
// Los escenarios DEMO no son resultados crediticios ni registros de viabilidad real.
const VERSION_SIMULACION='FVE-LINIX-SIM-DEMO-1.0.0';
function simularViabilidad(body,fin){
 exigir(body?.simulacion===true,'Confirma que el escenario es ficticio.');
 exigir(typeof body.recursos_propios_confirmados==='boolean','Indica la disponibilidad simulada de recursos propios.');
 exigir(!('referencia_soporte' in body)&&!('estado_credito' in body)&&!('monto_credito_aprobado' in body),'No se reciben resultados ni soportes crediticios reales.');
 const escenario=body.escenario;
 const usaCredito=fin.credito_solicitado>0;
 exigir(usaCredito?['pendiente','completo','parcial','rechazado'].includes(escenario):escenario==='no_aplica','Escenario incompatible con la modalidad.');
 const propios=fin.recursos_propios>0&&body.recursos_propios_confirmados;
 const monto=escenario==='completo'?fin.credito_solicitado:escenario==='parcial'?importe(body.monto_parcial):0;
 if(escenario==='parcial')exigir(monto>0&&monto<fin.credito_solicitado,'El monto parcial debe ser positivo e inferior al crédito previsto.');
 const c=cobertura(fin,{recursos_propios_confirmados:propios,estado_credito:['completo','parcial'].includes(escenario)?'aprobado':'no_aplica',monto_credito_aprobado:monto});
 return {version:VERSION_SIMULACION,simulacion:true,fuente:'FICTICIO_DEMO_NO_LINIX',escenario,recursos_propios_confirmados:propios,
  monto_credito_simulado:monto,estado:c.faltante===0?'viable_simulado':escenario==='rechazado'?'no_viable_simulado':'pendiente_simulado',
  cobertura_simulada:c,puede_reformular:c.faltante>0&&(escenario==='parcial'||escenario==='rechazado'||escenario==='no_aplica'||escenario==='completo')};
}
function vincularSimulacion(p,actual,f,body){
 const propuesta=verificarPropuesta(p,actual);
 exigir(propuesta.es_v3,'La simulación requiere una propuesta V3 emitida.');
 exigir(f&&mismaId(f.id_propuesta,actual.id_propuesta),'Falta el plan de financiación de esta propuesta.');
 const financiacion=validarFinanciacion(f,propuesta.total_inversion);
 return {...simularViabilidad(body,financiacion),id_propuesta:actual.id_propuesta,numero_version:actual.numero_version,
  id_mipyme:p.id_mipyme,id_proceso:p.id_proceso,pdf_sha256:actual.pdf_sha256??null,id_financiamiento:f.id_financiamiento,financiacion};
}
function revalidarSimulacion(p,actual,f,registro){
 exigir(registro?.version===VERSION_SIMULACION&&registro.simulacion===true,'Primero ejecuta una simulación para esta propuesta.');
 const nueva=vincularSimulacion(p,actual,f,{simulacion:true,escenario:registro.escenario,recursos_propios_confirmados:registro.recursos_propios_confirmados,monto_parcial:registro.monto_credito_simulado});
 exigir(isDeepStrictEqual(normal(nueva),normal(registro)),'La propuesta o el plan de financiación cambió. Ejecuta de nuevo la simulación.');
 return nueva;
}
module.exports={VERSION,importe,verificarPropuesta,validarFinanciacion,validarViabilidad,cobertura,verificarCierre,permiteReformular,VERSION_SIMULACION,simularViabilidad,vincularSimulacion,revalidarSimulacion};
