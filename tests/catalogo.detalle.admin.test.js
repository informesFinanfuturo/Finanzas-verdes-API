'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function load(relative, special = {}) {
  const file = path.join(__dirname, '..', relative);
  const module = { exports: {} };
  new Function('require', 'module', 'exports', '__dirname', fs.readFileSync(file, 'utf8'))(
    name => Object.hasOwn(special, name) ? special[name] : require(name),
    module, module.exports, path.dirname(file));
  return module.exports;
}
const response = () => ({ code: 200, body: null, headers: {}, status(n) { this.code = n; return this; },
  sendStatus(n) { this.code = n; return this; }, json(b) { this.body = b; return this; },
  set(k,v) { this.headers[k] = v; return this; },
  sendFile(file, options, cb) { this.file = file; this.options = options; this.callback = cb; return this; } });
function fixture(rows = []) {
  const calls = [];
  const controller = load('controllers/catalogo.detalle.admin.controller.js', {'../db': { async query(sql, args) { calls.push({sql,args}); return {rows,rowCount:rows.length}; } }});
  return {controller,calls};
}
const product = {id_item: 12, nombre: 'Equipo de prueba', nombre_proveedor: 'Proveedor demo',
  tipo_item: 'Neveras', descripcion: 'Descripción completa', especificaciones: { potencia: '100 W', medidas: { ancho: 60 }, valores: [0, false, null] },
  precio_base: '1000000', disponible: false, estado: 'inactivo', url_origen: 'https://lapipa.com/single-product/product?id=prueba',
  created_at: '2026-12-02', updated_at: null};

test('detalle conserva datos completos aun si el producto no esta disponible; no expone rutas', async () => {
  const {controller,calls} = fixture([{...product, imagenes: [
    {id_archivo:7,nombre_original:'Equipo.png',nombre_fisico:'123.png',ubicacion:'ruta privada'},
    {id_archivo:7,nombre_original:'Equipo.png',nombre_fisico:'123.png'},
    {id_archivo:8,nombre_original:'No imagen',nombre_fisico:'123.pdf'},
    {id_archivo:9,nombre_original:'Ruta',nombre_fisico:'../123.png'},
  ]}]);
  const res = response();
  await controller.getDetalleProductoAdmin({params:{id:'12'}},res);
  assert.equal(res.code,200);
  assert.deepEqual(res.body.item,{...product,imagenes:[{id_archivo:7,nombre_original:'Equipo.png'}]});
  assert.equal(res.headers['Cache-Control'],'private, no-store');
  assert.deepEqual(calls[0].args,[12]);
  assert.match(calls[0].sql,/WHERE i.id_item = \$1/);
  assert.match(calls[0].sql,/ia.id_item_catalogo = i.id_item AND ar.estado = 'activo'/);
  assert.doesNotMatch(calls[0].sql,/i\.disponible\s+IS TRUE/);
  assert.match(calls[0].sql,/^SELECT/);
});
test('sin imagenes, sin especificaciones y precio nulo permanecen sin datos inventados', async () => {
  const {controller} = fixture([{...product, especificaciones:null,precio_base:null,imagenes:[]}]);
  const res = response(); await controller.getDetalleProductoAdmin({params:{id:'12'}},res);
  assert.equal(res.body.item.precio_base,null); assert.equal(res.body.item.especificaciones,null); assert.deepEqual(res.body.item.imagenes,[]);
});
test('identificadores invalidos no consultan PostgreSQL', async () => {
  const {controller,calls} = fixture();
  for (const id of ['0','-1','1e2','12.5','2147483648','1 OR 1=1','']) {
    const a=response(), b=response();
    await controller.getDetalleProductoAdmin({params:{id}},a);
    await controller.getImagenProductoAdmin({params:{id:'12',idArchivo:id}},b,()=>{});
    assert.equal(a.code,400); assert.equal(b.code,400);
  }
  assert.equal(calls.length,0);
});
test('producto inexistente devuelve 404', async () => {
  const {controller} = fixture(); const res = response();
  await controller.getDetalleProductoAdmin({params:{id:'12'}},res); assert.equal(res.code,404);
});
test('imagen se sirve solo si esta asociada al producto y activa', async () => {
  const {controller,calls} = fixture([{nombre_fisico:'123.PNG'}]); const res=response();
  await controller.getImagenProductoAdmin({params:{id:'12',idArchivo:'7'}},res,()=>{});
  assert.deepEqual(calls[0].args,[12,7]);
  assert.match(calls[0].sql,/i.id_item = \$1 AND ar.id_archivo = \$2 AND ar.estado = 'activo'/);
  assert.match(calls[0].sql,/^SELECT/); assert.equal(res.file,'123.PNG');
  assert.equal(res.options.root,path.join(__dirname,'..','uploads'));
  assert.equal(res.options.headers['X-Content-Type-Options'],'nosniff');
  assert.equal(res.options.headers['Cache-Control'],'private, no-store');
});
test('imagen sin relacion, documento, SVG o ruta insegura no se sirven', async () => {
  for (const rows of [[], ...['123.pdf','123.svg','../123.png','123.png\n','a\\123.jpg','x.exe'].map(nombre_fisico=>[{nombre_fisico}])]) {
    const {controller} = fixture(rows); const res=response();
    await controller.getImagenProductoAdmin({params:{id:'12',idArchivo:'7'}},res,()=>{});
    assert.equal(res.code,404); assert.equal(res.file,undefined);
  }
});
test('archivo fisico ausente devuelve 404 sin exponer ruta local', async () => {
  const {controller}=fixture([{nombre_fisico:'123.jpg'}]); const res=response();
  await controller.getImagenProductoAdmin({params:{id:'12',idArchivo:'7'}},res,()=>{});
  res.callback({code:'ENOENT',message:'ruta privada'}); assert.equal(res.code,404); assert.equal(res.body,null);
});
test('rutas nuevas de lectura protegidas por administrador y montaje autenticado', () => {
  const routes=fs.readFileSync(path.join(__dirname,'../routes/catalogo.routes.js'),'utf8');
  assert.match(routes,/router\.get\('\/admin\/:id', requireAdministrator, getDetalleProductoAdmin\)/);
  assert.match(routes,/router\.get\('\/admin\/:id\/imagenes\/:idArchivo', requireAdministrator, getImagenProductoAdmin\)/);
  assert.match(routes,/router\.get\('\/admin', requireAdministrator, getCatalogoAdmin\)/);
  assert.match(routes,/router\.post\('\/sync', requireAdministrator, iniciarSincronizacionManual\)/);
  const index=fs.readFileSync(path.join(__dirname,'../index.js'),'utf8');
  assert.match(index,/app\.use\('\/api\/catalogo', auth, catalogoRoutes\)/);
});
test('guardia real rechaza no autenticado y no administrador; admite los dos roles autorizados', async () => {
  const policy=load('services/adminPolicy.js');
  for (const [actor,role,expected] of [[null,'administrador',401],[4,'proveedor',403],[4,'asesor',403],[4,'administrador',200],[4,'super administrador',200]]) {
    const guard=load('middleware/requireAdministrator.js',{'../db':{query:async(sql,params)=>{
      assert.deepEqual(params,[actor]);assert.match(sql,/lower\(u.estado_acceso\) = 'activo'/);
      return {rowCount:1,rows:[{id_rol:1,nombre_rol:role}]};
    }},'../services/adminPolicy':policy});
    const res=response();let next=0;
    await guard({user:actor===null?undefined:{id_usuario:actor}},res,()=>next++);
    assert.equal(res.code,expected);assert.equal(next,expected===200?1:0);
  }
});
