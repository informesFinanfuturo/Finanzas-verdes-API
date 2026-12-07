'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
function load(p,requires){const m={exports:{}};new Function('require','module','exports',read(p))(name=>{if(Object.hasOwn(requires,name))return requires[name];throw Error('Dependencia inesperada: '+name);},m,m.exports);return m.exports;}
const engine=load('services/catalogos/syncExecutionLogger.js',{'../../db':{},'./laPipaCrawler':{},'./comercialCaldasCrawler':{}});
const pipa={...engine.SOURCES[0],extraer:async()=>[prod('lapipa.com','pipa')]};
const caldas={...engine.SOURCES[1],extraer:async()=>[prod('comercialcaldas.com','caldas',{pdfContenido:'fixture',pdfEstado:'descargado'})],procesar:async ps=>new Map(ps.map(p=>[p.url,{caudal:6}]))};
const prod=(host,name,extra={})=>({url:`https://${host}/producto/${name}/`,nombre:name,categoria:'Prueba',precio:100,disponible:true,especificaciones:{marca:'Fixture'},...extra});
const result=rows=>({rowCount:rows.length,rows});
function mockDb(initial={}){
 const state={runs:[{id_sincronizacion:'15',estado:'completada',reporte:{historico:true}},...(initial.runs||[])],items:new Map(initial.items||[]),logs:[],queries:[],providers:new Map([[5,{razon_social:'Almacenes La Pipa',estado:'activo'}],[6,{razon_social:'COMERCIAL CALDAS S.A.',estado:'activo'}]]),owner:null};
 let nextId=16,connections=0;
 const db={connect:async()=>{const owner=++connections;let snapshot=null;
 return {release(){if(state.owner===owner)state.owner=null;},query:async(sql,args=[])=>{
  state.queries.push({sql,args});
  if(sql==='BEGIN'){snapshot=structuredClone({runs:state.runs,items:state.items,logs:state.logs});return result([]);}
  if(sql==='COMMIT'){snapshot=null;return result([]);}
  if(sql==='ROLLBACK'){if(snapshot)Object.assign(state,snapshot);snapshot=null;return result([]);}
  if(sql.includes('pg_try_advisory_lock')){if(state.owner===null)state.owner=owner;return result([{ok:state.owner===owner}]);}
  if(sql.includes('pg_advisory_unlock')){state.owner=null;return result([{ok:true}]);}
  if(sql.startsWith('SELECT * FROM public.catalogo_sincronizacion'))return result(state.runs.filter(r=>['pendiente','procesando'].includes(r.estado)).slice(-1));
  if(sql.startsWith('INSERT INTO public.catalogo_sincronizacion_log')){state.logs.push({id:args[0],nivel:args[1],proveedor:args[2],etapa:args[3],mensaje:args[4],detalle:JSON.parse(args[5])});return result([]);}
  if(sql.startsWith('INSERT INTO public.catalogo_sincronizacion ')){const r={id_sincronizacion:String(nextId++),origen:args[0],estado:'procesando',solicitado_por:args[1],inicio:args[2],reporte:JSON.parse(args[3])};state.runs.push(r);return result([structuredClone(r)]);}
  if(sql.startsWith('UPDATE public.catalogo_sincronizacion')){const r=state.runs.find(x=>x.id_sincronizacion===args[0]);assert.ok(r);if(sql.includes("SET estado='fallida'")){r.estado='fallida';r.reporte=JSON.parse(args[1]);}else if(sql.includes('SET estado=$2')){r.estado=args[1];r.reporte=JSON.parse(args[3]);r.error=args[4];}else r.reporte=JSON.parse(args[1]);return result([]);}
  if(sql.startsWith('SELECT id_proveedor,razon_social'))return result(state.providers.has(args[0])?[state.providers.get(args[0])]:[]);
  if(sql.startsWith('SELECT id_item,id_proveedor,estado')||sql.startsWith('SELECT id_proveedor FROM public.item_catalogo'))return result(state.items.has(args[0])?[state.items.get(args[0])]:[]);
  if(sql.startsWith('INSERT INTO public.item_catalogo AS i')){
   assert.match(sql,/COALESCE\(EXCLUDED.descripcion,i.descripcion\)/);assert.match(sql,/WHEN EXCLUDED.especificaciones IS NULL THEN i.especificaciones::jsonb/);assert.match(sql,/VALUES \(\$1,\$2,\$3,\$4,\$5/);assert.doesNotMatch(sql,/::json(?!b)/);assert.match(sql,/i.especificaciones::jsonb \|\| EXCLUDED.especificaciones::jsonb/);assert.match(sql,/WHERE i.id_proveedor=EXCLUDED.id_proveedor AND i.estado='activo'/);
   if(initial.failUrl===args[7])throw Error('Fallo de escritura simulado');
   const [tipo,nombre,desc,sp,precio,disponible,proveedor,url]=args;const before=state.items.get(url);const incoming=sp?JSON.parse(sp):null;
   const next={id_item:before?.id_item||state.items.size+1,id_proveedor:proveedor,estado:'activo',tipo_item:before?.tipo_item||tipo,nombre,descripcion:desc??before?.descripcion??null,especificaciones:incoming?(before?.nombre===nombre&&before?.especificaciones?{...before.especificaciones,...incoming}:incoming):before?.especificaciones??null,precio,disponible};
   if(before&&JSON.stringify(before)===JSON.stringify(next))return result([]);
   state.items.set(url,next);return result([{id_item:next.id_item}]);
  }
  throw Error('SQL no simulado: '+sql);
 }};}};return {db,state};
}
const run=async(db,sources=[pipa,caldas])=>{const r=await engine.crearSincronizador({db,sources}).iniciarSincronizacion({origen:'manual',usuario:7});assert.equal(r.aceptada,true);return r.fin;};
test('sincronizacion de ambas fuentes registra resultado y conserva historico',async()=>{const {db,state}=mockDb();const r=await run(db);assert.equal(r.estado,'completada');assert.equal(r.resumen.creados,2);assert.equal(r.resumen.desactivados,0);assert.equal(state.runs[0].reporte.historico,true);assert.equal(state.runs.at(-1).estado,'completada');assert.ok(state.logs.some(x=>x.etapa==='FIN'));assert.equal(state.owner,null);});
test('fuente vacia no escribe ni desactiva; la otra puede completar',async()=>{const {db,state}=mockDb();const r=await run(db,[{...pipa,extraer:async()=>[]},caldas]);assert.equal(r.estado,'completada_con_errores');assert.equal(r.proveedores[0].estado,'fallida');assert.equal(r.resumen.creados,1);assert.ok(!state.items.has('https://lapipa.com/producto/pipa/'));assert.equal(r.resumen.desactivados,0);});
test('ambas fuentes fallidas generan estado final fallida',async()=>{const {db,state}=mockDb();const r=await run(db,[{...pipa,extraer:async()=>{throw Error('HTTP 500');}},{...caldas,extraer:async()=>[]}]);assert.equal(r.estado,'fallida');assert.equal(state.items.size,0);assert.equal(state.logs.filter(x=>x.nivel==='ERROR').length,3);});
test('producto sin PDF no borra especificaciones ni descripcion, ni desactiva ausentes',async()=>{const a=prod('comercialcaldas.com','caldas',{pdfContenido:null,pdfEstado:'error_temporal'}),old={id_item:3,id_proveedor:6,estado:'activo',tipo_item:'Prueba',nombre:a.nombre,descripcion:'Anterior',especificaciones:{caudal:6},precio:80,disponible:true};const absent={...old,id_item:4,nombre:'Orinal'};const {db,state}=mockDb({items:[[a.url,old],['https://comercialcaldas.com/producto/orinal/',absent]]});const r=await run(db,[{...caldas,extraer:async()=>[a],procesar:async()=>{throw Error('No debe invocarse');}}]);assert.equal(r.estado,'completada_con_errores');assert.equal(r.proveedores[0].estado,'parcial');assert.equal(state.items.get(a.url).especificaciones.caudal,6);assert.equal(state.items.get(a.url).descripcion,'Anterior');assert.equal(state.items.get(a.url).precio,100);assert.equal(state.items.get('https://comercialcaldas.com/producto/orinal/').disponible,true);assert.equal(r.resumen.actualizados,1);});
test('ficha parcial conserva campos anteriores y descarta nuevos nulos',async()=>{const a=prod('comercialcaldas.com','caldas',{pdfContenido:'fixture',pdfEstado:'descargado'});const old={id_item:3,id_proveedor:6,estado:'activo',tipo_item:'Prueba',nombre:a.nombre,descripcion:'Anterior',especificaciones:{caudal:6,marca:'Demo'},precio:80,disponible:true};const {db,state}=mockDb({items:[[a.url,old]]});await run(db,[{...caldas,extraer:async()=>[a],procesar:async()=>new Map([[a.url,{caudal:null,material:'acero'}]])}]);assert.deepEqual(state.items.get(a.url).especificaciones,{caudal:6,marca:'Demo',material:'acero'});});
test('Power Automate incompleto impide toda escritura del proveedor',async()=>{const a=prod('comercialcaldas.com','caldas',{pdfContenido:'fixture'});const {db,state}=mockDb();const r=await run(db,[{...caldas,extraer:async()=>[a],procesar:async()=>new Map()}]);assert.equal(r.estado,'fallida');assert.equal(state.items.size,0);});
test('rollback de proveedor ante error de escritura; otro proveedor independiente',async()=>{const a=prod('lapipa.com','uno'),b=prod('lapipa.com','dos');const {db,state}=mockDb({failUrl:b.url});const r=await run(db,[{...pipa,extraer:async()=>[a,b]},caldas]);assert.equal(r.proveedores[0].estado,'fallida');assert.equal(state.items.size,1);assert.ok(!state.items.has(a.url));assert.equal(r.resumen.creados,1);});
test('identidad proveedor incorrecta o URL cruzada no permite escrituras',async()=>{const {db,state}=mockDb();state.providers.get(5).razon_social='Otro';const r=await run(db,[pipa,{...caldas,extraer:async()=>[prod('lapipa.com','cruzada')]}]);assert.equal(r.estado,'fallida');assert.equal(state.items.size,0);});
test('URL previamente asignada a otro proveedor no se modifica',async()=>{const a=prod('lapipa.com','pipa');const {db,state}=mockDb({items:[[a.url,{id_item:1,id_proveedor:6,estado:'activo',nombre:'Otro'}]]});const r=await run(db,[pipa]);assert.equal(r.estado,'fallida');assert.equal(state.items.get(a.url).nombre,'Otro');});
test('registro eliminado no se reactiva por sincronizacion',async()=>{const a=prod('lapipa.com','pipa');const {db,state}=mockDb({items:[[a.url,{id_item:1,id_proveedor:5,estado:'eliminado',nombre:'Historico'}]]});const r=await run(db,[pipa]);assert.equal(r.resumen.sin_cambios,1);assert.equal(state.items.get(a.url).estado,'eliminado');});
test('segunda ejecucion obtiene conflicto y no duplica trabajo',async()=>{let release;const wait=new Promise(r=>release=r);const {db,state}=mockDb();const sync=engine.crearSincronizador({db,sources:[{...pipa,extraer:async()=>{await wait;return [prod('lapipa.com','pipa')];}}]});const first=await sync.iniciarSincronizacion({origen:'manual',usuario:7});const other=await sync.iniciarSincronizacion({origen:'automatico'});assert.equal(other.aceptada,false);assert.equal(other.sincronizacion.id_sincronizacion,first.sincronizacion.id_sincronizacion);release();await first.fin;assert.equal(state.runs.length,2);});
test('no cierra ejecucion activa heredada sin evidencia',async()=>{const {db,state}=mockDb({runs:[{id_sincronizacion:'8',estado:'procesando',reporte:{}}]});const r=await engine.crearSincronizador({db,sources:[pipa]}).iniciarSincronizacion({origen:'automatico'});assert.equal(r.aceptada,false);assert.equal(state.runs.at(-1).estado,'procesando');});
test('recupera ejecucion propia interrumpida solo despues de adquirir bloqueo',async()=>{const {db,state}=mockDb({runs:[{id_sincronizacion:'8',estado:'procesando',reporte:{motor:engine.VERSION,proveedores:[{proveedor:'La Pipa'}]}}]});const r=await run(db,[pipa]);assert.equal(r.estado,'completada');assert.equal(state.runs.find(r=>r.id_sincronizacion==='8').estado,'fallida');assert.equal(state.runs.find(r=>r.id_sincronizacion==='8').reporte.proveedores.length,1);});
test('controlador manual usa 202, 409 y 401; rutas de escritura con administrador',async()=>{let mode=true;const c=load('controllers/catalogo.sync.controller.js',{'../services/catalogos/syncExecutionLogger':{iniciarSincronizacion:async o=>{assert.equal(o.origen,'manual');assert.equal(o.usuario,7);return {aceptada:mode,sincronizacion:{id_sincronizacion:'16'}};}}});const res=()=>({code:0,status(n){this.code=n;return this;},json(x){this.body=x;return this;}});let r=res();await c.iniciarSincronizacionManual({user:{id_usuario:7}},r);assert.equal(r.code,202);mode=false;r=res();await c.iniciarSincronizacionManual({user:{id_usuario:7}},r);assert.equal(r.code,409);r=res();await c.iniciarSincronizacionManual({},r);assert.equal(r.code,401);const routes=read('routes/catalogo.routes.js');assert.match(routes,/router.post\('\/sync', requireAdministrator, iniciarSincronizacionManual\)/);assert.match(routes,/router.post\('\/refresh', requireAdministrator, iniciarSincronizacionManual\)/);assert.match(routes,/router.get\('\/sync\/:id\/logs', requireAdministrator, getSyncLogs\)/);});
test('programador conserva horario e invoca el mismo coordinador',async()=>{let cb,expr,called=0;const s=load('services/scheduler.js',{'node-cron':{schedule(e,f){expr=e;cb=f;}},'./catalogos/syncExecutionLogger':{iniciarSincronizacion:async o=>{assert.equal(o.origen,'automatico');called++;return {aceptada:true,fin:Promise.resolve()};}}});s.iniciarScheduler();assert.equal(expr,'15 11 * * *');await cb();assert.equal(called,1);});
function laPipaMock({empty=false,categoryStatus=200,productStatus=200}={}){
 const p='https://lapipa.com/producto/prueba';
 return load('services/catalogos/laPipaCrawler.js',{playwright:{chromium:{launch:async()=>({close:async()=>{},newPage:async()=>{let url;return {goto:async u=>{url=u;const status=u===p?productStatus:categoryStatus;return {ok:()=>status===200,status:()=>status};},waitForSelector:async()=>{},$$eval:async s=>s==='article.list-product a.thumbnail'?(empty?[]:[p]):['Especificaciones','Potencia: 10 W'],$eval:async s=>s==='.product-details-area h2'?'Prueba':s==='.current-price'?'$ 100.000':s==='.alert-warning'?false:'Descripcion'};}})}}});
}
test('La Pipa no devuelve catalogo vacio como exitoso',async()=>{await assert.rejects(laPipaMock({empty:true}).extractCatalogLaPipa(),/sin productos comprobables/);});
test('La Pipa falla si una pagina de producto o categoria responde HTTP 500',async()=>{await assert.rejects(laPipaMock({productStatus:500}).extractCatalogLaPipa(),/HTTP 500/);await assert.rejects(laPipaMock({categoryStatus:500}).extractCatalogLaPipa(),/HTTP 500/);});
test('La Pipa completa categorias con eventos y conserva contrato',async()=>{const ev=[];const p=await laPipaMock().extractCatalogLaPipa({onEvent:async(...a)=>ev.push(a)});assert.equal(p.length,3);assert.equal(ev.length,3);assert.equal(p[0].precio,100000);assert.equal(p[0].especificaciones.Potencia,'10 W');});

test('La Pipa con precio no comprobable guarda solo productos validos y conserva el omitido como parcial',async()=>{
 const valid='https://lapipa.com/single-product/product?id=nevera-valida';
 const omitted='https://lapipa.com/single-product/product?id=nevera-sin-precio';
 const code=read('services/catalogos/laPipaCrawler.js');
 const chromium={launch:async()=>({close:async()=>{},newPage:async()=>{let url;return {
  goto:async u=>{url=u;return {ok:()=>true,status:()=>200};},waitForSelector:async()=>{},
  waitForFunction:async()=>{const e=Error('timeout');e.name='TimeoutError';throw e;},
  $$eval:async s=>s==='article.list-product a.thumbnail'?[valid,omitted]:['Especificaciones','Potencia: 10 W'],
  $eval:async s=>s==='.product-details-area h2'?'Nevera prueba':s==='.current-price'?(url===omitted?null:'$ 100.000'):s==='.alert-warning'?false:'Descripcion'
 };}})};
 const m={exports:{}};new Function('require','module','exports','setTimeout',code)(n=>{assert.equal(n,'playwright');return {chromium};},m,m.exports,fn=>fn());
 const old={id_item:3,id_proveedor:5,estado:'activo',tipo_item:'Neveras',nombre:'Nevera historica',descripcion:'Ficha previa',especificaciones:{marca:'Prueba',potencia:90},precio:95000,disponible:true};
 const {db,state}=mockDb({items:[[omitted,old]]});
 const r=await run(db,[{...pipa,extraer:m.exports.extractCatalogLaPipa}]);
 assert.equal(r.estado,'completada_con_errores');assert.equal(r.proveedores[0].estado,'parcial');assert.equal(r.resumen.creados,1);assert.equal(r.resumen.desactivados,0);
 assert.deepEqual(state.items.get(omitted),old);assert.equal(state.items.get(valid).precio,100000);
 assert.ok(state.logs.some(x=>x.nivel==='WARN'&&x.detalle.producto_id==='nevera-sin-precio'));
 assert.ok(!state.queries.some(x=>x.sql.startsWith('INSERT INTO public.item_catalogo AS i')&&x.args[7]===omitted));
});

test('imagenes autorizadas se extraen y guardan despues del commit comercial',async()=>{
 const {db,state}=mockDb();let extracted=false,saved=false;
 const source={...pipa,extraer:async options=>{assert.equal(options.includeImages,true);extracted=true;return [prod('lapipa.com','pipa',{imagenes_origen:['https://lapipa.com/images/test.jpg']})];}};
 const images={permitted:async()=>true,refreshProducts:async(c,id,products)=>{assert.equal(id,5);assert.ok(state.queries.some(q=>q.sql==='COMMIT'));assert.equal(products[0].imagenes_origen.length,1);saved=true;return {con_imagen:1};}};
 const r=await engine.crearSincronizador({db,sources:[source],images}).iniciarSincronizacion({origen:'manual',usuario:7});const fin=await r.fin;assert.ok(extracted&&saved);assert.equal(fin.estado,'completada');assert.equal(state.items.size,1);
});
test('error de imagen no modifica resultado comercial; sin autorizacion no recupera',async()=>{
 for(const allowed of [true,false]){const {db,state}=mockDb();const source={...pipa,extraer:async options=>{assert.equal(options.includeImages,allowed);return [prod('lapipa.com','pipa')];}};let calls=0;const images={permitted:async()=>allowed,refreshProducts:async()=>{calls++;throw Error('fallo de imagen');}};const r=await engine.crearSincronizador({db,sources:[source],images}).iniciarSincronizacion({origen:'manual',usuario:7});const fin=await r.fin;assert.equal(fin.estado,'completada');assert.equal(state.items.size,1);assert.equal(calls,allowed?1:0);}
});

test('Comercial Caldas guarda URLs aunque no tenga autorizacion de copias',async()=>{
 const {db,state}=mockDb();let saved=0;
 const source={...caldas,extraer:async options=>{assert.equal(options.includeImages,true);return [prod('comercialcaldas.com','caldas',{imagenes_origen:['https://comercialcaldas.com/wp-content/uploads/nevera.jpg']})];}};
 const images={referenceEnabled:id=>id===6,permitted:async()=>false,refreshReferences:async(c,id,products)=>{assert.equal(id,6);assert.ok(state.queries.some(q=>q.sql==='COMMIT'));assert.equal(products[0].imagenes_origen.length,1);saved++;return {con_imagen:1};},refreshProducts:async()=>assert.fail('no guardar copias')};
 const r=await engine.crearSincronizador({db,sources:[source],images}).iniciarSincronizacion({origen:'manual',usuario:7});const fin=await r.fin;assert.equal(saved,1);assert.equal(state.items.size,1);assert.equal(fin.proveedores[0].imagenes_referencia.con_imagen,1);
});
