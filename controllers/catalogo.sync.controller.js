'use strict';
const {iniciarSincronizacion}=require('../services/catalogos/syncExecutionLogger');
async function iniciarSincronizacionManual(req,res){
  try{
    const usuario=Number(req.user?.id_usuario);
    if(!Number.isSafeInteger(usuario)||usuario<1)return res.status(401).json({error:'Usuario no autenticado'});
    const r=await iniciarSincronizacion({origen:'manual',usuario});
    return r.aceptada?res.status(202).json({sincronizacion:r.sincronizacion}):res.status(409).json({error:'Ya existe una sincronizacion activa',sincronizacion:r.sincronizacion});
  }catch(e){console.error('Inicio de sincronizacion:',e.code||'ERROR');return res.status(500).json({error:'No fue posible iniciar la sincronizacion'});}
}
module.exports={iniciarSincronizacionManual};
