'use strict';
const path=require('node:path');
const fs=require('node:fs');
const service=require('../services/catalogos/catalogImages');
const localRoot=path.join(__dirname,'..');
const loopback=new Set(['localhost','127.0.0.1','::1','::ffff:127.0.0.1']);
function config(parsed,env){
 const c={};for(const k of ['DB_HOST','DB_PORT','DB_NAME','DB_USER','DB_PASSWORD']){if(!parsed[k]||Object.hasOwn(env,k)&&env[k]!==parsed[k])throw Error('Configuracion DEMO no comprobada: '+k);c[k]=parsed[k];}
 if(c.DB_NAME!=='finanzas_verdes_demo'||!loopback.has(c.DB_HOST.toLowerCase())||!/^\d+$/.test(c.DB_PORT)||+c.DB_PORT<1||+c.DB_PORT>65535||[parsed.NODE_ENV,env.NODE_ENV].some(x=>String(x).toLowerCase()==='production'))throw Error('Solo DEMO local fuera de produccion.');return c;
}
function connect(Client,c){return new Client({host:c.DB_HOST,port:Number(c.DB_PORT),database:c.DB_NAME,user:c.DB_USER,password:c.DB_PASSWORD,connectionTimeoutMillis:5000,statement_timeout:15000});}
async function identity(c,cfg){const r=(await c.query('SELECT current_database() AS db,host(inet_server_addr()) AS host,inet_server_port() AS port,current_user AS rol')).rows[0];if(r?.db!==cfg.DB_NAME||!loopback.has(r.host)||Number(r.port)!==Number(cfg.DB_PORT)||r.rol!==cfg.DB_USER)throw Error('Conexion efectiva fuera de DEMO local.');}
async function authorize(c,id,enabled,reference){
 const s=service.sourceFor(id),r=(await c.query('SELECT razon_social FROM public.proveedor WHERE id_proveedor=$1',[id])).rows[0];
 if(!r||!s.names.test(r.razon_social)||typeof reference!=='string'||!reference.trim()||reference.length>300)throw Error('Identidad del proveedor o referencia de autorizacion no confirmadas.');
 await c.query(`INSERT INTO public.catalogo_imagen_fuente(id_proveedor,autorizado,referencia) VALUES($1,$2,$3)
 ON CONFLICT(id_proveedor) DO UPDATE SET autorizado=EXCLUDED.autorizado,referencia=EXCLUDED.referencia,actualizado_en=now()`,[id,enabled,reference.trim()]);
}
function normalized(value){return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();}
async function discoverExisting(context,id,product){
 const url=service.productUrl(product.url_origen,id);if(!url)return {urls:[],estado:'url_no_compatible'};
 const page=await context.newPage();try{
   const r=await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
   if(!r||[401,403,429].includes(r.status())){const e=Error('Acceso restringido por proveedor');e.code='FV_IMAGE_ACCESS_RESTRICTED';throw e;}
   if(!r.ok()||!service.sameProduct(url,page.url(),id))return {urls:[],estado:'ficha_no_comprobada'};
   const selector=id===5?'.product-details-area h2':'.product_title';
   await page.waitForSelector(selector,{timeout:12000});
   const name=await page.$eval(selector,e=>e.textContent.trim());
   if(!normalized(name)||normalized(name)!==normalized(product.nombre))return {urls:[],estado:'identidad_producto_diferente'};
   // The SPA can populate the gallery shortly after the product heading.
   let urls=await service.discover(page,id,url,name);
   if(!urls.length){await page.waitForTimeout(1200);urls=await service.discover(page,id,url,name);}
   return {urls,estado:urls.length?'encontrada':'sin_imagen'};
 }finally{await page.close();}
}
function allowImageDiscoveryRequest(req,id){
 const url=service.trustedUrl(req.url(),id);
 if(!url)return false;
 // The SPA reads one public product through this exact JSON POST.
 if(id===5&&req.method()==='POST'&&url.pathname==='/single-product/product'&&!url.search&&
    ['xhr','fetch'].includes(req.resourceType())){
   try{
     const product=service.productUrl(req.frame().url(),id);
     const body=req.postDataJSON();
     return !!product&&Object.keys(body).length===1&&body.id===new URL(product).searchParams.get('id');
   }catch{return false;}
 }
 return ['GET','HEAD'].includes(req.method())&&
 !['image','media','font'].includes(req.resourceType())&&!service.imageUrl(req.url(),id);
}
async function refresh(c,{force=false,copies=false,chromium,checkHost=service.publicAddress,delay=ms=>new Promise(r=>setTimeout(r,ms)),limit=Infinity,sourceIds=[6]}={}){
 const results=[];let browser;
 try{
  for(const id of sourceIds){
   const s=service.sourceFor(id);
   if(copies&&!await service.permitted(c,id)){results.push({proveedor:s.name,estado:'sin_autorizacion_copias'});continue;}
   if(!service.referenceEnabled(id))continue;
   const provider=(await c.query("SELECT razon_social,estado FROM public.proveedor WHERE id_proveedor=$1",[id])).rows[0];
   if(!provider||!s.names.test(provider.razon_social)||provider.estado!=='activo'){results.push({proveedor:s.name,estado:'proveedor_no_verificado'});continue;}
   // Resolve trusted vendor hosts to public addresses before browser navigation.
   try{await checkHost(s.hosts[0]);}catch{results.push({proveedor:s.name,estado:'dns_no_comprobado'});continue;}
   const table=copies?'catalogo_imagen_externa':'catalogo_imagen_referencia';
   const r=await c.query(`SELECT i.id_item,i.nombre,i.url_origen FROM public.item_catalogo i JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor
    WHERE i.id_proveedor=$1 AND i.estado='activo' AND p.estado='activo' AND i.url_origen IS NOT NULL
    AND ($2::boolean OR NOT EXISTS(SELECT 1 FROM public.${table} e WHERE e.id_item=i.id_item AND e.url_producto=i.url_origen)) ORDER BY i.id_item`,[id,force]);
   const rows=r.rows.slice(0,limit),stats={proveedor:s.name,estado:'procesando',pendientes:r.rowCount,procesados:0,con_imagen:0,imagenes:0,sin_imagen:0,conservados:0,errores:0};
   if(!rows.length){stats.estado='sin_pendientes';results.push(stats);continue;}
   browser ||= await (chromium||require('playwright').chromium).launch({headless:true});
   const ctx=await browser.newContext({viewport:{width:1366,height:768},locale:'es-CO',serviceWorkers:'block',acceptDownloads:false});
   // Do not use a personal browser profile, account cookies or app authorization.
   // Restrict requests of the new image-only crawl to the vendor's exact public hosts.
   await ctx.route('**/*',async route=>{if(!allowImageDiscoveryRequest(route.request(),id))return route.abort();return route.continue();});
   try{
    for(const product of rows){
      if(copies&&!await service.permitted(c,id)){stats.estado='autorizacion_retirada';break;}
      stats.procesados++;
      try{
        const found=await discoverExisting(ctx,id,product);
        if(!found.urls.length){stats.sin_imagen++;}else{
          const save=copies?service.saveProduct:service.saveReference;
          const saved=await save(c,id,{url:product.url_origen,imagenes_origen:found.urls});
          if(saved.cantidad){stats.con_imagen++;stats.imagenes+=saved.cantidad;}
          else if(saved.estado==='anterior_conservada')stats.conservados++;else stats.sin_imagen++;
          if(['no_recuperada','parcial'].includes(saved.estado))stats.errores++;
        }
      }catch(e){stats.errores++;if(e.code==='FV_IMAGE_ACCESS_RESTRICTED'){stats.estado='acceso_restringido';break;}}
      console.log(`${s.name}: ${stats.procesados}/${rows.length} revisados; ${stats.con_imagen} con fotografia; ${stats.errores} errores.`);
      await delay(1000);
    }
   }finally{await ctx.close();}
   if(stats.estado==='procesando')stats.estado=stats.errores&&!stats.con_imagen?'sin_resultados_con_errores':'finalizado';results.push(stats);
  }
 }finally{if(browser)await browser.close();}return results;
}
async function run(args){
 const cfg=config(require('dotenv').parse(fs.readFileSync(path.join(localRoot,'.env'))),process.env),{Client}=require('pg');
 if(args[0]==='autorizar'){
   const data=JSON.parse(Buffer.from(fs.readFileSync(0,'utf8').trim(),'base64').toString('utf8'));
   if(!data.user||data.user===cfg.DB_USER||!data.password||!Array.isArray(data.decisions)||data.decisions.some(d=>d.id!==6||typeof d.enabled!=='boolean'))throw Error('Autorizacion administrativa invalida.');
   const adminCfg={...cfg,DB_USER:data.user,DB_PASSWORD:data.password},c=connect(Client,adminCfg);
   try{await c.connect();await identity(c,adminCfg);await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock($1)',[service.LOCK]);for(const d of data.decisions)await authorize(c,d.id,d.enabled,d.reference);await c.query('COMMIT');console.log('Autorizaciones de imagenes registradas para DEMO.');}catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{await c.end().catch(()=>{});}return;
 }
 const c=connect(Client,cfg);try{await c.connect();await identity(c,cfg);if(args[0]==='estado'){
   const {rows}=await c.query(`SELECT p.id_proveedor,p.razon_social,COALESCE(f.autorizado,false) AS autorizado,COUNT(i.id_item)::int AS productos,COUNT(e.id_item)::int AS con_copia_local,COUNT(r.id_item)::int AS con_url_referencia FROM public.proveedor p LEFT JOIN public.catalogo_imagen_fuente f ON f.id_proveedor=p.id_proveedor LEFT JOIN public.item_catalogo i ON i.id_proveedor=p.id_proveedor AND i.estado='activo' AND i.url_origen IS NOT NULL LEFT JOIN public.catalogo_imagen_externa e ON e.id_item=i.id_item AND e.url_producto=i.url_origen LEFT JOIN public.catalogo_imagen_referencia r ON r.id_item=i.id_item AND r.url_producto=i.url_origen WHERE p.id_proveedor IN (5,6) GROUP BY p.id_proveedor,p.razon_social,f.autorizado ORDER BY p.id_proveedor`);console.log(JSON.stringify(rows,null,2));return;
 }
 if(!['recuperar','recuperar-copias'].includes(args[0])||args.slice(1).some(a=>!['--actualizar','--muestra','--caldas','--pipa'].includes(a))||
    (args.includes('--pipa')&&(args.includes('--caldas')||args[0]==='recuperar-copias')))throw Error('Operacion de imagenes no reconocida.');
 if(!(await c.query('SELECT pg_try_advisory_lock($1) AS ok',[service.LOCK])).rows[0]?.ok)throw Error('Ya hay una sincronizacion de catalogo. Intenta despues de finalizarla.');
 try{const active=(await c.query("SELECT 1 FROM public.catalogo_sincronizacion WHERE estado IN ('pendiente','procesando') LIMIT 1")).rowCount;if(active)throw Error('Existe una sincronizacion pendiente o procesando. Finalizala antes de recuperar imagenes.');
 const r=await refresh(c,{sourceIds:args.includes('--pipa')?[5]:[6],force:args.includes('--actualizar'),copies:args[0]==='recuperar-copias',limit:args.includes('--muestra')?3:Infinity});console.log('RESULTADO IMAGENES ('+(args[0]==='recuperar'?'SOLO URL':'COPIAS AUTORIZADAS')+'): '+JSON.stringify(r));
 if(r.some(x=>!['finalizado','sin_pendientes'].includes(x.estado)))throw Error('Recuperacion incompleta; no se eliminaron imagenes previas. Revise el resultado.');
 }finally{await c.query('SELECT pg_advisory_unlock($1)',[service.LOCK]).catch(()=>{});}
 }finally{await c.end().catch(()=>{});}
}
module.exports={config,identity,authorize,normalized,discoverExisting,refresh,allowImageDiscoveryRequest};
if(require.main===module)run(process.argv.slice(2)).catch(e=>{console.error('Imagenes DEMO: '+(e.code?'codigo '+e.code:e.message));process.exitCode=1;});
