'use strict';
// Opaque PostgreSQL row version. Never trust a client-supplied number or SQL.
function revisionValida(value) {
  return typeof value === 'string' && /^[1-9][0-9]{0,9}$/.test(value) && Number(value) <= 4294967295 && String(Number(value)) === value;
}
function validarRevision(actual, solicitada) {
  if (!revisionValida(actual)) throw Error('Revision de registro no disponible');
  return solicitada === undefined || solicitada === actual;
}
function revisionInvalida(res) {
  return res.status(400).json({error:'Revision de registro invalida.'});
}
function conflictoRevision(res) {
  return res.status(409).json({code:'FV_RECORD_CONFLICT',error:'El registro cambio desde que se consulto. Los cambios de esta operacion no se guardaron. Conserva los datos y vuelve a abrir el registro antes de editar.'});
}
module.exports={revisionValida,validarRevision,revisionInvalida,conflictoRevision};
