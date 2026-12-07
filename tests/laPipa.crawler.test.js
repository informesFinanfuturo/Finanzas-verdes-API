'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const code = fs.readFileSync(path.join(__dirname,'../services/catalogos/laPipaCrawler.js'),'utf8');
const url = 'https://lapipa.com/single-product/product?id=nevera-mabe-prueba';
function mock({links=[url], outcome=()=>({}), recoverWait=false}={}) {
  let attempts=0, waited=0, closed=0, opened=0;
  const chromium={launch:async()=>{opened++;return {close:async()=>{closed++;},newPage:async()=>{
    let current, d={}, isReady=false;
    return {
      goto:async u=>{current=u; if (!u.includes('/productos?')){attempts++;d=outcome(attempts,u)||{};}const status=d.status??200;return {ok:()=>status>=200&&status<300,status:()=>status};},
      waitForSelector:async()=>{},
      waitForFunction:async(fn,arg,opts)=>{assert.equal(opts.timeout,15000);waited++;if(recoverWait){isReady=true;return {dispose:async()=>{}};}const e=Error('mock timeout');e.name='TimeoutError';throw e;},
      $eval:async s=>{if(s==='.product-details-area h2')return isReady?'Nevera de prueba':Object.hasOwn(d,'nombre')?d.nombre:'Nevera de prueba';if(s==='.current-price')return isReady?'$ 1.200.000':Object.hasOwn(d,'precio')?d.precio:'$ 1.200.000';if(s==='.old-price')return null;if(s==='.alert-warning')return d.agotado??false;return 'Descripcion de prueba';},
      $$eval:async s=>s==='article.list-product a.thumbnail'?(typeof links==='function'?links(current):links):['Especificaciones','Potencia: 100 W']
    };}};}};
  const m={exports:{}};new Function('require','module','exports','setTimeout',code)(n=>{assert.equal(n,'playwright');return {chromium};},m,m.exports,fn=>{fn();});
  const events=[];return {run:()=>m.exports.extractCatalogLaPipa({onEvent:async(...a)=>events.push(a)}),events,stats:()=>({attempts,waited,opened,closed})};
}
test('catalogo normal preserva URL completa, precio, disponibilidad y especificaciones',async()=>{const a=mock();const p=await a.run();assert.equal(p.length,3);assert.equal(p[0].url,url);assert.equal(p[0].precio,1200000);assert.equal(p[0].disponible,true);assert.equal(p[0].especificaciones.Potencia,'100 W');assert.equal(a.events.length,3);assert.equal(a.stats().opened,a.stats().closed);});
test('datos tardios se leen sin repetir la navegacion',async()=>{const a=mock({outcome:()=>({nombre:'',precio:null}),recoverWait:true});const p=await a.run();assert.equal(p.length,3);assert.equal(a.stats().attempts,3);assert.equal(a.stats().waited,3);assert.equal(p[0].precio,1200000);});
test('precio ausente temporal se recupera con nuevo intento y se registra id',async()=>{const a=mock({outcome:n=>n===1?{precio:null}:{}});assert.equal((await a.run()).length,3);assert.equal(a.stats().attempts,4);assert.ok(a.events.some(x=>x[2].includes('precio. Se reintentara')&&x[3].producto_id==='nevera-mabe-prueba'));assert.ok(a.events.some(x=>x[2].includes('datos recuperados en intento 2')));assert.equal(a.events.every(x=>x[0]==='INFO'),true);});
test('HTTP 500 temporal se recupera sin cambiar el producto',async()=>{const a=mock({outcome:n=>n===1?{status:500}:{}});assert.equal((await a.run())[0].url,url);assert.ok(a.events.some(x=>x[2].includes('HTTP 500')));});
test('categoria sin ningun precio comprobable detiene el proveedor y registra el id',async()=>{const a=mock({outcome:()=>({precio:'Consultar precio'})});await assert.rejects(a.run(),/Categoria Neveras sin productos comprobables/);assert.equal(a.stats().attempts,3);assert.ok(a.events.some(x=>x[0]==='WARN'&&x[3].producto_id==='nevera-mabe-prueba'&&x[3].omitido===true));assert.equal(a.stats().opened,a.stats().closed);});
test('nombre y precio permanentemente ausentes no se convierten a datos inventados',async()=>{const a=mock({outcome:()=>({nombre:null,precio:null})});await assert.rejects(a.run(),/nombre y precio/);assert.equal(a.stats().attempts,3);});
test('404 definitivo no consume reintentos',async()=>{const a=mock({outcome:()=>({status:404})});await assert.rejects(a.run(),/HTTP 404/);assert.equal(a.stats().attempts,1);});
test('enlace generico sin identificador no se navega ni se omite silenciosamente',async()=>{const a=mock({links:[url,'https://lapipa.com/single-product/product']});await assert.rejects(a.run(),/sin identificador publico/);assert.equal(a.stats().attempts,0);});
test('URL de otro host se rechaza antes de navegar',async()=>{const a=mock({links:['https://example.invalid/single-product/product?id=prueba']});await assert.rejects(a.run(),/fuera de La Pipa/);assert.equal(a.stats().attempts,0);});
test('categoria vacia mantiene la proteccion',async()=>{const a=mock({links:[]});await assert.rejects(a.run(),/sin productos comprobables/);assert.equal(a.stats().attempts,0);});
test('una ficha sin precio se omite y las tres categorias conservan productos validos',async()=>{const a=mock({links:[url,url+'-2'],outcome:(n,u)=>u.endsWith('-2')?{precio:null}:{}});const p=await a.run();assert.equal(p.length,3);assert.ok(p.every(x=>x.url===url&&x.precio===1200000));assert.equal(a.stats().attempts,12);const warnings=a.events.filter(x=>x[0]==='WARN');assert.equal(warnings.length,3);assert.ok(warnings.every(x=>x[3].producto_id==='nevera-mabe-prueba-2'&&x[3].motivo==='precio_no_comprobable'));assert.equal(a.stats().opened,a.stats().closed);});
test('una ficha sin nombre aunque existan otras validas sigue cancelando',async()=>{const a=mock({links:[url,url+'-2'],outcome:(n,u)=>u.endsWith('-2')?{nombre:null}:{}});await assert.rejects(a.run(),/Datos comerciales no comprobables: nombre/);assert.equal(a.stats().attempts,4);});
test('HTTP 500 persistente no se confunde con una ficha sin precio',async()=>{const a=mock({links:[url,url+'-2'],outcome:(n,u)=>u.endsWith('-2')?{status:500}:{}});await assert.rejects(a.run(),/HTTP 500/);assert.equal(a.stats().attempts,4);assert.equal(a.events.filter(x=>x[0]==='WARN').length,0);});
test('agotado con precio verificable conserva disponibilidad false',async()=>{const a=mock({outcome:()=>({agotado:true})});assert.equal((await a.run())[0].disponible,false);});

const tvUrl = id => 'https://lapipa.com/single-product/product?id='+id;
const accessoryIds = [
  'soporte-de-televisor-kalley-fija-de-13-a-32-pulgadas',
  'soporte-de-pared-home-design-hdl-117b-2-para-tv-de-14-a-55-pulgadas',
  'soporte-para-tv-de-pared-movil',
  'soporte-tv-sayer-hd602b-fijo-26-63-pulgadas',
  'soporte-tv-sayer-4080-fijo-40-80-pulgadas',
  'soporte-tv-sayer-p5-movil-32-65-pulgadas',
  'proyector-samsung-smart-the-freestyle-2da-generacion-sp-lff3claxxzl-blanco'
];
const isTvCategory = u => new URL(u).searchParams.get('subcategoria')==='TELEVISORES';
const tvValid = tvUrl('televisor-challenger-43-pulgadas-con-soporte');

test('excluye exactamente los siete accesorios identificados antes de navegar y conserva los televisores',async()=>{
  const seen=[];
  const a=mock({links:u=>isTvCategory(u)?[tvValid,...accessoryIds.map(tvUrl)]:[url],outcome:(n,u)=>{seen.push(u);return {};}});
  const products=await a.run();
  assert.equal(products.length,3);
  assert.deepEqual(products.filter(p=>p.categoria==='Televisores').map(p=>p.url),[tvValid]);
  assert.ok(accessoryIds.every(id=>!seen.includes(tvUrl(id))));
  const excluded=a.events.filter(e=>e[3].excluido===true);
  assert.equal(excluded.length,7);
  assert.deepEqual(excluded.map(e=>e[3].producto_id),accessoryIds);
  assert.ok(excluded.every(e=>e[0]==='INFO' && e[1]==='EXTRACCION' && !e[3].omitido));
  assert.equal(excluded.filter(e=>e[3].motivo==='soporte_tv').length,6);
  assert.equal(excluded.filter(e=>e[3].motivo==='proyector').length,1);
  assert.equal(a.stats().opened,a.stats().closed);
});
test('una categoria de televisores que solo contiene accesorios sigue siendo una extraccion fallida',async()=>{
  const a=mock({links:u=>isTvCategory(u)?accessoryIds.map(tvUrl):[url]});
  await assert.rejects(a.run(),/Categoria Televisores sin productos comprobables.*7 excluidos por categoria/);
  assert.equal(a.stats().attempts,1);
  assert.equal(a.stats().opened,a.stats().closed);
});
test('el filtro es exclusivo de la categoria televisores y no altera otras categorias',async()=>{
  const link=tvUrl('soporte-prueba');
  const a=mock({links:u=>isTvCategory(u)?[tvValid]:[link]});
  const products=await a.run();
  assert.equal(products.filter(p=>p.url===link).length,2);
  assert.equal(a.events.filter(e=>e[3].excluido).length,0);
});
test('reproduce el escenario de 60 enlaces: 52 validos, siete exclusiones y una omision por precio',async()=>{
  const fridges=Array.from({length:24},(_,i)=>tvUrl('nevera-prueba-'+i));
  const missing=tvUrl('nevera-mabe-no-frost-313-litros-brutos-rma313fxcc-black-steel');
  const tvs=Array.from({length:22},(_,i)=>tvUrl('televisor-prueba-'+i));
  const fans=Array.from({length:6},(_,i)=>tvUrl('ventilador-prueba-'+i));
  const a=mock({links:u=>isTvCategory(u)?[...tvs,...accessoryIds.map(tvUrl)]:new URL(u).searchParams.get('linea')==='NEVERAS'?[...fridges,missing]:fans,outcome:(n,u)=>u===missing?{precio:null}:{}});
  const products=await a.run();
  assert.equal(products.length,52);
  assert.deepEqual(['Neveras','Televisores','Ventiladores'].map(c=>products.filter(p=>p.categoria===c).length),[24,22,6]);
  assert.equal(a.events.filter(e=>e[3].excluido).length,7);
  const warns=a.events.filter(e=>e[0]==='WARN');
  assert.equal(warns.length,1);
  assert.equal(warns[0][3].motivo,'precio_no_comprobable');
  assert.equal(warns[0][3].omitido,true);
  assert.equal(a.stats().attempts,55);
  assert.equal(a.stats().opened,a.stats().closed);
});
