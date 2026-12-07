'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../services/catalogos/comercialCaldasCrawler.js'), 'utf8');
const host = 'https://comercialcaldas.com';
const category = host + '/categoria-producto/banos/sanitarios/';
const p1 = host + '/producto/uno/';
const p2 = host + '/producto/dos/';
function load(browser, get = async () => {throw Error('Sin PDF de prueba');}) {
  const sandbox = {module: {exports: {}}, require: name => {
    if (name === 'playwright') return {chromium: {launch: async () => browser}};
    if (name === 'axios') return {get};
    throw Error('Dependencia inesperada: ' + name);
  }, URL, Buffer, console: {log(){},warn(){},error(){}}, setTimeout: fn => fn()};
  vm.runInNewContext(source + '\nmodule.exports.test = {getProductLinksComercialCaldas,linksHtml,linksStoreApi,totalWoo,downloadPdfAsBase64};',sandbox);
  return sandbox.module.exports;
}
function contextFor(html, api = () => {throw Error('API no disponible');}) {
  const seen = [], requested = [];
  return { seen, requested, close: async () => {},
    request: {get: async url => {requested.push(url);return api(new URL(url));}},
    newPage: async () => {
      let url, item;
      return {goto: async u => {url=u;seen.push(u);item=html(u);return {status:()=>item.status||200};},url:()=>url,waitForTimeout:async()=>{},close:async()=>{},
        evaluate: async fn => url.includes('/producto/') ? (String(fn).includes('single_add_to_cart_button') ? true : null) : item.data, $eval: async selector => selector === '.product_title' ? 'Producto' : '$ 100.000,00'};
    }
  };
}
function response(data, total=data.length, pages=1, status=200) {
  return {ok:()=>status===200,status:()=>status,headers:()=>({'content-type':'application/json','x-wp-total':String(total),'x-wp-totalpages':String(pages)}),json:async()=>data,dispose:async()=>{}};
}
const entry = (url, slug='sanitarios') => ({permalink:url,categories:[{slug}]});
test('paginacion HTML sigue los enlaces reales, no paginas fijas', async()=>{
  const c=contextFor(u=>({data:{count:'Mostrando 1-2 de 2 resultados',links:u===category?[p1,p1+'?foo=bar']:[p2],next:u===category?category+'page/2/':null}}));
  const result=await load().test.getProductLinksComercialCaldas(c,category);
  assert.deepEqual(Array.from(result),[p1,p2]);assert.equal(c.requested.length,0);
});
test('HTTP 500 en HTML recupera enlaces por Store API y conserva categoria',async()=>{
  const c=contextFor(()=>({status:500}),u=>{assert.equal(u.searchParams.get('category'),'sanitarios');return response([entry(p1),entry(p2)]);});
  assert.deepEqual(Array.from(await load().test.getProductLinksComercialCaldas(c,category)),[p1,p2]);assert.equal(c.seen.length,3);assert.equal(c.requested.length,1);
});
test('selector incompleto recupera listado paginado de API',async()=>{
  const c=contextFor(()=>({data:{count:'Mostrando 1-12 de 2 resultados',links:[p1],next:null}}),u=>response([entry(u.searchParams.get('page')==='1'?p1:p2)],2,2));
  assert.deepEqual(Array.from(await load().test.getProductLinksComercialCaldas(c,category)),[p1,p2]);assert.equal(c.requested.length,2);
});
test('fuente vacia o incompleta nunca retorna productos parciales',async()=>{
  const c=contextFor(()=>({data:{count:'Mostrando 1-12 de 2 resultados',links:[p1],next:null}}),()=>response([]));
  await assert.rejects(load().test.getProductLinksComercialCaldas(c,category),/Paginación incompleta.*Store API sin catálogo/);
});
test('API que devuelve otra categoria es rechazada',async()=>{
  const c=contextFor(()=>({status:500}),()=>response([entry(p1,'otra')]));
  await assert.rejects(load().test.getProductLinksComercialCaldas(c,category),/fuera de la categoría/);
});
test('403 o 429 no disparan ruta alternativa',async()=>{
  for(const status of [403,429]){const c=contextFor(()=>({status}));await assert.rejects(load().test.getProductLinksComercialCaldas(c,category),new RegExp('HTTP '+status));assert.equal(c.seen.length,1);assert.equal(c.requested.length,0);}
});
test('ambas vias HTTP 500 informan las dos causas',async()=>{
  const c=contextFor(()=>({status:500}),()=>response([],0,0,500));await assert.rejects(load().test.getProductLinksComercialCaldas(c,category),/HTML: HTTP 500.*Store API: HTTP 500/);
});
test('crawler completo no retorna arreglo vacio ni parcial ante fallo y cierra navegador',async()=>{
  const c=contextFor(()=>({status:500}),()=>response([],0,0,500));let closed=false;
  const b={newContext:async()=>c,close:async()=>{closed=true;}};
  await assert.rejects(load(b).extractCatalogComercialCaldas(),/cancelada para proteger el catálogo/);assert.equal(closed,true);
});
test('conteos publicados por WooCommerce en espanol',()=>{
  const f=load().test.totalWoo;assert.equal(f('Mostrando 1–12 de 17 resultados'),17);assert.equal(f('Mostrando los 6 resultados'),6);assert.equal(f('Mostrando un único resultado'),1);assert.equal(f('Error interno'),null);
});
test('extraccion completa conserva el contrato y las cuatro categorias publicadas',async()=>{
  const c=contextFor(u=>{
    if(u.includes('/producto/'))return {data:null};
    const slug=new URL(u).pathname.split('/').filter(Boolean).pop();
    return {data:{count:'Mostrando un único resultado',links:[host+'/producto/'+slug+'/'],next:null}};
  });
  const b={newContext:async()=>c,close:async()=>{}};
  const products=await load(b).extractCatalogComercialCaldas();
  assert.equal(products.length,4);
  assert.deepEqual(c.seen.filter(x=>x.includes('/categoria-producto/')), [
    host+'/categoria-producto/cocinas/griferia-lavaplatos/',
    host+'/categoria-producto/banos/griferia-lavamanos/',
    host+'/categoria-producto/banos/griferia-ducha/',
    host+'/categoria-producto/banos/sanitarios/',
  ]);
  for(const p of products){assert.equal(p.precio,100000);assert.equal(typeof p.url,'string');assert.equal(p.pdfContenido,null);assert.ok(['Grifos','Sanitarios'].includes(p.categoria));}
});
test('error en una categoria posterior impide retornar productos anteriores',async()=>{
  const c=contextFor(u=>{
    if(u.includes('/producto/'))return {data:null};
    if(u.includes('sanitarios'))return {status:500};
    const slug=new URL(u).pathname.split('/').filter(Boolean).pop();
    return {data:{count:'Mostrando un único resultado',links:[host+'/producto/'+slug+'/'],next:null}};
  });
  await assert.rejects(load({newContext:async()=>c,close:async()=>{}}).extractCatalogComercialCaldas(),/cancelada.*sanitarios/);
  assert.ok(c.seen.some(x=>x.includes('/producto/')));
});

test('reproduce los 60 productos publicados en la prueba del 2 de diciembre sin visitar la ruta obsoleta', async()=>{
  const counts = {'griferia-lavaplatos':6,'griferia-lavamanos':17,'griferia-ducha':14,'sanitarios':23};
  const c=contextFor(u=>{
    if(u.includes('/producto/')) return {data:null};
    const slug=new URL(u).pathname.split('/').filter(Boolean).pop();
    assert.ok(Object.hasOwn(counts,slug),'Categoria fuera de la configuracion vigente: '+slug);
    return {data:{count:`Mostrando los ${counts[slug]} resultados`,links:Array.from({length:counts[slug]},(_,i)=>host+'/producto/'+slug+'-'+(i+1)+'/'),next:null}};
  });
  const products=await load({newContext:async()=>c,close:async()=>{}}).extractCatalogComercialCaldas();
  assert.equal(products.length,60);
  assert.equal(products.filter(p=>p.categoria==='Grifos').length,37);
  assert.equal(products.filter(p=>p.categoria==='Sanitarios').length,23);
  assert.equal(c.requested.length,0);
});
test('PDF timeout seguido de HTTP 503 y exito: reintentos acotados',async()=>{
  let n=0;const waits=[];
  const f=load(null,async()=>{n++;if(n===1)throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'});if(n===2)throw Object.assign(Error('503'),{response:{status:503}});return{data:Buffer.from('%PDF-1.7\nfixture')};}).test.downloadPdfAsBase64;
  const r=await f(host+'/wp-content/prueba.pdf',{esperar:async ms=>waits.push(ms)});
  assert.equal(r.estado,'descargado');assert.equal(n,3);assert.deepEqual(waits,[3000,6000]);assert.ok(r.contenido);
});
test('PDF 404 no se reintenta; timeout persistente se distingue de ausencia',async()=>{
  let n=0;const f=load(null,async()=>{n++;throw Object.assign(Error('404'),{response:{status:404}});}).test.downloadPdfAsBase64;
  assert.equal((await f(host+'/a.pdf')).estado,'no_encontrado');assert.equal(n,1);
  n=0;const g=load(null,async()=>{n++;throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'});}).test.downloadPdfAsBase64;
  assert.equal((await g(host+'/a.pdf',{esperar:async()=>{}})).estado,'error_temporal');assert.equal(n,3);
});
test('PDF HTML, 403 y URL externa nunca se aceptan como ficha',async()=>{
  let n=0;const f=load(null,async()=>{n++;return{data:Buffer.from('<!DOCTYPE html>')};}).test.downloadPdfAsBase64;
  assert.equal((await f(host+'/a.pdf')).estado,'error_descarga');assert.equal((await f('https://otro.example/a.pdf')).estado,'error_descarga');assert.equal(n,1);
  n=0;const g=load(null,async()=>{n++;throw Object.assign(Error('403'),{response:{status:403}});}).test.downloadPdfAsBase64;
  assert.equal((await g(host+'/a.pdf')).estado,'error_descarga');assert.equal(n,1);
});
