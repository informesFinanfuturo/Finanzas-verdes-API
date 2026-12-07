'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {actorValido}=require('./accesoRegistros');
const imagenes=new Set(['.jpg','.jpeg','.png','.webp','.gif']);
const documentos=new Set(['.pdf','.doc','.docx','.xls','.xlsx','.csv']);
function crearCarga({multer,guardas,uploads=path.resolve(__dirname,'../uploads'),tmp=os.tmpdir()}){
  return function carga(tipo,campo,field){
    const extensiones=campo==='documento'?documentos:imagenes;
    return async(req,res,next)=>{
      if(!actorValido(req.user))return res.status(401).json({error:'Usuario no autenticado'});
      let stage,dest,publicado=false;
      try{
        stage=await fs.promises.mkdtemp(path.join(tmp,'fv-privado-'));
        const storage=multer.diskStorage({destination:(_r,_f,cb)=>cb(null,stage),filename:(_r,f,cb)=>cb(null,crypto.randomUUID()+path.extname(f.originalname).toLowerCase())});
        const upload=multer({storage,fileFilter:(_r,f,cb)=>{
          if(!extensiones.has(path.extname(f.originalname).toLowerCase())){const e=new Error('Tipo de archivo no permitido');e.status=400;return cb(e);}cb(null,true);
        }}).single(campo);
        await new Promise((resolve,reject)=>upload(req,res,e=>e?reject(e):resolve()));
        if(!req.file)return res.status(400).json({error:'El archivo es obligatorio'});
        const denied=await guardas.registro(req.user,tipo,req.body?.[field]);
        if(denied)return res.status(denied.status).json({error:denied.error});
        if(req.aborted||res.destroyed)return;
        await fs.promises.mkdir(uploads,{recursive:true});
        dest=path.join(uploads,req.file.filename);
        // Never overwrite a previous physical file, even in the unlikely event of a UUID collision.
        await fs.promises.copyFile(req.file.path,dest,fs.constants.COPYFILE_EXCL);
        publicado=true;
        if(req.aborted||res.destroyed){await fs.promises.rm(dest,{force:true});publicado=false;return;}
        req.file.path=dest;req.file.destination=uploads;
        req.body.created_by=Number(req.user.id_usuario);
      }catch(e){
        if(publicado)await fs.promises.rm(dest,{force:true}).catch(()=>{});
        if(!res.destroyed)return res.status(e.status===400||e.name==='MulterError'?400:503).json({error:e.status===400?'Tipo de archivo no permitido':'No se pudo recibir el archivo'});
        return;
      }finally{
        if(stage)await fs.promises.rm(stage,{recursive:true,force:true}).catch(e=>console.error('No se pudo limpiar archivo temporal privado',e?.code||''));
      }
      // The existing controller still creates the DB record and returns its original response.
      return next();
    };
  };
}
module.exports={crearCarga};
Object.defineProperty(module.exports,'carga',{get(){return crearCarga({multer:require('multer'),guardas:require('./accesoRegistros').guardas});}});
