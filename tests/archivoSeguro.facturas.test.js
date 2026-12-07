'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const sourcePath = path.resolve(__dirname, '../routes/archivoSeguro.routes.js');
const source = fs.readFileSync(sourcePath, 'utf8');

// Se ejecuta el handler real con un router, respuestas y PostgreSQL simulados.
async function consultar(nombre, opciones = {}) {
  const calls = [];
  const { registrado = true, empresas = [10], acceso = false,
    propietario = false, producto = false, actor = 2, fallo = false } = opciones;
  const pool = { async query(sql, args) {
    calls.push({ sql, args });
    if (fallo) throw Error('fallo simulado');
    if (sql.includes('FROM public.archivo WHERE')) {
      assert.deepEqual(Array.from(args), [nombre]);
      return {rowCount: registrado ? 1 : 0, rows: registrado ? [{id_archivo:7}] : []};
    }
    if (sql.includes('FROM public.mipyme_usuario')) {
      assert.equal(args[1], actor);
      return {rows:[{permitido: propietario}]};
    }
    if (sql.includes('FROM public.item_catalogo_archivo')) {
      return {rows:[{permitido: producto}]};
    }
    if (sql.includes('FROM public.consumo_archivo')) {
      assert.deepEqual(Array.from(args), [7]);
      return {rows:empresas.map(id_mipyme => ({id_mipyme}))};
    }
    throw Error('SQL inesperado');
  }};
  let handler;
  const router = { get(r, fn) { assert.equal(r,'/:nombre'); handler = fn; } };
  const box = { module:{exports:{}}, __dirname:path.dirname(sourcePath),
    console:{error(){}}, require(name) {
      if (name === 'express') return {Router:()=>router};
      if (name === 'path') return path;
      if (name === '../db') return pool;
      if (name === '../services/accesoMipyme') return {accesoMipyme:async(db,id,user)=>{
        assert.equal(db,pool); assert.equal(user,actor);
        assert.ok(empresas.includes(id)); return acceso;
      }};
      throw Error('Dependencia inesperada: '+name);
    }};
  vm.runInNewContext(source,box,{filename:sourcePath});
  let status, file, headers, root;
  await handler({params:{nombre},user:actor===null?undefined:{id_usuario:actor}}, {
    sendStatus(s){status=s;},
    sendFile(f,o){status=200;file=f;headers=o.headers;root=o.root;},
  });
  return {status,file,headers,root,calls};
}

const formatos = {
  pdf:'application/pdf', doc:'application/msword',
  docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls:'application/vnd.ms-excel',
  xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv:'text/csv',
};
for (const [ext,mime] of Object.entries(formatos)) {
  test(`factura ${ext}: acceso autorizado y MIME correcto`,async()=>{
    const n='1796068638727.'+ext;
    const r=await consultar(n,{acceso:true});
    assert.equal(r.status,200); assert.equal(r.file,n);
    assert.equal(r.headers['Content-Type'],mime);
    assert.equal(r.headers['Content-Disposition'],`attachment; filename="${n}"`);
    assert.equal(r.headers['Cache-Control'],'private, no-store');
    assert.equal(r.headers['X-Content-Type-Options'],'nosniff');
    assert.equal(r.root,path.resolve(path.dirname(sourcePath),'../uploads'));
    assert.ok(r.calls[1].sql.includes('FROM public.consumo_archivo'));
    assert.ok(!r.calls[1].sql.includes('archivo_activo'));
  });
}
test('cliente propietario puede obtener su documento',async()=>{
  assert.equal((await consultar('123.PDF',{propietario:true})).status,200);
});
test('sin identidad autenticada: no se consulta ni se sirve el archivo',async()=>{
  const r=await consultar('123.pdf',{actor:null});
  assert.equal(r.status,401);assert.equal(r.calls.length,0);
});
test('otro asesor o cliente: rechazo incluso si el documento aparece en catalogo',async()=>{
  const r=await consultar('123.pdf',{producto:true});
  assert.equal(r.status,403);assert.ok(!r.calls.some(x=>x.sql.includes('item_catalogo_archivo')));
});
test('documento sin vinculacion a consumo no usa permisos del catalogo',async()=>{
  const r=await consultar('123.pdf',{empresas:[],producto:true,acceso:true});
  assert.equal(r.status,403);assert.equal(r.calls.length,2);
});
test('archivo no registrado: 404',async()=>{
  assert.equal((await consultar('123.pdf',{registrado:false})).status,404);
});
test('rechaza extensiones no permitidas y recorrido de directorios',async()=>{
  for(const n of ['../123.pdf','..\\123.pdf','123.html','123.exe','123.svg','123.pdf.exe','/123.pdf','123.pdf\n']){
    // JS $ acepta una nueva linea final: la comprobacion debe rechazarla tambien.
    const r=await consultar(n,{acceso:true});
    assert.equal(r.status,404,n);assert.equal(r.calls.length,0,n);
  }
});
test('las fotos mantienen acceso de empresa y cabeceras existentes',async()=>{
  const r=await consultar('123.jpg',{acceso:true});
  assert.equal(r.status,200);assert.ok(r.calls[1].sql.includes('archivo_activo'));
  assert.equal(r.headers['Content-Disposition'],undefined);
});
test('las fotos de catalogo conservan su acceso existente',async()=>{
  assert.equal((await consultar('123.webp',{empresas:[],producto:true})).status,200);
  assert.equal((await consultar('123.webp',{empresas:[],producto:false})).status,403);
});
test('error de base no devuelve el documento',async()=>{
  const r=await consultar('123.pdf',{fallo:true});assert.equal(r.status,500);assert.equal(r.file,undefined);
});
