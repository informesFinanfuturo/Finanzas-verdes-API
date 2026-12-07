'use strict';
const pool = require('../db');
const { accesoMipyme } = require('../services/accesoMipyme');
const { draftKey } = require('../services/sessionPolicy');

// A key is released only by the authenticated API, with current company access.
// It is not a credential, an access token or a stored draft.
function crearClaveBorrador(db = pool, acceso = accesoMipyme) {
  return async (req,res) => {
    const id = Number(req.params.id);
    const uid = Number(req.user?.id_usuario);
    if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(uid) || uid < 1) {
      return res.status(400).json({error:'Identidad de empresa invalida'});
    }
    try {
      if (!await acceso(db,id,uid)) return res.status(403).json({error:'Sin acceso a los borradores de esta empresa'});
      res.set('Cache-Control','no-store, private');
      return res.json({clave: draftKey(process.env.JWT_SECRET,req.user,id), servidor_ms: Date.now()});
    } catch (_) { return res.status(503).json({error:'No se pudo habilitar la proteccion local del borrador'}); }
  };
}
module.exports={crearClaveBorrador, obtenerClaveBorrador:crearClaveBorrador()};
