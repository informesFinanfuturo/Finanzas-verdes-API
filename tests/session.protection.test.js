'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { tokenSeconds,draftKey,NORMAL_TTL }=require('../services/sessionPolicy');
const env={DB_NAME:'finanzas_verdes_demo',DB_HOST:'localhost',DB_PORT:'5432',FV_DEMO_TOKEN_SECONDS:'90'};
const db={query:async()=>({rows:[{db:'finanzas_verdes_demo',host:'127.0.0.1',port:5432}]})};
test('Vigencia normal de tres horas',async()=>assert.equal(await tokenSeconds(null,{}),10800));
test('Vigencia DEMO temporal',async()=>assert.equal(await tokenSeconds(db,env),90));
test('DEV, produccion y host remoto ignoran prueba',async()=>{
 for(const override of [{DB_NAME:'finanzas_verdes_dev'},{NODE_ENV:'production'},{DB_HOST:'10.0.0.1'}]) assert.equal(await tokenSeconds(null,{...env,...override}),NORMAL_TTL);
});
test('Limites de prueba',async()=>{
 for(const n of ['29','301','1.5','abc','-1']) await assert.rejects(tokenSeconds(db,{...env,FV_DEMO_TOKEN_SECONDS:n}));
 for(const n of ['30','300']) assert.equal(await tokenSeconds(db,{...env,FV_DEMO_TOKEN_SECONDS:n}),Number(n));
});
test('Rechaza conexion efectiva distinta',async()=>{
 for(const x of [{db:'dev'},{host:'10.0.0.1'},{port:5433}]) await assert.rejects(tokenSeconds({query:async()=>({rows:[{db:'finanzas_verdes_demo',host:'127.0.0.1',port:5432,...x}]})},env));
});
const identity={id_usuario:12,id_rol:2,token_version:3};
test('Clave estable de 256 bits, separada por empresa, usuario, rol y version',()=>{
 const k=draftKey('test-secret',identity,1);
 assert.equal(Buffer.from(k,'base64').length,32); assert.equal(k,draftKey('test-secret',identity,1));
 for(const x of [{id_usuario:13},{id_rol:3},{token_version:4}]) assert.notEqual(k,draftKey('test-secret',{...identity,...x},1));
 assert.notEqual(k,draftKey('test-secret',identity,2));assert.notEqual(k,draftKey('otro-secreto',identity,1));
 assert.throws(()=>draftKey('',identity,1));assert.throws(()=>draftKey('secret',identity,-1));
});
function moduleMock(relative,dependencies){
 const file=path.join(__dirname,'..',relative), m={exports:{}};
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{module:m,exports:m.exports,require:n=>{if(n in dependencies)return dependencies[n];throw Error('Dependencia no simulada: '+n)},process:{env:{JWT_SECRET:'test-secret'}},console:{error(){}}},{filename:file});return m.exports;
}
function response(){return {code:200,body:null,headers:{},status(c){this.code=c;return this},json(b){this.body=b;return this},set(k,v){this.headers[k]=v;return this}}}
const active={id_usuario:12,id_rol:2,nombre_rol:'asesor',estado:'activo',estado_acceso:'activo',estado_rol:'activo',token_version:3,must_change_password:false};
async function authCase(kind,account=active,header='Bearer a.b.c'){
 let entered=0;const r=response();const jwt={verify:(_,__,opts)=>{
 if(kind==='invalid')throw Object.assign(Error('invalid'),{name:'JsonWebTokenError'});
 if(kind==='expired'&&!opts?.ignoreExpiration)throw Object.assign(Error('expired'),{name:'TokenExpiredError'});
 return {...identity,nombre_rol:'asesor',exp:2000000000};
 }};
 const auth=moduleMock('middleware/auth.js',{'jsonwebtoken':jwt,'../db':{query:async(sql)=>({rows:sql.includes('public.audit_log')?[]:account?[account]:[]})},'../services/authLedger':require('../services/authLedger')});
 await auth({headers:{authorization:header},method:'POST',originalUrl:'/api/client'},r,()=>entered++);return {entered,r};
}
test('Token valido permite controlador',async()=>assert.equal((await authCase('valid')).entered,1));
test('Token vencido autentico nunca entra al controlador',async()=>{const {entered,r}=await authCase('expired');assert.equal(entered,0);assert.equal(r.code,401);assert.equal(r.body.code,'AUTH_TOKEN_EXPIRED')});
test('Token invalido o ausente no es recuperable',async()=>{for(const [kind,header] of [['invalid','Bearer test'],['valid','']]) {const {entered,r}=await authCase(kind,active,header);assert.equal(entered,0);assert.equal(r.body.code,'AUTH_TOKEN_INVALID')}});
test('Token vencido revocado o con rol cambiado no es recuperable',async()=>{for(const change of [{token_version:4},{id_rol:3},{must_change_password:true}]) {const {entered,r}=await authCase('expired',{...active,...change});assert.equal(entered,0);assert.equal(r.body.code,'AUTH_SESSION_REVOKED')}});
test('Cuenta inactiva, inexistente o bloqueada',async()=>{for(const account of [null,{...active,estado:'inactivo'},{...active,estado_rol:'inactivo'},{...active,locked_until:new Date(Date.now()+60000).toISOString()}]){const {entered,r}=await authCase('expired',account);assert.equal(entered,0);assert.equal(r.body.code,'AUTH_ACCOUNT_DISABLED')}});
test('Entrega clave solo con acceso actual y no-store',async()=>{
 const {crearClaveBorrador}=moduleMock('controllers/sessionDraft.controller.js',{'../db':{},'../services/accesoMipyme':{accesoMipyme:async()=>true},'../services/sessionPolicy':{draftKey}});
 const req={params:{id:'7'},user:identity};
 let r=response();await crearClaveBorrador({},async()=>false)(req,r);assert.equal(r.code,403);assert.equal(r.body.clave,undefined);
 r=response();await crearClaveBorrador({},async()=>true)(req,r);assert.equal(r.body.clave,draftKey('test-secret',identity,7));assert.ok(Number.isSafeInteger(r.body.servidor_ms));assert.ok(Math.abs(r.body.servidor_ms-Date.now())<5000);assert.equal(r.headers['Cache-Control'],'no-store, private');
});
