'use strict';
// Proyección de lectura: no cambia eventos, propuestas ni decisiones históricas.
const valido=new Set(['interesado','suspendido','desinteresado']);
const id=x=>x==null?'':String(x);
const fecha=x=>x==null?NaN:new Date(x).getTime();
function enriquecerHistorial(eventos,decisiones,propuestas){
 const versiones=new Map(propuestas.map(p=>[id(p.id_propuesta),p.numero_version]));
 return eventos.map(e=>{
  if(!['DECISION_CLIENTE','NEGOCIACION_REANUDADA'].includes(e.accion))return e;
  const d=e.detalle??{}, propuesta=id(d.id_propuesta), version=versiones.get(propuesta)??null;
  if(e.accion==='NEGOCIACION_REANUDADA')return {...e,numero_version_historial:version};
  const decision=valido.has(d.decision)?d.decision:null;
  // Nuevos eventos: referencia explícita. Antiguos: misma transacción y actor.
  // Si no existe una coincidencia inequívoca, nunca se toma el motivo de otra decisión.
  const candidatos=decision&&propuesta?decisiones.filter(r=>
   id(r.id_propuesta)===propuesta&&r.decision===decision&&id(r.created_by)===id(e.created_by)&&id(e.created_by)&&
   (d.id_decision!=null?id(r.id_decision)===id(d.id_decision):Number.isFinite(fecha(e.created_at))&&fecha(r.created_at)===fecha(e.created_at))):[];
  const registro=candidatos.length===1?candidatos[0]:null;
  return {...e,numero_version_historial:version,decision_historial:{decision,observacion:registro?.observacion??null,id_decision:registro?.id_decision??null}};
 });
}
module.exports={enriquecerHistorial};
