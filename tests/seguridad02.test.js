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
function sign(claims,key,opts={}){const now=Math.floor(Date.now()/1000);
 const text=encode({alg:'HS256',typ:'JWT'})+'.'+encode({...claims,iat:now,exp:now+(opts.expiresIn??10800),...(opts.jwtid?{jti:opts.jwtid}:{})});
 return text+'.'+crypto.createHmac('sha256',key).update(text).digest('base64url');}
function verify(raw,key,opts={}){const [a,b,c,...tail]=raw.split('.');
 if(!a||!b||!c||tail.length||c!==crypto.createHmac('sha256',key).update(a+'.'+b).digest('base64url'))throw Error('invalid');
 const data=JSON.parse(Buffer.from(b,'base64url'));if(!opts.ignoreExpiration&&data.exp<=Math.floor(Date.now()/1000))throw Object.assign(Error('expired'),{name:'TokenExpiredError'});return data;}
const jwt={sign,verify};
const account={id_usuario:7,id_rol:2,nombre_rol:'Asesor',email:'demo@example.invalid',nombre_usuario:'Demo',documento:'TEST',telefono:null,password_hash:'fixture-hash',estado:'activo',estado_acceso:'activo',estado_rol:'activo',token_version:0,must_change_password:false};
function fixture(){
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
 const controller=load('controllers/login.controller.js',{'jsonwebtoken':jwt,'../db':db,'bcrypt':{compare:async(p,h)=>{compareCalls++;return p==='correct-fixture'&&h===user.password_hash;}},'../services/sessionPolicy':{tokenSeconds:async()=>10800},'../services/authLedger':ledger,'../services/mfa':require('../services/mfa')});
 const middleware=load('middleware/auth.js',{'jsonwebtoken':jwt,'../db':db,'../services/authLedger':ledger});
 async function login({email=user.email,password='correct-fixture',token,peer='127.0.0.1'}={}){const r=resp();await controller.loginUser({body:{email,password},headers:token===undefined?{}:{authorization:'Bearer '+token},socket:{remoteAddress:peer}},r);return r;}
 async function logout(token){const r=resp();await controller.logoutUser({headers:{authorization:'Bearer '+token}},r);return r;}
 async function auth(token){const r=resp();let entered=0;await middleware({headers:{authorization:'Bearer '+token},method:'GET',originalUrl:'/api/client'},r,()=>entered++);return {entered,r};}
 return {user,events,queries,db,login,logout,auth,counts:x=>{counts=x;},fail:()=>{fail=true;},compares:()=>compareCalls};
}
const claims={id_usuario:7,id_rol:2,nombre_rol:'Asesor',token_version:0};
const zero={account5:0,account30:0,account120:0,source5:0};
test('Normal login conserva contrato, agrega identidad aleatoria y auditoria sin credenciales',async()=>{const f=fixture();const r=await f.login();assert.equal(r.code,200);assert.equal(r.body.user.id_usuario,7);assert.equal(r.body.must_change_password,false);assert.match(verify(r.body.token,secret).sid,/^[a-f0-9]{64}$/);assert.equal((await f.auth(r.body.token)).entered,1);assert.equal(f.events.length,1);assert.equal(f.events[0].accion,'LOGIN_EXITOSO');const raw=JSON.stringify(f.events);for(const sensitive of ['correct-fixture',account.email,account.password_hash,r.body.token,'127.0.0.1'])assert.ok(!raw.includes(sensitive));assert.ok(f.queries.some(x=>x.sql==='COMMIT'));});
test('Cierre de una sesion no invalida otra sesion independiente de la misma cuenta',async()=>{const f=fixture();const a=(await f.login()).body.token,b=(await f.login()).body.token;assert.notEqual(a,b);assert.equal((await f.logout(a)).code,204);assert.equal((await f.auth(a)).r.body.code,'AUTH_SESSION_REVOKED');assert.equal((await f.auth(b)).entered,1);assert.equal((await f.logout(a)).code,204);assert.equal(f.events.filter(x=>x.accion==='CERRAR_SESION').length,1);});
test('Renovacion temprana conserva familia e invalida token anterior antes del controlador',async()=>{const f=fixture();const a=(await f.login()).body.token;const b=(await f.login({token:a})).body.token;assert.equal(verify(a,secret).sid,verify(b,secret).sid);assert.notEqual(a,b);assert.equal((await f.auth(a)).r.body.code,'AUTH_TOKEN_REPLACED');assert.equal((await f.auth(b)).entered,1);});
test('Respuesta perdida: reautenticar con token reemplazado y contrasena correcta emite un unico token vigente',async()=>{const f=fixture();const a=(await f.login()).body.token,b=(await f.login({token:a})).body.token,c=(await f.login({token:a})).body.token;for(const t of [a,b])assert.equal((await f.auth(t)).r.body.code,'AUTH_TOKEN_REPLACED');assert.equal((await f.auth(c)).entered,1);});
test('Cerrar sesion revoca la familia completa y no permite reabrirla con token anterior',async()=>{const f=fixture();const a=(await f.login()).body.token,b=(await f.login({token:a})).body.token;await f.logout(a);assert.equal((await f.auth(b)).r.body.code,'AUTH_SESSION_REVOKED');assert.equal((await f.login({token:a})).body.code,'AUTH_SESSION_REVOKED');assert.equal((await f.login()).code,200);});
test('JWT anterior al parche sigue valido y se convierte en familia al renovar',async()=>{const f=fixture();const a=sign(claims,secret);assert.equal((await f.auth(a)).entered,1);const b=(await f.login({token:a})).body.token;assert.equal((await f.auth(a)).r.body.code,'AUTH_TOKEN_REPLACED');assert.equal((await f.auth(b)).entered,1);});
test('JWT vencido autentico se puede renovar o cerrar pero no ejecutar controlador',async()=>{const f=fixture();const a=sign(claims,secret,{expiresIn:-1});assert.equal((await f.auth(a)).r.body.code,'AUTH_TOKEN_EXPIRED');const b=(await f.login({token:a})).body.token;assert.equal((await f.auth(b)).entered,1);assert.equal((await f.logout(a)).code,204);assert.equal((await f.auth(b)).r.body.code,'AUTH_SESSION_REVOKED');});
test('JWT con sid sin registro no obtiene acceso ni puede renovar',async()=>{const f=fixture();const a=sign({...claims,sid:ledger.newSid()},secret);assert.equal((await f.auth(a)).r.body.code,'AUTH_SESSION_REVOKED');assert.equal((await f.login({token:a})).body.code,'AUTH_SESSION_REVOKED');});
test('Token manipulado o de otra identidad no autoriza cierre ni renovacion ajena',async()=>{const f=fixture();const a=sign({...claims,id_usuario:8},secret);assert.equal((await f.login({token:a})).body.code,'AUTH_SESSION_REVOKED');assert.equal((await f.logout(a+'x')).code,401);assert.equal(f.events.length,0);});
test('Version revocada, rol cambiado o cuenta desactivada impiden renovacion',async()=>{for(const change of [{token_version:1},{id_rol:3},{must_change_password:true},{estado:'inactivo'}]){const f=fixture();const a=(await f.login()).body.token;Object.assign(f.user,change);assert.equal((await f.login({token:a})).code,401);assert.equal(f.events.filter(e=>e.accion==='RENOVACION_EXITOSA').length,0);}});
test('Cambio de rol rechaza token previo aunque siga vigente',async()=>{const f=fixture();const a=(await f.login()).body.token;f.user.id_rol=3;assert.equal((await f.auth(a)).r.body.code,'AUTH_SESSION_REVOKED');});
test('Limites de cuenta y origen: justo por debajo permitido, en el limite se rechaza sin bcrypt',async()=>{for(const [k,limit] of Object.entries(ledger.LIMITS)){const f=fixture();f.counts({...zero,[k]:limit-1});assert.equal((await f.login()).code,200);f.counts({...zero,[k]:limit});const before=f.compares();assert.equal((await f.login()).code,429);assert.equal(f.compares(),before);assert.equal(f.events.length,1);}});
test('Intento incorrecto y cuenta inexistente comparten respuesta y se registran sin actor falso',async()=>{const f=fixture();const a=await f.login({password:'incorrect-fixture'}),b=await f.login({email:'unknown@example.invalid'});assert.equal(a.code,401);assert.equal(b.code,401);assert.equal(a.body.error,b.body.error);assert.equal(f.compares(),2);assert.deepEqual(f.events.map(e=>[e.accion,e.actor,e.id]),[['LOGIN_FALLIDO',null,7],['LOGIN_FALLIDO',null,null]]);});
test('Limites no bloquean sesiones abiertas: solo se aplican a login',async()=>{const f=fixture();const a=(await f.login()).body.token;f.counts({...zero,account5:5});assert.equal((await f.login()).code,429);assert.equal((await f.auth(a)).entered,1);});
test('Origen no confia en cabeceras reenviadas y correo se normaliza para limitar',()=>{const a=ledger.attemptKeys(secret,' Demo@Example.Invalid ',{socket:{remoteAddress:'::ffff:127.0.0.1'},headers:{'x-forwarded-for':'1.2.3.4'}});const b=ledger.attemptKeys(secret,'demo@example.invalid',{socket:{remoteAddress:'127.0.0.1'}});assert.deepEqual(a,b);assert.notEqual(a.cuenta,a.origen);});
test('Intentos consultados tras bloqueo transaccional y acceso de cuenta bajo bloqueo de fila',async()=>{const f=fixture();await f.login();const q=f.queries.map(x=>x.sql);assert.equal(q[0],'BEGIN');assert.equal(q.filter(s=>s.includes('pg_advisory_xact_lock')).length,2);assert.ok(q.findIndex(s=>s.includes('WITH last_success'))>q.findLastIndex(s=>s.includes('pg_advisory_xact_lock')));assert.match(q.find(s=>s.includes('WHERE u.email=$1')),/FOR UPDATE OF u/);assert.match(q.find(s=>s.includes('WITH last_success')),/id_audit>\(SELECT id FROM last_success\)/);});
test('Fallo de auditoria impide emitir tokens o autorizar; no se simula exito de cierre',async()=>{const f=fixture();const a=(await f.login()).body.token;f.fail();assert.equal((await f.login()).code,503);assert.equal((await f.auth(a)).r.code,503);assert.equal((await f.logout(a)).code,503);assert.ok(f.queries.some(q=>q.sql==='ROLLBACK'));});
test('Conserva login y logout y agrega solo rutas MFA autenticadas',()=>{const mounted=[];const fn=()=>{},auth=()=>{};load('routes/login.routes.js',{'express':{Router:()=>({post:(...args)=>mounted.push(args),get:(...args)=>mounted.push(args)})},'../controllers/login.controller':{loginUser:fn,logoutUser:fn},'../middleware/auth':auth,'../controllers/mfa.controller':{status:fn,start:fn,confirm:fn,disable:fn}});assert.deepEqual(mounted.map(x=>x[0]),['/login','/logout','/mfa/status','/mfa/start','/mfa/confirm','/mfa/disable']);assert(mounted.slice(2).every(x=>x[1]===auth&&x[2]===fn));});
let realJwt;try{realJwt=require('jsonwebtoken');}catch(_){}
test('Compatibilidad con jsonwebtoken real: firma, expiracion y huella',{skip:!realJwt},()=>{const sid=ledger.newSid(),t=realJwt.sign({...claims,sid},secret,{algorithm:'HS256',expiresIn:90,jwtid:ledger.newSid()});const c=realJwt.verify(t,secret,{algorithms:['HS256']});assert.equal(c.sid,sid);assert.equal(ledger.sessionRef(secret,t,c).sid,sid);assert.throws(()=>realJwt.verify(t+'x',secret,{algorithms:['HS256']}));const expired=realJwt.sign(claims,secret,{expiresIn:-1});assert.throws(()=>realJwt.verify(expired,secret),{name:'TokenExpiredError'});assert.equal(realJwt.verify(expired,secret,{ignoreExpiration:true}).id_usuario,7);});
