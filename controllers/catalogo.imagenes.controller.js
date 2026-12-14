'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const pool = require('../db');
const {isAdministrator} = require('../services/adminPolicy');
const {MAX_FULL,MAX_THUMB,normalizeCandidates,productUrl,referenceEnabled} = require('../services/catalogos/catalogImages');
const VISIBLE=`i.id_item=$1 AND ((i.disponible IS TRUE AND i.estado='activo' AND p.estado='activo') OR (p.id_usuario=$2 AND p.estado='activo') OR $3::boolean)`;
const ITEM_SQL=`SELECT i.id_item, i.nombre, i.url_origen, i.id_proveedor, p.razon_social AS proveedor,
 CASE WHEN p.estado='activo' AND r.url_producto=i.url_origen THEN r.urls ELSE NULL END AS urls_referencia,
 CASE WHEN f.autorizado IS TRUE AND p.estado='activo' AND e.url_producto=i.url_origen THEN e.urls ELSE NULL END AS urls
 FROM public.item_catalogo i JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor
 LEFT JOIN public.catalogo_imagen_fuente f ON f.id_proveedor=i.id_proveedor
 LEFT JOIN public.catalogo_imagen_externa e ON e.id_item=i.id_item
 LEFT JOIN public.catalogo_imagen_referencia r ON r.id_item=i.id_item WHERE ${VISIBLE}`;
const MANUAL_SQL=`SELECT DISTINCT ar.id_archivo,ar.nombre_fisico,ar.nombre_original
 FROM public.item_catalogo i JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor
 JOIN public.item_catalogo_archivo ia ON ia.id_item_catalogo=i.id_item
 JOIN public.archivo ar ON ar.id_archivo=ia.id_archivo
 WHERE ${VISIBLE} AND ar.estado='activo' AND ($4::integer IS NULL OR ar.id_archivo=$4)
 AND ar.nombre_fisico ~* '^[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp|gif)$'
 AND NOT EXISTS(SELECT 1 FROM public.archivo x WHERE x.nombre_fisico=ar.nombre_fisico AND x.id_archivo<>ar.id_archivo)
 AND NOT EXISTS(SELECT 1 FROM public.archivo_activo aa WHERE aa.id_archivo=ar.id_archivo)
 AND NOT EXISTS(SELECT 1 FROM public.consumo_archivo ca WHERE ca.id_archivo=ar.id_archivo)
 ORDER BY ar.id_archivo LIMIT 50`;
const EXTERNAL_SQL=`SELECT CASE WHEN $5::boolean THEN e.miniaturas[$4::integer] ELSE e.imagenes[$4::integer] END AS bytes
 FROM public.item_catalogo i JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor
 JOIN public.catalogo_imagen_fuente f ON f.id_proveedor=i.id_proveedor AND f.autorizado
 JOIN public.catalogo_imagen_externa e ON e.id_item=i.id_item AND e.url_producto=i.url_origen
 WHERE ${VISIBLE} AND p.estado='activo' AND $4::integer BETWEEN 1 AND cardinality(e.urls)`;
function id(value){const str=String(value??'');if(!/^\d+$/.test(str))return null;const n=Number(str);return Number.isSafeInteger(n)&&n>0&&n<=2147483647?n:null;}
function args(req){const product=id(req.params.id),actor=id(req.user?.id_usuario);return product&&actor?[product,actor,isAdministrator(req.user.nombre_rol)]:null;}
function manualName(s){return typeof s==='string'&&/^[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp|gif)$/i.test(s);}
function validWebp(bytes,max){return Buffer.isBuffer(bytes)&&bytes.length>=12&&bytes.length<=max&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';}
async function manualRaster(row,small,{uploads=path.join(__dirname,'..','uploads'),sharp=require('sharp')}={}){
  if(!manualName(row.nombre_fisico))return null;
  try{
    const root=await fs.realpath(uploads),file=path.join(root,row.nombre_fisico),stat=await fs.lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size<1||stat.size>20*1024*1024||await fs.realpath(file)!==file)return null;
    // Existing upload files are not modified. Decode only raster images and deliver a bounded copy.
    const size=small?320:1200, open=()=>sharp(file,{limitInputPixels:32_000_000,failOn:'error',animated:false});
    const m=await open().metadata();if(!['jpeg','png','webp','gif'].includes(m.format))return null;
    const bytes=await open().rotate().resize({width:size,height:size,fit:'inside',withoutEnlargement:true}).webp({quality:small?68:78}).toBuffer();
    return validWebp(bytes,small?MAX_THUMB:MAX_FULL)?bytes:null;
  }catch{return null;}
}
function references(row){
 if(!row)return [];
 const source = row.id_proveedor;
 if(!referenceEnabled(source)||!productUrl(row.url_origen,source))return [];
 return normalizeCandidates(row.urls_referencia,source,row.url_origen);
}
function send(res,bytes){res.set({'Content-Type':'image/webp','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'inline'});return res.send(bytes);}
function createHandlers({db=pool,renderManual=manualRaster}={}){
  async function list(req,res){const a=args(req);if(!a)return res.sendStatus(400);
    try{const row=(await db.query(ITEM_SQL,a)).rows[0];if(!row)return res.sendStatus(404);
      const manual=(await db.query(MANUAL_SQL,[...a,null])).rows.filter(r=>manualName(r.nombre_fisico));
      const copies=Array.isArray(row.urls)?row.urls.slice(0,4):[];
      const fotos=[...manual.map(r=>({tipo:'manual',id:r.id_archivo,nombre:'Foto del proveedor'})),...copies.map((url,n)=>({tipo:'externa',id:n+1,nombre:'Foto de catálogo',url_origen:url})),...references(row).filter(url=>!copies.includes(url)).map((url,n)=>({tipo:'referencia',id:n+1,nombre:'Imagen de referencia',url_origen:url}))];
      res.set('Cache-Control','private, no-store');return res.json({nombre:row.nombre,proveedor:row.proveedor,url_producto:row.url_origen,fotografias:fotos});
    }catch(e){console.error('Galeria de catalogo:',e.code||'ERROR');return res.sendStatus(503);}
  }
  async function external(a,position,small){const row=(await db.query(EXTERNAL_SQL,[...a,position,small])).rows[0];return validWebp(row?.bytes,small?MAX_THUMB:MAX_FULL)?row.bytes:null;}
  async function cover(req,res){const a=args(req);if(!a)return res.sendStatus(400);
    try{const item=(await db.query(ITEM_SQL,a)).rows[0];if(!item)return res.sendStatus(404);
      const rows=(await db.query(MANUAL_SQL,[...a,null])).rows;
      for(const row of rows){const b=await renderManual(row,true);if(b)return send(res,b);}
      const bytes=await external(a,1,true);if(bytes)return send(res,bytes);
      const urls=references(item);if(!urls.length)return res.sendStatus(404);
      res.set('Cache-Control','private, no-store');return res.json({tipo:'referencia',url_origen:urls[0],urls});
    }catch(e){console.error('Portada de catalogo:',e.code||'ERROR');return res.sendStatus(503);}
  }
  async function photo(req,res){const a=args(req),position=id(req.params.foto),type=req.params.tipo;if(!a||!position||!['manual','externa'].includes(type)||(type==='externa'&&position>4))return res.sendStatus(400);
    try{let bytes;if(type==='externa')bytes=await external(a,position,false);
      else {const row=(await db.query(MANUAL_SQL,[...a,position])).rows[0];if(row)bytes=await renderManual(row,false);}
      return bytes?send(res,bytes):res.sendStatus(404);
    }catch(e){console.error('Fotografia de catalogo:',e.code||'ERROR');return res.sendStatus(503);}
  }
  return {list,cover,photo};
}
module.exports={...createHandlers(),createHandlers,ITEM_SQL,MANUAL_SQL,EXTERNAL_SQL,manualName,validWebp,id,references};
