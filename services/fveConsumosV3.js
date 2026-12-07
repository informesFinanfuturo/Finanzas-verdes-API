'use strict';
const VERSION='FVE-CONSUMOS-V3-1.0.0';
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const own=(o,k)=>Object.hasOwn(o,k);
const numero=v=> (typeof v==='number'||typeof v==='string'&&/^\d+(?:[.,]\d+)?$/.test(v.trim()))&&Number.isFinite(Number(String(v).replace(',','.')))&&Number(String(v).replace(',','.'))>=0?Number(String(v).replace(',','.')):null;
const red=v=>Number.isFinite(v)?Number(v.toFixed(6)):null;
const media=xs=>xs.length?red(xs.reduce((a,b)=>a+b,0)/xs.length):null;
const error=m=>Object.assign(new Error(m),{status:400});
function validarNumero(v,k){if(v==null||v==='')return null;const n=numero(v);if(n===null)throw error(k+' debe ser un número no negativo.');return n;}
function recurso(tipo){const t=String(tipo??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();return /energia|electr/.test(t)?'energia':/agua|acueduct/.test(t)?'agua':null;}
function esPendiente(f){return obj(f?.consumo).factura_pendiente===true;}
function normalizarMeses(meses, valores){
 if(!Array.isArray(meses)||meses.length!==valores.length)throw error('Cada consumo anterior debe tener su mes correspondiente o quedar sin mes.');
 const vistos=new Set();
 return meses.map((v,i)=>{
  if(v==null||v==='')return null;
  if(typeof v!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(v)||v.startsWith('0000'))throw error('Mes de consumo inválido. Use AAAA-MM.');
  if(valores[i]===null)throw error('Registre el consumo del mes indicado.');
  if(vistos.has(v))throw error('No repita meses en el historial.');
  vistos.add(v);return v;
 });
}
function prepararConsumo(body,anterior=null){
 const base={...obj(anterior)};
 for(const [k,c] of [['consumo_actual','actual'],['consumo_promedio','promedio']])if(own(body,k))base[c]=validarNumero(body[k],k);
 if(own(body,'consumo_anteriores')){
  if(body.consumo_anteriores!==null&&!Array.isArray(body.consumo_anteriores))throw error('Los consumos anteriores deben ser una lista.');
  const valores=(body.consumo_anteriores??[]).map(v=>validarNumero(v,'Consumo anterior'));
  const anteriores=valores.filter(v=>v!==null);
  if(own(body,'meses_anteriores')){
   const meses=normalizarMeses(body.meses_anteriores,valores);
   base.meses_anteriores=meses.filter((_,i)=>valores[i]!==null);
  }else if(JSON.stringify(anteriores)!==JSON.stringify(base.anteriores)){
   // A changed extraction has no confirmed correspondence with the saved months.
   delete base.meses_anteriores;
  }
  base.anteriores=anteriores;
 }else if(own(body,'meses_anteriores')){
  base.meses_anteriores=normalizarMeses(body.meses_anteriores,Array.isArray(base.anteriores)?base.anteriores.map(numero):[]);
 }
 if(own(body,'porcentaje_pago')){
  const p=validarNumero(body.porcentaje_pago,'Porcentaje de pago');
  if(p!==null&&p>100)throw error('El porcentaje de pago debe estar entre 0 y 100.');
  base.porcentaje_pago=p;
 }
 if(own(body,'factura_pendiente')){
  if(typeof body.factura_pendiente!=='boolean')throw error('Estado de factura inválido.');
  base.factura_pendiente=body.factura_pendiente;
 }
 if(own(body,'valor_mensual_declarado'))base.valor_mensual_declarado=validarNumero(body.valor_mensual_declarado,'Valor mensual declarado');
 if(base.factura_pendiente===true&&numero(base.valor_mensual_declarado)===null)throw error('Registre el valor mensual aproximado.');
 const h=Array.isArray(base.anteriores)?base.anteriores.map(numero):[];
 // The existing prompt defines anteriores as prior periods, excluding actual.
 // Do not append actual or combine overlapping histories from different invoices.
 if((own(body,'consumo_anteriores')||own(body,'consumo_promedio'))&&h.length&&h.every(v=>v!==null)){
  if(h.length<=6){base.promedio=media(h);base.origen_promedio='historial';}
  else {base.origen_promedio='historial_mayor_a_seis';}
 }else if(own(body,'consumo_promedio')||own(body,'consumo_anteriores'))base.origen_promedio=base.promedio==null?null:'factura';
 return Object.keys(base).length?base:null;
}
function promedioFactura(f){const c=obj(f?.consumo),h=Array.isArray(c.anteriores)?c.anteriores.map(numero):[];
 if(h.length&&h.length<=6&&h.every(v=>v!==null))return {valor:media(h),periodos:h.length,origen:'historial'};
 if(h.length>6||h.some(v=>v===null))return {valor:null,periodos:null,origen:null};
 const v=numero(c.promedio);return {valor:v,periodos:null,origen:v===null?null:'promedio_factura'};
}
function fecha(v){if(v==null)return null;const d=v instanceof Date?v:new Date(v);return Number.isFinite(d.getTime())?d.toISOString().slice(0,10):null;}
function contextoFacturas(rows){const tarifas={},lineas_base={},pendientes={energia:[],agua:[]};
 const facturas=rows.filter(f=>f.estado!=='eliminado').sort((a,b)=>(fecha(b.periodo_fin)??'').localeCompare(fecha(a.periodo_fin)??'')||Number(b.id_consumo)-Number(a.id_consumo));
 for(const f of facturas){const r=recurso(f.tipo);if(!r)continue;
  if(esPendiente(f)){pendientes[r].push({id_consumo:f.id_consumo,valor_mensual_declarado:numero(f.consumo.valor_mensual_declarado)});continue;}
  const periodo=fecha(f.periodo_fin);if(!periodo)continue;
  if(!lineas_base[r]){const p=promedioFactura(f);lineas_base[r]={id_consumo:f.id_consumo,periodo_fin:periodo,consumo_mensual_promedio:p.valor,periodos:p.periodos,origen:p.origen};
   // The tariff and the baseline must come from the same latest dated invoice.
   const tarifa=numero(f.costo_unitario);if(tarifa>0)tarifas[r]={valor:tarifa,id_consumo:f.id_consumo,periodo_fin:periodo,mes_referencia:periodo.slice(0,7)};
  }
 }
 return {version:VERSION,ids_facturas:facturas.map(f=>Number(f.id_consumo)),tarifas,lineas_base,pendientes};
}
async function cargarFacturas(db,idMipyme,ids=null){
 const r=await db.query(`SELECT id_consumo,tipo,proveedor,periodo_inicio,periodo_fin,valor,consumo,unidad,costo_unitario,estado FROM public.consumo
 WHERE id_mipyme=$1 AND estado IS DISTINCT FROM 'eliminado' AND ($2::int[] IS NULL OR id_consumo=ANY($2::int[]))
 ORDER BY periodo_fin DESC NULLS LAST,id_consumo DESC`,[idMipyme,ids]);
 return {...contextoFacturas(r.rows),facturas:r.rows};
}
function controlRA05(alternativas,ctx,umbral){
 if(!(umbral>0&&umbral<=1))throw new Error('Parámetro RA-05 inválido.');
 const valores={energia:[],agua:[]};const ids=new Set();
 for(const a of alternativas){const e=a.evaluacion_v3;if(e?.estado!=='elegible'||e.ahorro_anual_estimado==null)continue;
  const id=Number(a.id_activo);if(!Number.isSafeInteger(id)||id<=0||ids.has(id))throw new Error('Activos repetidos o inválidos en RA-05.');ids.add(id);
  if(e.unidad==='kWh/anio')valores.energia.push(numero(e.ahorro_anual_estimado));
  else if(e.unidad==='m3/anio'){valores.agua.push(numero(e.ahorro_anual_estimado));if(e.energia_adicional)valores.energia.push(numero(e.energia_adicional.ahorro_kwh_anio));else if(e.codigo_taxonomia==='LAVAVAJILLAS_INDUSTRIAL')valores.energia.push(null);}
 }
 const resultado={version:VERSION,umbral_porcentaje:umbral*100};
 for(const r of ['energia','agua']){const v=valores[r],b=ctx?.lineas_base?.[r]??null,base=numero(b?.consumo_mensual_promedio);
  const ahorro=v.length&&v.every(n=>n!==null)?v.reduce((a,b)=>a+b,0):null;
  const ratio=ahorro!==null&&base>0?ahorro/(base*12):null;
  resultado[r]={estado:!v.length?'no_aplica':ratio===null?'pendiente_dato':ratio-umbral>1e-12?'requiere_revision':'dentro_limite',ahorro_anual:ahorro,consumo_mensual_promedio:base,porcentaje:ratio===null?null:red(ratio*100),factura:b};
 }
 resultado.requiere_revision=['energia','agua'].some(r=>resultado[r].estado==='requiere_revision');
 return resultado;
}
const requiereRevision=d=>d?.metricas?.control_ra05?.requiere_revision===true;
function paraPublicar(d){return require('./fvePublicacionRA05').diagnosticoPublicable(d);}
module.exports={paraPublicar,VERSION,numero,validarNumero,recurso,esPendiente,prepararConsumo,promedioFactura,contextoFacturas,cargarFacturas,controlRA05,requiereRevision};
