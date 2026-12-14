'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const s=require('../services/catalogos/catalogImages'),cli=require('../scripts/catalogo-imagenes-demo');
const p='https://comercialcaldas.com/producto/nevera/',u='https://comercialcaldas.com/wp-content/uploads/nevera.jpg',v='https://comercialcaldas.com/wp-content/uploads/lado.jpg';
const result=rows=>({rows,rowCount:rows.length}),fixture=Buffer.from('RIFF0000WEBPfixture');
const f=path.join(__dirname,'../controllers/catalogo.imagenes.controller.js'),m={exports:{}};
new Function('require','module','exports','__dirname',fs.readFileSync(f,'utf8'))(n=>n==='../db'?{}:require(require('node:module').createRequire(f).resolve(n)),m,m.exports,path.dirname(f));
const controller=m.exports;
const req=(params={},user={id_usuario:7,nombre_rol:'asesor'})=>({params:{id:'12',...params},user});
const resp=()=>({code:200,headers:{},set(k,v){Object.assign(this.headers,typeof k==='object'?k:{[k]:v});return this;},sendStatus(n){this.code=n;return this;},json(b){this.body=b;return this;},send(b){this.body=b;return this;}});
const validRow={id_proveedor:6,nombre:'Nevera',proveedor:'Comercial Caldas',url_origen:p,urls_referencia:[u,v,'https://evil.invalid/a.jpg']};
test('modo URL admite ambos proveedores',()=>{for(const id of [5,6])assert.equal(s.referenceEnabled(id),true);for(const id of [7,null,undefined])assert.equal(s.referenceEnabled(id),false);});
test('URL-only guarda cadenas validas y deduplicadas, sin bytea ni descarga',async()=>{const calls=[];const db={query:async(sql,args)=>{calls.push({sql,args});if(sql.startsWith('SELECT r.urls'))return result([]);assert.equal(sql,s.REFERENCE_WRITE_SQL);return result([{}]);}};const r=await s.saveReference(db,6,{url:p,imagenes_origen:[u,u+'#x','https://evil.invalid/a.jpg','/wp-content/uploads/logo.png',v]});assert.equal(r.cantidad,2);assert.deepEqual(calls[1].args,[6,p,[u,v]]);assert.doesNotMatch(calls.map(x=>x.sql).join(' '),/catalogo_imagen_fuente|catalogo_imagen_externa|bytea|UPDATE public\.item_catalogo|DELETE FROM/i);});
test('no borra anteriores cuando no encuentra imagenes y conserva enlaces previos',async()=>{const db={query:async()=>assert.fail('no escribir')};assert.equal((await s.saveReference(db,6,{url:p,imagenes_origen:[]})).estado,'sin_imagen');let args;const r=await s.saveReference({query:async(sql,a)=>sql.startsWith('SELECT r.urls')?result([{urls:[v,'https://evil.invalid/b.jpg']}]) : (args=a,result([{}]))},6,{url:p,imagenes_origen:[u]});assert.equal(r.cantidad,2);assert.deepEqual(args,[6,p,[u,v]]);});
test('producto eliminado o URL cambiada no crea referencia',async()=>{let count=0;const r=await s.saveReference({query:async()=>{count++;return result([]);}},6,{url:p,imagenes_origen:[u]});assert.equal(r.estado,'registro_no_vigente');assert.equal(count,3);assert.match(s.REFERENCE_WRITE_SQL,/i\.estado='activo'/);assert.match(s.REFERENCE_WRITE_SQL,/i\.id_proveedor=\$1/);});
test('repetir URL existente se informa sin cambios',async()=>{const r=await s.saveReference({query:async(sql)=>sql.startsWith('SELECT r.urls')?result([{urls:[u]}]):sql===s.REFERENCE_WRITE_SQL?result([]):result([{}])},6,{url:p,imagenes_origen:[u]});assert.deepEqual(r,{estado:'sin_cambios',cantidad:1});});
test('galeria combina manuales, copias autorizadas y referencias sin duplicarlas',async()=>{const h=controller.createHandlers({db:{query:async sql=>sql===controller.ITEM_SQL?result([{...validRow,urls:[u]}]):result([{id_archivo:8,nombre_fisico:'manual.jpg'}])}});const r=resp();await h.list(req(),r);assert.deepEqual(r.body.fotografias.map(f=>[f.tipo,f.url_origen]),[['manual',undefined],['externa',u],['referencia',v]]);assert.equal(r.headers['Cache-Control'],'private, no-store');});
test('portada sin copia devuelve URL JSON y no redirecciona ni descarga',async()=>{const h=controller.createHandlers({db:{query:async sql=>sql===controller.ITEM_SQL?result([validRow]):result([])}});const r=resp();await h.cover(req(),r);assert.deepEqual(r.body,{tipo:'referencia',url_origen:u,urls:[u,v]});assert.equal(r.headers['Cache-Control'],'private, no-store');});
test('portada manual sigue teniendo prioridad',async()=>{const h=controller.createHandlers({db:{query:async sql=>sql===controller.ITEM_SQL?result([validRow]):result([{nombre_fisico:'foto.png'}])},renderManual:async()=>fixture});const r=resp();await h.cover(req(),r);assert.equal(r.body,fixture);assert.equal(r.headers['Content-Type'],'image/webp');});
test('no retorna referencias de La Pipa o dominios falsos',()=>{assert.deepEqual(controller.references({...validRow,url_origen:'https://lapipa.com/single-product/product?id=a'}),[]);assert.deepEqual(controller.references({...validRow,urls_referencia:['https://evil.invalid/a.jpg','https://comercialcaldas.com/a.svg']}),[]);});
test('producto invisible y solicitud directa de referencia no revelan URL',async()=>{let calls=0;const h=controller.createHandlers({db:{query:async()=>{calls++;return result([]);}}});const r=resp();await h.cover(req(),r);assert.equal(r.code,404);assert.equal(calls,1);const r2=resp();await h.photo(req({tipo:'referencia',foto:'1'}),r2);assert.equal(r2.code,400);assert.equal(calls,1);});
test('crawler de enlaces comprueba identidad y no acepta otro producto',async()=>{let close=0;const page={goto:async()=>({ok:()=>true,status:()=>200}),url:()=>p,waitForSelector:async()=>{},$eval:async()=> 'Otra nevera',evaluate:async()=>assert.fail('sin identidad'),close:async()=>{close++;}};const r=await cli.discoverExisting({newPage:async()=>page},6,{url_origen:p,nombre:'Nevera'});assert.equal(r.estado,'identidad_producto_diferente');assert.equal(close,1);});
test('crawler de enlaces se detiene ante 403 o 429',async()=>{for(const status of [403,429]){const page={goto:async()=>({status:()=>status}),close:async()=>{}};await assert.rejects(cli.discoverExisting({newPage:async()=>page},6,{url_origen:p,nombre:'Nevera'}),{code:'FV_IMAGE_ACCESS_RESTRICTED'});}});
test('sync programado y manual incluyen La Pipa y Comercial Caldas',()=>{const code=fs.readFileSync(path.join(__dirname,'../services/catalogos/syncExecutionLogger.js'),'utf8'),mod={exports:{}};new Function('require','module','exports',code)(n=>({'../../db':{},'./laPipaCrawler':{},'./comercialCaldasCrawler':{}}[n]),mod,mod.exports);assert.deepEqual(mod.exports.ACTIVE_SOURCES.map(x=>x.id),[5,6]);assert.deepEqual(mod.exports.SOURCES.map(x=>x.id),[5,6]);assert.match(code,/sources=ACTIVE_SOURCES/);assert.match(code,/includeImages\s*=\s*includeReferences\s*\|\|\s*includeCopies/);});
test('ruta heredada tampoco ejecuta La Pipa',async()=>{await assert.rejects(require('../services/catalogos/catalogAggregator').extractAllCatalogs(),/pausado/);});
test('recuperacion URL bloquea solicitudes de imagen, multimedia y dominios no permitidos',()=>{
 const req=(url,method='GET',resourceType='document')=>({url:()=>url,method:()=>method,resourceType:()=>resourceType});
 assert.equal(cli.allowImageDiscoveryRequest(req(p),6),true);
 for(const r of [req(u,'GET','image'),req(u,'GET','xhr'),req(p,'POST'),req(p,'GET','media'),req('https://evil.invalid/'),req('https://lapipa.com/a')])assert.equal(cli.allowImageDiscoveryRequest(r,6),false);
});
test('recuperacion de existentes opera solo en Caldas, sin consulta de autorizaciones ni descarga',async()=>{
 const calls=[];const db={query:async(sql,args)=>{calls.push({sql,args});if(sql.includes('SELECT razon_social,estado'))return result([{razon_social:'Comercial Caldas',estado:'activo'}]);if(sql.includes('SELECT i.id_item,i.nombre'))return result([{id_item:12,nombre:'Nevera',url_origen:p}]);if(sql.startsWith('SELECT r.urls'))return result([]);if(sql===s.REFERENCE_WRITE_SQL)return result([{}]);assert.fail(sql);}};
 let closed=0;const page={goto:async()=>({status:()=>200,ok:()=>true}),url:()=>p,waitForSelector:async()=>{},$eval:async()=> 'Nevera',evaluate:async()=>[u],close:async()=>{}};
 const chromium={launch:async()=>({newContext:async()=>({route:async()=>{},newPage:async()=>page,close:async()=>{}}),close:async()=>{closed++;}})};
 const r=await cli.refresh(db,{chromium,checkHost:async host=>assert.equal(host,'comercialcaldas.com'),delay:async()=>{}});
 assert.equal(r.length,1);assert.equal(r[0].con_imagen,1);assert.equal(closed,1);assert.deepEqual(calls.at(-1).args,[6,p,[u]]);
});

test('La Pipa solo permite el POST de consulta del producto actual',()=>{
 const endpoint='https://lapipa.com/single-product/product';
 const request={url:()=>endpoint,method:()=>'POST',resourceType:()=>'xhr',
   frame:()=>({url:()=>endpoint+'?id=nevera'}),postDataJSON:()=>({id:'nevera'})};
 assert.equal(cli.allowImageDiscoveryRequest(request,5),true);
 assert.equal(cli.allowImageDiscoveryRequest({...request,postDataJSON:()=>({id:'otro'})},5),false);
 assert.equal(cli.allowImageDiscoveryRequest({...request,postDataJSON:()=>({id:'nevera',extra:true})},5),false);
 assert.equal(cli.allowImageDiscoveryRequest({...request,url:()=>endpoint+'?id=nevera'},5),false);
});
