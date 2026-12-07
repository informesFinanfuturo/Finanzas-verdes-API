'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ledger=require('../services/authLedger');
const secret='fixture-only-not-a-real-secret';
function load(file,deps){const filename=path.join(__dirname,'..',file),m={exports:{}};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module:m,exports:m.exports,
    require:n=>{if(n in deps)return deps[n];throw Error('Unexpected dependency '+n);},
    process:{env:{JWT_SECRET:secret}},console:{error(){}}},{filename});return m.exports;}
function resp(){return {code:200,body:null,headers:{},status(n){this.code=n;return this;},json(x){this.body=x;return this;},set(k,v){this.headers[k]=v;return this;},end(){return this;}};}
// A signed fixture implements the narrow JWT interface used here. Actual JWT
// interoperability is checked separately when jsonwebtoken is installed.
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function sign(claims,key,opts={}){const now=Math.floor(Date.now()/1000)-(opts.issuedAgo||0);
 const text=encode({alg:'HS256',typ:'JWT'})+'.'+encode({...claims,iat:now,exp:now+(opts.expiresIn??10800),...(opts.jwtid?{jti:opts.jwtid}:{})});
 return text+'.'+crypto.createHmac('sha256',key).update(text).digest('base64url');}
function verify(raw,key,opts={}){const [a,b,c,...tail]=raw.split('.');
 if(!a||!b||!c||tail.length||c!==crypto.createHmac('sha256',key).update(a+'.'+b).digest('base64url'))throw Error('invalid');
 const data=JSON.parse(Buffer.from(b,'base64url'));if(!opts.ignoreExpiration&&data.exp<=Math.floor(Date.now()/1000))throw Object.assign(Error('expired'),{name:'TokenExpiredError'});return data;}
const jwt={sign,verify};
const account={id_usuario:7,id_rol:2,nombre_rol:'Asesor',email:'demo@example.invalid',nombre_usuario:'Demo',documento:'TEST',telefono:null,password_hash:'fixture-hash',estado:'activo',estado_acceso:'activo',estado_rol:'activo',token_version:0,must_change_password:false};
function fixture({ttl=10800, issuedAgo=0}={}){
 const user={...account},events=[],queries=[];let counts={account5:0,account30:0,account120:0,source5:0},fail=false,compareCalls=0;
 const db={async query(sql,args=[]){queries.push({sql,args});
   if(fail&&sql.includes('public.audit_log'))throw Error('ledger unavailable');
   if(/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT pg_advisory_xact_lock)/.test(sql))return {rows:[]};
   if(sql.includes('WITH last_success'))return {rows:[counts]};
   if(sql.includes('INSERT INTO public.audit_log')){const [actor,accion,entidad,id,data]=args;events.push({actor,accion,entidad,id,data:JSON.parse(data)});return {rows:[]};}
   if(sql.includes('SELECT accion,datos_nuevos')){const e=events.filter(e=>e.id===args[1]&&e.data.sesion===args[2]&&['LOGIN_EXITOSO','RENOVACION_EXITOSA','CERRAR_SESION'].includes(e.accion)).at(-1);return {rows:e?[{accion:e.accion,token:e.data.token}]:[]};}
   if(sql.includes('FROM public.usuario_mfa WHERE'))return {rows:[]};
   if(sql.includes('WHERE u.email=$1'))return {rows:args[0]===user.email&&user.estado==='activo'&&user.estado_acceso==='activo'&&user.estado_rol==='activo'?[user]:[]};
   if(sql.includes('WHERE u.id_usuario = $1'))return {rows:args[0]===user.id_usuario?[user]:[]};
   if(sql.includes('WHERE id_usuario=$1 FOR UPDATE'))return {rows:args[0]===user.id_usuario?[user]:[]};
   if(sql.includes('UPDATE public.usuario SET last_login_at'))return {rows:[]};
   throw Error('Unexpected SQL '+sql);
 },async connect(){let start=events.length;return {query:async(sql,args)=>{if(sql==='ROLLBACK')events.splice(start);return db.query(sql,args);},release(){}};}};
 const controller=load('controllers/login.controller.js',{'jsonwebtoken':{...jwt,sign:(c,k,o)=>sign(c,k,{...o,issuedAgo})},'../db':db,'bcrypt':{compare:async(p,h)=>{compareCalls++;return p==='correct-fixture'&&h===user.password_hash;}},'../services/sessionPolicy':{tokenSeconds:async()=>ttl},'../services/authLedger':ledger,'../services/mfa':require('../services/mfa')});
 const middleware=load('middleware/auth.js',{'jsonwebtoken':jwt,'../db':db,'../services/authLedger':ledger});
 async function login({email=user.email,password='correct-fixture',token,peer='127.0.0.1'}={}){const r=resp();await controller.loginUser({body:{email,password},headers:token===undefined?{}:{authorization:'Bearer '+token},socket:{remoteAddress:peer}},r);return r;}
 async function logout(token){const r=resp();await controller.logoutUser({headers:{authorization:'Bearer '+token}},r);return r;}
 async function auth(token){const r=resp();let entered=0;await middleware({headers:{authorization:'Bearer '+token},method:'GET',originalUrl:'/api/client'},r,()=>entered++);return {entered,r};}
 return {user,events,queries,db,login,logout,auth,controller,middleware,counts:x=>{counts=x;},fail:()=>{fail=true;},compares:()=>compareCalls};
}

const {createWebCookieSession,COOKIE,ORIGIN,MAX_AGE}=require('../services/webCookieSession');
const {checkEnvironment,validateConnection,validateBuild,apiPath,webHeaders,nativeOnly}=require('../services/demoWebServer');
const os=require('node:os');
const {gate}=createWebCookieSession(secret);
function browser(f){
  let entered=0;
  async function request({url='/api/client',method='GET',descriptor,cookie,origin=ORIGIN,site='same-origin',noOrigin=false,password='correct-fixture',email=f.user.email,contentType='application/json'}={}){
    const r=resp();
    const headers={...(noOrigin?{}:{origin}),'content-type':contentType,'sec-fetch-site':site};
    if(descriptor!==undefined)headers.authorization='Bearer '+descriptor;
    if(cookie!==undefined)headers.cookie=cookie;
    const req={path:url,originalUrl:url,method,headers,body:{email,password},socket:{remoteAddress:'127.0.0.1'}};
    await gate(req,r,async()=>{
      if(url==='/api/login/login')return f.controller.loginUser(req,r);
      if(url==='/api/login/logout')return f.controller.logoutUser(req,r);
      return f.middleware(req,r,()=>{entered++;r.json({ok:true});});
    });
    const c=r.headers['Set-Cookie'];
    return {...r,descriptor:r.body?.token,cookie:c?.split(';')[0],entered};
  }
  const login=(opts={})=>request({url:'/api/login/login',method:'POST',...opts});
  const logout=(opts={})=>request({url:'/api/login/logout',method:'POST',...opts});
  return {request,login,logout};
}
function pair(r){return {descriptor:r.descriptor,cookie:r.cookie};}
test('Web login entrega descriptor no autorizante y cookie HttpOnly Strict Secure host-only',async()=>{
  const f=fixture(), w=browser(f), r=await w.login(); assert.equal(r.code,200);
  assert.equal(r.body.user.id_usuario,7);assert.equal(r.body.must_change_password,false);
  assert.match(r.headers['Set-Cookie'],new RegExp('^'+COOKIE+'=v1\\.'));
  for(const attr of ['Path=/','Max-Age='+MAX_AGE,'HttpOnly','Secure','SameSite=Strict'])assert(r.headers['Set-Cookie'].includes(attr));
  assert(!/Domain=/i.test(r.headers['Set-Cookie']));assert(!r.descriptor.includes(r.cookie));
  assert.throws(()=>verify(r.descriptor,secret));
  assert.equal((await f.auth(r.descriptor)).entered,0);assert.equal((await f.auth(r.cookie.split('=')[1])).entered,0);
  assert.equal((await w.request(pair(r))).entered,1);
  const data=JSON.parse(Buffer.from(r.descriptor.split('.')[1],'base64url'));assert.equal(data.id_usuario,7);assert.equal(data.id_rol,2);assert.equal(data.exp-data.iat,10800);
});
test('Sin cookie, sin descriptor, bearer nativo o cookie cifrada como bearer no acceden',async()=>{
  const f=fixture(),w=browser(f),r=await w.login(),native=await f.login();
  for(const p of [{descriptor:r.descriptor},{cookie:r.cookie},{descriptor:native.body.token,cookie:r.cookie},{descriptor:r.cookie.split('=')[1],cookie:r.cookie}]){
    const out=await w.request(p);assert.equal(out.code,401);assert.equal(out.entered,0);
  }
  assert.equal((await f.auth(native.body.token)).entered,1);
});
test('Cookie alterada, duplicada, descriptor alterado y pares cruzados no autorizan',async()=>{
  const f=fixture(),w=browser(f),r=await w.login(),s=await w.login();
  const bits=r.cookie.split('.');bits[2]=(bits[2][0]==='A'?'B':'A')+bits[2].slice(1);
  for(const p of [{descriptor:r.descriptor,cookie:bits.join('.')},{descriptor:r.descriptor,cookie:r.cookie+'; '+r.cookie},{descriptor:r.descriptor+'x',cookie:r.cookie},{descriptor:r.descriptor,cookie:s.cookie},{descriptor:s.descriptor,cookie:r.cookie}]){
    const out=await w.request(p);assert.equal(out.code,401);assert.equal(out.entered,0);
  }
});
test('CSRF: POST sin Origin, otro Origin, null o fetch-site externo se rechazan antes de login y escritura',async()=>{
  const f=fixture(),w=browser(f),r=await w.login();const n=f.events.length;
  for(const p of [{noOrigin:true},{origin:'null'},{origin:'http://localhost:5501'},{origin:'https://otro.invalid'},{site:'same-site'},{site:'cross-site'}]){
    assert.equal((await w.login(p)).code,403);
    assert.equal((await w.request({...pair(r),...p,method:'PATCH'})).code,403);
  }
  assert.equal(f.events.length,n);
  assert.equal((await w.login({contentType:'application/x-www-form-urlencoded'})).code,415);
});
test('GET privado sin Origin conserva Fetch/XHR del mismo origen, incluida foto y factura',async()=>{
  const f=fixture(),w=browser(f),r=await w.login();
  for(const url of ['/api/uploads/foto.jpg','/uploads/factura.pdf','/api/activo/33']){
    const q=await w.request({...pair(r),url,noOrigin:true});assert.equal(q.code,200);
  }
  assert.equal((await w.request({...pair(r),site:'same-site'})).code,403);
});
test('Renovacion reemplaza JWT, conserva cuenta y permite recuperar respuesta perdida sin ejecutar con descriptor viejo',async()=>{
  const f=fixture(),w=browser(f),a=await w.login();const b=await w.login(pair(a));assert.equal(b.code,200);assert.notEqual(a.descriptor,b.descriptor);
  assert.equal((await w.request(pair(a))).body.code,'AUTH_TOKEN_REPLACED');
  assert.equal((await w.request({descriptor:a.descriptor,cookie:b.cookie})).body.code,'AUTH_TOKEN_REPLACED');
  const c=await w.login({descriptor:a.descriptor,cookie:b.cookie});assert.equal(c.code,200);
  assert.equal((await w.request(pair(c))).code,200);
  assert.equal((await w.login({...pair(c),password:'incorrecta'})).code,401);
});
test('Logout revoca y elimina cookie; copia de la pareja deja de autorizar',async()=>{
  const f=fixture(),w=browser(f),a=await w.login(),other=await f.login();
  const r=await w.logout(pair(a));assert.equal(r.code,204);assert.match(r.headers['Set-Cookie'],/Max-Age=0/);
  assert.equal((await w.request(pair(a))).body.code,'AUTH_SESSION_REVOKED');
  assert.equal((await w.login(pair(a))).body.code,'AUTH_SESSION_REVOKED');assert.equal((await f.auth(other.body.token)).entered,1);
});
test('Cookie no extiende los tres horas de JWT ni la prueba corta: expirada no entra al controlador',async()=>{
  const f=fixture({ttl:90,issuedAgo:120}),w=browser(f),r=await w.login();assert.equal(r.code,200);
  const out=await w.request(pair(r));assert.equal(out.body.code,'AUTH_TOKEN_EXPIRED');assert.equal(out.entered,0);
});
test('Cuenta desactivada y cambios de rol o version siguen rechazados por middleware original',async()=>{
  for(const change of [{estado:'inactivo'},{token_version:1},{id_rol:3}]){
    const f=fixture(),w=browser(f),r=await w.login();Object.assign(f.user,change);const q=await w.request(pair(r));assert.equal(q.code,401);assert.equal(q.entered,0);
  }
});
test('Cambio obligatorio de contrasena mantiene la excepcion del endpoint original',async()=>{
  const f=fixture(),w=browser(f);f.user.must_change_password=true;const a=await w.login();assert.equal(a.body.must_change_password,true);
  assert.equal((await w.request(pair(a))).code,403);assert.equal((await w.request({...pair(a),url:'/api/user/me/password',method:'PUT'})).code,200);
});
test('El piloto exige entorno y conexion efectiva DEMO; rechaza DEV, produccion y DB remota',()=>{
  const env={FV_DEMO_WEB_COOKIE_MODE:'1',DB_NAME:'finanzas_verdes_demo',DB_HOST:'localhost',DB_PORT:'5432',DB_USER:'fixture',JWT_SECRET:secret,DISABLE_SCHEDULER:'true'};
  checkEnvironment(env);for(const change of [{NODE_ENV:'production'},{DB_NAME:'finanzas_verdes_dev'},{DB_HOST:'remote.invalid'},{DISABLE_SCHEDULER:'false'},{FV_DEMO_WEB_COOKIE_MODE:'0'}])assert.throws(()=>checkEnvironment({...env,...change}));
  const row={db:env.DB_NAME,host:'127.0.0.1',port:5432,role:env.DB_USER};validateConnection(row,env);
  for(const change of [{db:'other'},{host:'192.0.2.1'},{port:5555},{role:'another'}])assert.throws(()=>validateConnection({...row,...change},env));
});
test('No publica rutas arbitrarias, enlaces o mapas de fuentes en compilacion temporal',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fv03b-test-'));const root=path.join(dir,'FV_WebCookies_DEMO_'+'a'.repeat(32));fs.mkdirSync(root);
  try {for(const file of ['index.html','main.dart.js','flutter_bootstrap.js'])fs.writeFileSync(path.join(root,file),'fixture');assert.equal(validateBuild(root,dir),root);assert.throws(()=>validateBuild(root,path.dirname(dir)));fs.writeFileSync(path.join(root,'main.dart.js.map'),'x');assert.throws(()=>validateBuild(root,dir));fs.rmSync(path.join(root,'main.dart.js.map'));fs.writeFileSync(path.join(root,'.env'),'fixture');assert.throws(()=>validateBuild(root,dir));}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('API y uploads no caen al servidor estatico; otras rutas pueden cargar SPA',()=>{for(const p of ['/api','/api/client','/API/uploads/x','/uploads/f.pdf'])assert(apiPath(p));for(const p of ['/','/assets/a','/apiX','/flutter_bootstrap.js'])assert(!apiPath(p));});
test('Cabeceras del piloto no fuerzan HSTS ni CSP de recursos antes de validacion',()=>{const r=resp();let entered=0;webHeaders({},r,()=>entered++);assert.equal(entered,1);assert.equal(r.headers['X-Frame-Options'],'DENY');assert.equal(r.headers['Content-Security-Policy'],"frame-ancestors 'none'");assert.match(r.headers['Content-Security-Policy-Report-Only'],/default-src 'self'/);assert.equal(r.headers['Strict-Transport-Security'],undefined);});
test('Puerto nativo de piloto conserva solicitudes nativas y rechaza solicitudes de navegador',()=>{let calls=0;let status=0;const res={writeHead(n){status=n;},end(){}};for(const headers of [{origin:ORIGIN},{'sec-fetch-site':'same-origin'}]){nativeOnly({headers},res,()=>calls++);assert.equal(status,403);}assert.equal(calls,0);nativeOnly({headers:{}},res,()=>calls++);assert.equal(calls,1);});
test('Arranque normal conserva la ruta y scheduler de 03A; modo piloto explicito',()=>{const src=fs.readFileSync(path.join(__dirname,'../index.js'),'utf8');assert.match(src,/if \(process\.env\.FV_DEMO_WEB_COOKIE_MODE === '1'\)/);assert.match(src,/else \{\s*if \(process\.env\.DISABLE_SCHEDULER !== 'true'\) \{\s*iniciarScheduler\(\);\s*\}\s*app\.listen\(PORT/);});
let express;
try {express=require('express');} catch (_) {}
test('Express real monta API y archivos sin cambiar rutas y conserva cookie y descriptor', {skip:!express,timeout:10000}, async()=>{
  const {makeWebApp}=require('../services/demoWebServer');const http=require('node:http');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fv-web-fixture-'));fs.writeFileSync(path.join(root,'index.html'),'<html>fixture</html>');
  const app=express();app.use(express.json());
  const signed=sign({id_usuario:7,id_rol:2,nombre_rol:'Asesor',token_version:0,sid:ledger.newSid()},secret,{jwtid:ledger.newSid()});
  app.post('/api/login/login',(req,res)=>res.json({token:req.fvWebCookie.issue(signed)}));
  app.get('/api/client',(req,res)=>res.json({ok:req.headers.authorization==='Bearer '+signed}));
  app.get('/uploads/f.pdf',(req,res)=>res.type('application/pdf').send('%PDF-fixture'));
  const server=http.createServer(makeWebApp(express,app,root,secret));
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    function request(p,method='GET',headers={},body){return new Promise((resolve,reject)=>{
      const q=http.request({host:'127.0.0.1',port:server.address().port,path:p,method,headers:{Host:'localhost:5500',...headers}},r=>{let text='';r.on('data',c=>text+=c);r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,text}));});q.setTimeout(3000,()=>q.destroy(Error('timeout')));q.on('error',reject);q.end(body);
    });}
    const index=await request('/');assert.equal(index.status,200);assert.match(index.text,/fixture/);assert.equal(index.headers['x-frame-options'],'DENY');
    const login=await request('/api/login/login','POST',{Origin:ORIGIN,'Content-Type':'application/json'},'{}');assert.equal(login.status,200);
    const descriptor=JSON.parse(login.text).token,cookie=login.headers['set-cookie'][0].split(';')[0];
    assert.equal((await request('/api/client')).status,401);
    const pair={Authorization:'Bearer '+descriptor,Cookie:cookie};const r=await request('/api/client','GET',pair);assert.equal(r.status,200);assert.equal(JSON.parse(r.text).ok,true);
    assert.equal((await request('/uploads/f.pdf','GET',pair)).text,'%PDF-fixture');
    assert.equal((await request('/api/inexistente','GET',pair)).status,404);
    assert.equal((await request('/api/client','GET',{...pair,Host:'evil.invalid'})).status,403);
  } finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));fs.rmSync(root,{recursive:true,force:true});}
});

test('Pestana anterior con cookie de otra sesion no revoca ni borra la cookie nueva',async()=>{
 const f=fixture(),w=browser(f),a=await w.login(),b=await w.login();const n=f.events.length;
 for(const method of ['GET','PATCH']){
  const r=await w.request({method,descriptor:a.descriptor,cookie:b.cookie});assert.equal(r.code,401);assert.equal(r.body.code,'AUTH_WEB_SESSION_CHANGED');assert.equal(r.headers['Set-Cookie'],undefined);
 }
 const out=await w.logout({descriptor:a.descriptor,cookie:b.cookie});assert.equal(out.code,401);assert.equal(out.body.code,'AUTH_WEB_SESSION_CHANGED');assert.equal(out.headers['Set-Cookie'],undefined);assert.equal(f.events.length,n);
 assert.equal((await w.request(pair(b))).code,200);
});
test('Descriptor valido sin cookie distingue sesion web cambiada de credencial manipulada',async()=>{
 const f=fixture(),w=browser(f),a=await w.login();const missing=await w.request({descriptor:a.descriptor});assert.equal(missing.body.code,'AUTH_WEB_SESSION_CHANGED');
 const invalid=await w.request({descriptor:a.descriptor+'x',cookie:a.cookie});assert.equal(invalid.body.code,'AUTH_TOKEN_INVALID');assert.equal(invalid.entered,0);
});
