'use strict';
const https = require('node:https');
const dns = require('node:dns').promises;
const net = require('node:net');
const crypto = require('node:crypto');
const MAX_IMAGES = 4;
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_FULL = 1024 * 1024;
const MAX_THUMB = 160 * 1024;
const LOCK = 2026120205;
const SOURCES = Object.freeze({
  5: { name: 'La Pipa', names: /\bla\s*pipa\b/i, hosts: ['lapipa.com','www.lapipa.com'],
    selectors: ['.product-details-area .product-image img','.product-details-area .product-images img','.product-details-area .product-gallery img','.product-details-area .product-image-slider img','.product-details-area .product-details-image img','.product-details-area .product-details-img img','.product-details-area .product-image-wrapper img','.product-details-area .product-image-large img','.product-details-area .swiper-slide img','.product-details-area .slick-slide img','.product-details-area .product-gallery a','.product-details-area .product-image a'] },
  6: { name: 'Comercial Caldas', names: /\bcomercial\s+caldas\b/i, hosts: ['comercialcaldas.com','www.comercialcaldas.com'],
    selectors: ['.woocommerce-product-gallery__image img','.woocommerce-product-gallery__image a','.woocommerce-product-gallery img','.product-images img','.product-image-summary .product-image img','img.wp-post-image'] },
});
function sourceFor(id){const s=SOURCES[Number(id)];if(!s)throw Error('Proveedor sin fuente de imagen autorizable');return s;}
function trustedUrl(raw, id, base){
  if(typeof raw!=='string'||!raw.trim()||raw.length>2048||/[\u0000-\u0020\u007f]/.test(raw.trim()))return null;
  try {const u=new URL(raw.trim(),base);if(u.protocol!=='https:'||!sourceFor(id).hosts.includes(u.hostname)||u.username||u.password||u.port)return null;u.hash='';return u;}catch{return null;}
}
function productUrl(raw,id){
  const u=trustedUrl(raw,id);if(!u)return null;
  if(Number(id)===5){if(u.pathname.replace(/\/$/,'')!=='/single-product/product'||u.searchParams.getAll('id').length!==1||!/^[a-z0-9][a-z0-9._-]{0,250}$/i.test(u.searchParams.get('id')||'')||[...u.searchParams.keys()].some(k=>k!=='id'))return null;}
  else if(!/^\/producto\/[^/]+\/?$/.test(u.pathname)||u.search)return null;
  return u.href;
}
function imageUrl(raw,id,base){
  const u=trustedUrl(raw,id,base);if(!u)return null;
  if(/(?:^|[\/_.-])(?:logo|placeholder|no[-_]?image|sin[-_]?imagen|loading|spinner|sprite|favicon|icon|avatar|banner|default)(?:[\/_.-]|$)/i.test(u.pathname)||/\.(?:svg|gif|pdf|js|html?|css|ico)$/i.test(u.pathname))return null;
  // Reject non-image endpoints unless path identifies a known image storage area.
  if(!/\.(?:jpe?g|png|webp|avif)$/i.test(u.pathname)&&!/(?:^|\/)(?:images?|imagenes|fotos|storage|uploads)(?:\/|$)/i.test(u.pathname))return null;
  return u.href;
}
function canonicalProduct(raw,id){const u=productUrl(raw,id);if(!u)return null;const p=new URL(u);return p.pathname.replace(/\/$/,'')+p.search;}
function sameProduct(a,b,id){const aa=canonicalProduct(a,id);return !!aa&&aa===canonicalProduct(b,id);}
// Executed in the provider page: only product galleries or identity-matched structured data.
// Never gather every <img> in the page; related products, logos and banners are not evidence.
function candidatesInPage({selectors,name}){
  const out=[];
  const norm=x=>String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const expected=norm(name);
  const push=x=>{if(typeof x==='string'&&x.trim()&&out.length<100)out.push(x.trim());};
  const largest=x=>String(x||'').split(',').map(s=>s.trim().split(/\s+/)).filter(a=>a[0]).sort((a,b)=>(parseFloat(b[1])||0)-(parseFloat(a[1])||0))[0]?.[0];
  for(const script of document.querySelectorAll('script[type="application/ld+json"]')){
    if((script.textContent||'').length>1000000)continue;
    try{
      const visit=(x,depth=0)=>{if(!x||depth>6||out.length>=100)return;if(Array.isArray(x)){x.slice(0,100).forEach(y=>visit(y,depth+1));return;}if(typeof x!=='object')return;
        const types=Array.isArray(x['@type'])?x['@type']:[x['@type']];
        if(types.some(t=>t==='Product'||t==='https://schema.org/Product')&&expected&&norm(x.name)===expected){
          for(const img of (Array.isArray(x.image)?x.image:[x.image]).slice(0,12))push(typeof img==='object'&&img?img.contentUrl||img.url:img);
        }
        if(x['@graph'])visit(x['@graph'],depth+1);if(x.mainEntity)visit(x.mainEntity,depth+1);
      };visit(JSON.parse(script.textContent));
    }catch{}
  }
  for(const selector of selectors){
    for(const el of [...document.querySelectorAll(selector)].slice(0,20)){
      if(el.closest('.related, .upsells, .cross-sells, .related-products, .product-recommendations, header, footer'))continue;
      const alt=norm(el.alt||el.querySelector?.('img')?.alt);
      if(/esperando (?:la )?imagen|sin imagen|placeholder|imagen no disponible/.test(alt))continue;
      if(el.tagName==='A'){push(el.getAttribute('href'));continue;}
      if(el.naturalWidth>0&&el.naturalWidth<90)continue;
      push(el.getAttribute('data-large_image')||el.getAttribute('data-zoom-image')||largest(el.getAttribute('data-srcset'))||el.getAttribute('data-src')||largest(el.getAttribute('srcset'))||el.currentSrc||el.getAttribute('src'));
    }
  }
  // Fallback only when an image is explicitly identified by the same product name.
  if(expected){for(const el of [...document.querySelectorAll('.product-details-area img')].slice(0,30)){
    if(el.closest('.related, .upsells, .cross-sells, .related-products, .product-recommendations, header, footer')||norm(el.alt)!==expected)continue;
    push(el.getAttribute('data-large_image')||el.getAttribute('data-src')||el.currentSrc||el.getAttribute('src'));
  }}
  const title=norm(document.querySelector('meta[property="og:title"]')?.content);
  if(expected&&(title===expected||title.startsWith(expected+' '))){
    for(const el of document.querySelectorAll('meta[property="og:image"],meta[property="og:image:secure_url"]'))push(el.content);
  }
  return out;
}
function normalizeCandidates(raw,id,base){
  if(!Array.isArray(raw))return [];
  const urls=new Set();for(const value of raw.slice(0,100)){const u=imageUrl(value,id,base);if(u)urls.add(u);if(urls.size>=MAX_IMAGES)break;}return [...urls];
}
async function discover(page,id,expectedUrl,name){
  try{if(!sameProduct(page.url(),expectedUrl,id)||!String(name||'').trim())return [];const raw=await page.evaluate(candidatesInPage,{selectors:sourceFor(id).selectors,name});return normalizeCandidates(raw,id,page.url());}catch{return [];}
}
function publicV4(address){
  if(net.isIP(address)!==4)return false;
  const [a,b,c]=address.split('.').map(Number);
  return a>0&&a<224&&a!==10&&a!==127&&!(a===100&&b>=64&&b<=127)&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&!(a===192&&(b===168||b===0||b===2||b===88&&c===99))&&!(a===198&&(b===18||b===19||b===51&&c===100))&&!(a===203&&b===0&&c===113);
}
async function publicAddress(host, lookup=dns.lookup){
  let timer;try{
    const all=await Promise.race([lookup(host,{all:true,family:4}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('DNS timeout')),4000);})]);
    if(!all.length||all.some(x=>!publicV4(x.address)))throw Error('Destino no publico');return all[0].address;
  }finally{clearTimeout(timer);}
}
async function download(raw,id,{lookup=dns.lookup,request=https.request}={},redirects=0){
  const u=imageUrl(raw,id);if(!u)throw Error('URL de imagen no permitida');
  const url=new URL(u),address=await publicAddress(url.hostname,lookup);
  const response=await new Promise((resolve,reject)=>{
    const signal=AbortSignal.timeout(12000);
    const req=request(url,{method:'GET',agent:false,signal,family:4,lookup:(_hostname,opts,callback)=>{
      if(typeof opts==='function'){callback=opts;opts={};}if(opts?.all)callback(null,[{address,family:4}]);else callback(null,address,4);
    },headers:{'User-Agent':'FinanzasVerdes-Catalogo/1.0',Accept:'image/jpeg,image/png,image/webp,image/avif'}},res=>{
      const status=res.statusCode||0;
      if([301,302,303,307,308].includes(status)){res.destroy();resolve({redirect:res.headers.location});return;}
      if([401,403,429].includes(status)){res.destroy();const e=Error('Acceso restringido por proveedor');e.code='FV_IMAGE_ACCESS_RESTRICTED';reject(e);return;}
      const mime=String(res.headers['content-type']||'').split(';')[0].trim().toLowerCase();
      const length=Number(res.headers['content-length']);
      if(status!==200||!['image/jpeg','image/png','image/webp','image/avif'].includes(mime)||(Number.isFinite(length)&&length>MAX_BYTES)){res.destroy();reject(Error('Imagen no disponible o formato no permitido'));return;}
      const chunks=[];let size=0;
      res.on('data',chunk=>{size+=chunk.length;if(size>MAX_BYTES){res.destroy();req.destroy();reject(Error('Imagen demasiado grande'));}else chunks.push(chunk);});
      res.once('end',()=>resolve({bytes:Buffer.concat(chunks),mime}));res.once('error',reject);res.once('aborted',()=>reject(Error('Descarga incompleta')));
    });req.once('error',reject);req.end();
  });
  if(Object.hasOwn(response,'redirect')){if(redirects>=2)throw Error('Demasiadas redirecciones');const next=imageUrl(response.redirect,id,url.href);if(!next)throw Error('Redireccion no permitida');return download(next,id,{lookup,request},redirects+1);}
  return response;
}
async function rasterize({bytes,mime},sharp=require('sharp')){
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>MAX_BYTES)throw Error('Datos de imagen invalidos');
  const open=()=>sharp(bytes,{limitInputPixels:16_000_000,failOn:'error',animated:false});
  const meta=await open().metadata();const expected={'image/jpeg':'jpeg','image/png':'png','image/webp':'webp','image/avif':'heif'}[mime];
  if(!expected||meta.format!==expected||(meta.pages||1)>1||!meta.width||!meta.height||meta.width<90||meta.height<90||meta.width*meta.height>16_000_000)throw Error('Imagen no comprobable');
  const full=await open().rotate().resize({width:1200,height:1200,fit:'inside',withoutEnlargement:true}).webp({quality:78}).toBuffer();
  const thumb=await open().rotate().resize({width:320,height:320,fit:'inside',withoutEnlargement:true}).webp({quality:70}).toBuffer();
  if(!full.length||full.length>MAX_FULL||!thumb.length||thumb.length>MAX_THUMB)throw Error('Tamano de imagen no permitido');
  return {full,thumb,hash:crypto.createHash('sha256').update(full).digest('hex')};
}
async function permitted(db,id){
  sourceFor(id);
  const r=await db.query(`SELECT EXISTS(SELECT 1 FROM public.catalogo_imagen_fuente f JOIN public.proveedor p ON p.id_proveedor=f.id_proveedor WHERE f.id_proveedor=$1 AND f.autorizado AND p.estado='activo') AS permitido`,[id]);
  return r.rows[0]?.permitido===true;
}
const WRITE_SQL=`INSERT INTO public.catalogo_imagen_externa AS e (id_item,url_producto,urls,miniaturas,imagenes,actualizado_en)
 SELECT i.id_item,i.url_origen,$3::text[],$4::bytea[],$5::bytea[],now()
 FROM public.item_catalogo i JOIN public.catalogo_imagen_fuente f ON f.id_proveedor=i.id_proveedor AND f.autorizado
 JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor AND p.estado='activo'
 WHERE i.id_proveedor=$1 AND i.url_origen=$2 AND i.estado='activo'
 ON CONFLICT (id_item) DO UPDATE SET url_producto=EXCLUDED.url_producto,urls=EXCLUDED.urls,miniaturas=EXCLUDED.miniaturas,imagenes=EXCLUDED.imagenes,actualizado_en=now()
 WHERE (e.url_producto,e.urls,e.miniaturas,e.imagenes) IS DISTINCT FROM (EXCLUDED.url_producto,EXCLUDED.urls,EXCLUDED.miniaturas,EXCLUDED.imagenes)`;
async function saveProduct(db,id,p,{fetch=download,decode=rasterize}={}){
  if(!productUrl(p?.url,id))return {estado:'url_no_compatible',cantidad:0};
  if(!await permitted(db,id))return {estado:'sin_autorizacion',cantidad:0};
  const urls=normalizeCandidates(p.imagenes_origen,id,p.url);
  if(!urls.length)return {estado:'sin_imagen',cantidad:0};
  const files=[],seen=new Set();let failures=0;
  for(const url of urls){try{const b=await decode(await fetch(url,id));if(!seen.has(b.hash)){seen.add(b.hash);files.push({...b,url});}}catch(e){if(e.code==='FV_IMAGE_ACCESS_RESTRICTED')throw e;failures++;}}
  if(!files.length)return {estado:'no_recuperada',cantidad:0};
  // An incomplete refresh must not replace an already usable gallery. An initial partial set is allowed.
  if(failures){const r=await db.query(`SELECT 1 FROM public.catalogo_imagen_externa e JOIN public.item_catalogo i ON i.id_item=e.id_item AND i.url_origen=e.url_producto WHERE i.id_proveedor=$1 AND i.url_origen=$2`,[id,p.url]);if(r.rowCount)return {estado:'anterior_conservada',cantidad:0};}
  const write=await db.query(WRITE_SQL,[id,p.url,files.map(f=>f.url),files.map(f=>f.thumb),files.map(f=>f.full)]);
  if(!write.rowCount){const still=await db.query(`SELECT 1 FROM public.catalogo_imagen_externa e JOIN public.item_catalogo i ON i.id_item=e.id_item AND i.url_origen=e.url_producto JOIN public.catalogo_imagen_fuente f ON f.id_proveedor=i.id_proveedor AND f.autorizado WHERE i.id_proveedor=$1 AND i.url_origen=$2 AND i.estado='activo'`,[id,p.url]);if(!still.rowCount)return {estado:'registro_no_vigente',cantidad:0};}
  return {estado:failures?'parcial':'recuperada',cantidad:files.length};
}
// URL references are a separate mode, initially limited to Comercial Caldas.
// No HTTP image request, image decoder or bytea is used in this path.
function referenceEnabled(id){return Number(id)===6;}
const REFERENCE_WRITE_SQL=`INSERT INTO public.catalogo_imagen_referencia AS r(id_item,url_producto,urls,actualizado_en)
 SELECT i.id_item,i.url_origen,$3::text[],now()
 FROM public.item_catalogo i JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor AND p.estado='activo'
 WHERE i.id_proveedor=$1 AND i.id_proveedor=6 AND i.url_origen=$2 AND i.estado='activo'
 ON CONFLICT (id_item) DO UPDATE SET url_producto=EXCLUDED.url_producto,urls=EXCLUDED.urls,actualizado_en=now()
 WHERE (r.url_producto,r.urls) IS DISTINCT FROM (EXCLUDED.url_producto,EXCLUDED.urls)`;
async function saveReference(db,id,p){
 if(!referenceEnabled(id))return {estado:'fuente_pausada',cantidad:0};
 if(!productUrl(p?.url,id))return {estado:'url_no_compatible',cantidad:0};
 const urls=normalizeCandidates(p.imagenes_origen,id,p.url);
 if(!urls.length)return {estado:'sin_imagen',cantidad:0};
 // Keep every previous valid reference for the same product, up to the existing limit.
 // New verified links take priority; no empty/failed crawl deletes old data.
 const previous=(await db.query(`SELECT r.urls FROM public.catalogo_imagen_referencia r JOIN public.item_catalogo i ON i.id_item=r.id_item AND i.url_origen=r.url_producto WHERE i.id_proveedor=6 AND i.url_origen=$1`,[p.url])).rows[0];
 const merged=normalizeCandidates([...urls,...(Array.isArray(previous?.urls)?previous.urls:[])],id,p.url);
 const w=await db.query(REFERENCE_WRITE_SQL,[id,p.url,merged]);
 if(!w.rowCount){const found=await db.query(`SELECT 1 FROM public.catalogo_imagen_referencia r JOIN public.item_catalogo i ON i.id_item=r.id_item AND i.url_origen=r.url_producto JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor AND p.estado='activo' WHERE i.id_proveedor=6 AND i.url_origen=$1 AND i.estado='activo'`,[p.url]);if(!found.rowCount)return {estado:'registro_no_vigente',cantidad:0};}
 return {estado:w.rowCount?'referencias_guardadas':'sin_cambios',cantidad:merged.length};
}
async function refreshReferences(db,id,products){
 const stats={productos:products.length,con_imagen:0,imagenes:0,sin_imagen:0,errores:0};
 for(const p of products){try{const r=await saveReference(db,id,p);if(r.cantidad){stats.con_imagen++;stats.imagenes+=r.cantidad;}else stats.sin_imagen++;}catch{stats.errores++;}}
 return stats;
}
async function refreshProducts(db,id,products,options){
  const stats={productos:products.length,con_imagen:0,imagenes:0,sin_imagen:0,conservados:0,errores:0,restringido:false};
  for(const p of products){try{const r=await saveProduct(db,id,p,options);if(r.cantidad){stats.con_imagen++;stats.imagenes+=r.cantidad;}else if(r.estado==='anterior_conservada')stats.conservados++;else stats.sin_imagen++;if(['no_recuperada','parcial'].includes(r.estado))stats.errores++;}catch(e){stats.errores++;if(e.code==='FV_IMAGE_ACCESS_RESTRICTED'){stats.restringido=true;break;}}}
  return stats;
}
module.exports={SOURCES,LOCK,MAX_IMAGES,MAX_BYTES,MAX_FULL,MAX_THUMB,sourceFor,trustedUrl,productUrl,imageUrl,sameProduct,candidatesInPage,normalizeCandidates,discover,publicV4,publicAddress,download,rasterize,permitted,WRITE_SQL,saveProduct,refreshProducts,referenceEnabled,REFERENCE_WRITE_SQL,saveReference,refreshReferences};
