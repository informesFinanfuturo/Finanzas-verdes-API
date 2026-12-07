'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createBrowserPolicy,responseSecurity,parseOrigin,isLocalDemo}=require('../middleware/browserSecurity');
const demo={DB_NAME:'finanzas_verdes_demo',DB_HOST:'localhost'};
function check(policy, origin){
  const result={next:false, status:200, varied:[]};
  const req={headers:origin===undefined?{}:{origin}};
  const res={vary(v){result.varied.push(v);return this;},status(s){result.status=s;return this;},json(b){result.body=b;return this;}};
  policy.enforceOrigin(req,res,()=>result.next=true);return result;
}
function corsOrigin(p,o){let result;p.corsOptions.origin(o,(e,v)=>{assert.equal(e,null);result=v;});return result;}
for(const origin of ['http://localhost:5500','http://127.0.0.1:5500','http://[::1]:5500','http://localhost:4000','http://127.0.0.1:4000','http://[::1]:4000']){
  test('DEMO admite '+origin,()=>{const p=createBrowserPolicy(demo);assert.equal(check(p,origin).next,true);assert.equal(corsOrigin(p,origin),true);assert.equal(p.corsOptions.credentials,false);});
}
for(const origin of ['null','https://externo.invalid','http://localhost:5501','http://localhost.ejemplo.invalid:5500','http://localhost:5500/','http://localhost:5500, https://externo.invalid','http://localhost:5500@externo.invalid']){
  test('DEMO rechaza '+origin,()=>{const p=createBrowserPolicy(demo);const result=check(p,origin);assert.equal(result.next,false);assert.equal(result.status,403);assert.deepEqual(result.varied,['Origin']);assert.equal(corsOrigin(p,origin),false);});
}
test('Sin Origin: cliente nativo, curl y servidor no pierden acceso',()=>{const p=createBrowserPolicy(demo);assert.equal(check(p).next,true);assert.equal(corsOrigin(p,undefined),false);});
test('No confundir DB remota, DEV o NODE_ENV produccion con DEMO local',()=>{
  for(const env of [{...demo,DB_HOST:'remote.invalid'},{...demo,DB_NAME:'finanzas_verdes_dev'},{...demo,NODE_ENV:'production'},{}]){
    assert.equal(isLocalDemo(env),false);const p=createBrowserPolicy(env);assert.equal(p.restricted,false);assert.deepEqual(p.corsOptions,{});assert.equal(check(p,'https://externo.invalid').next,true);
  }
});
test('Lista explicita HTTPS con dos origenes exactos sin cookies',()=>{
  const p=createBrowserPolicy({FV_WEB_ALLOWED_ORIGINS:'https://app.example.invalid, https://web.example.invalid:8443'});
  assert.equal(check(p,'https://app.example.invalid').next,true);assert.equal(check(p,'https://web.example.invalid:8443').next,true);
  assert.equal(check(p,'https://other.example.invalid').status,403);assert.equal(p.corsOptions.credentials,false);
});
for(const entry of ['*','null','','http://app.example.invalid','https://user@app.example.invalid','https://app.example.invalid/path','https://app.example.invalid?x=1','https://app.example.invalid#x','https://app.example.invalid,']){
  test('Configuracion insegura no aceptada: '+entry,()=>assert.throws(()=>createBrowserPolicy({FV_WEB_ALLOWED_ORIGINS:entry}),/origen no valido/));
}
test('Origin HTTP local explicito y HTTPS valido',()=>{assert.equal(parseOrigin('http://localhost:5500'),'http://localhost:5500');assert.equal(parseOrigin('https://app.example.invalid'),'https://app.example.invalid');});
for(const pathname of ['/api/login/login','/api/login/logout','/api/client','/api/uploads/a.pdf','/uploads/a.jpg','/api/fve/123','/api/user/me/password','/api/inexistente']){
  test('No-store y cabeceras para '+pathname,()=>{
    const headers={};let called=0;responseSecurity({path:pathname},{set(k,v){headers[k]=v;}},()=>called++);
    assert.equal(called,1);assert.equal(headers['Cache-Control'],'private, no-store');assert.equal(headers['X-Content-Type-Options'],'nosniff');assert.equal(headers['Referrer-Policy'],'no-referrer');
    assert.equal(headers['X-Frame-Options'],undefined);assert.equal(headers['Content-Security-Policy'],undefined);
  });
}
for(const pathname of ['/api/ping','/api/services','/api/services/ciiu/search']){
  test('Servicio publico conserva cache '+pathname,()=>{const headers={};responseSecurity({path:pathname},{set(k,v){headers[k]=v;}},()=>{});assert.equal(headers['Cache-Control'],undefined);assert.equal(headers['X-Content-Type-Options'],'nosniff');});
}
test('Orden de defensas y rutas existentes',()=>{
  const s=fs.readFileSync(path.join(__dirname,'../index.js'),'utf8');
  const expressions=["app.disable('x-powered-by')",'app.use(responseSecurity)','app.use(browserPolicy.enforceOrigin)','app.use(cors(browserPolicy.corsOptions))','app.use(express.json())',"app.get('/api/ping'"];
  const indexes=expressions.map(x=>s.indexOf(x));assert(indexes.every(x=>x>=0));assert.deepEqual(indexes,[...indexes].sort((a,b)=>a-b));
  for(const endpoint of ['login','rol','user','services','permission','client','asesor','uploads','activo','consumo','proveedor','catalogo','diagnostico','plantrabajo','calendario','fve','ambiental','prospecto'])assert(s.includes(`'/api/${endpoint}'`));
  assert.match(s,/'\/uploads',\s*auth, require\('\.\/routes\/archivoSeguro.routes'\)/);
  assert(!s.includes("app.set('trust proxy'"));
});

let express, cors;
try { express=require('express');cors=require('cors'); } catch (_) {}
test('Integracion Express/CORS real: preflight, rechazo, respuesta privada y cliente nativo', {skip:!express||!cors,timeout:15000}, async()=>{
  const p=createBrowserPolicy(demo);
  const app=express();app.disable('x-powered-by');app.use(responseSecurity);app.use(p.enforceOrigin);app.use(cors(p.corsOptions));app.use(express.json());
  let actions=0;
  app.post('/api/login/login',(req,res)=>{actions++;res.json({fixture:true});});
  app.get('/api/ping',(req,res)=>res.json({ok:true}));
  app.get('/api/uploads/fixture.pdf',(req,res)=>res.type('application/pdf').send(Buffer.from('%PDF-fixture')));
  const server=app.listen(0,'127.0.0.1');
  try {
    await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
    const base=`http://127.0.0.1:${server.address().port}`;
    const local='http://localhost:5500';
    const preflight=await fetch(base+'/api/login/login',{method:'OPTIONS',headers:{Origin:local,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization,content-type'},signal:AbortSignal.timeout(4000)});
    assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),local);assert.match(preflight.headers.get('access-control-allow-headers'),/authorization/i);assert.equal(preflight.headers.get('access-control-allow-credentials'),null);
    for(const origin of ['https://externo.invalid','null']){
      const r=await fetch(base+'/api/login/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(4000)});
      assert.equal(r.status,403);assert.equal(r.headers.get('access-control-allow-origin'),null);assert.equal(actions,0);
    }
    for(const origin of [local,undefined]){
      const r=await fetch(base+'/api/login/login',{method:'POST',headers:{'Content-Type':'application/json',...(origin?{Origin:origin}:{})},body:'{}',signal:AbortSignal.timeout(4000)});
      assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal(r.headers.get('x-powered-by'),null);assert.equal(r.headers.get('x-content-type-options'),'nosniff');assert.equal(r.headers.get('access-control-allow-origin'),origin||null);
    }
    assert.equal(actions,2);
    const pdf=await fetch(base+'/api/uploads/fixture.pdf',{headers:{Origin:local},signal:AbortSignal.timeout(4000)});
    assert.equal(pdf.status,200);assert.match(pdf.headers.get('content-type'),/^application\/pdf/);assert.equal(pdf.headers.get('cache-control'),'private, no-store');assert.equal(await pdf.text(),'%PDF-fixture');
  } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
