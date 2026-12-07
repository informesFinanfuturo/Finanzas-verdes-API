'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const crypto=require('node:crypto');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const mfa=require('../services/mfa');const ledger=require('../services/authLedger');
const secret='fixture-only-0123456789-not-a-real-secret';const pw='fixture-password';const empty=mfa.stateOf(null);
const seed=Buffer.from('12345678901234567890');
const now=1800000000000,step=Math.floor(now/30000);
const sid='a'.repeat(64);
function getTicket(state=empty){return mfa.setup(secret,7,3,sid,state,'demo@example.invalid',now);}
function decodeSeed(ticket){return Buffer.from(mfa.open(secret,'enrollment',7,ticket).seed,'hex');}
function makeState(){const x=getTicket(),value=mfa.enrollment(secret,7,3,sid,empty,x.ticket,mfa.hotp(decodeSeed(x.ticket),step),now);return {x,state:mfa.stateOf({epoch:value.epoch,enabled:true,sealed_secret:value.sealed,last_step:String(value.step),recovery_hashes:value.hashes})};}
test('RFC 4226 y 6238: HMAC SHA1, codigos de referencia y contador de 64 bits',()=>{
 assert.deepEqual(Array.from({length:10},(_,i)=>mfa.hotp(seed,i)),['755224','287082','359152','969429','338314','254676','287922','162583','399871','520489']);
 for(const [time,want] of [[59,'94287082'],[1111111109,'07081804'],[1111111111,'14050471'],[1234567890,'89005924'],[2000000000,'69279037'],[20000000000,'65353130']])assert.equal(mfa.hotp(seed,Math.floor(time/30),8),want);
 assert.equal(mfa.base32(Buffer.from('foobar')),'MZXW6YTBOI');
});
test('Ventana de un paso, limite monotono y formato estricto',()=>{
 for(const d of [-1,0,1])assert.equal(mfa.acceptedStep(seed,mfa.hotp(seed,step+d),step-2,now),step+d);
 assert.equal(mfa.acceptedStep(seed,mfa.hotp(seed,step),step,now),null);
 assert.equal(mfa.acceptedStep(seed,mfa.hotp(seed,step-2),-1,now),null);
 for(const v of [null,123456,'1234567',' 123456','1e5','123456\n',{}])assert.equal(mfa.acceptedStep(seed,v,-1,now),null);
});
test('Configuracion no almacena clave ni recuperaciones en claro y vincula ticket a usuario, sesion, version y revision',()=>{
 const x=getTicket(),bytes=decodeSeed(x.ticket),code=mfa.hotp(bytes,step);
 assert.match(x.secret,/^[A-Z2-7]{32}$/);assert.match(x.uri,/^otpauth:\/\/totp\//);assert.equal(x.codes.length,10);assert.equal(new Set(x.codes).size,10);
 for(const c of x.codes)assert.match(c,/^[A-F0-9]{8}(?:-[A-F0-9]{8}){3}$/);
 const value=mfa.enrollment(secret,7,3,sid,empty,x.ticket,code,now);assert.equal(value.step,step);assert.equal(value.epoch,1);
 const string=JSON.stringify(value);assert(!string.includes(x.secret));for(const c of x.codes)assert(!string.includes(c.replace(/-/g,'')));
 assert.throws(()=>mfa.open(secret,'seed',8,value.sealed));assert.throws(()=>mfa.open(secret,'enrollment',7,value.sealed));
 for(const [id,version,session,state,time] of [[8,3,sid,empty,now],[7,4,sid,empty,now],[7,3,'b'.repeat(64),empty,now],[7,3,sid,{...empty,epoch:2},now],[7,3,sid,empty,now+600000]])assert.equal(mfa.enrollment(secret,id,version,session,state,x.ticket,code,time),null);
 const parts=x.ticket.split('.');parts[2]=(parts[2][0]==='A'?'B':'A')+parts[2].slice(1);assert.equal(mfa.enrollment(secret,7,3,sid,empty,parts.join('.'),code,now),null);
 assert.throws(()=>mfa.setup('short',7,3,sid,empty,'test',now));
});
test('Recuperaciones de 128 bits y TOTP se consumen una sola vez; sin cambio si codigo invalido',async()=>{
 const {x,state}=makeState();let stored=state,writes=0;
 const db={query:async(sql,args)=>{assert.match(sql,/WHERE id_usuario=\$1 AND epoch=\$2 AND enabled=TRUE/);writes++;stored={...stored,last_step:args[2],recovery_hashes:args[3]};return {rowCount:1};}};
 const code=x.codes[0];assert.equal(await mfa.consume(db,secret,7,stored,code,now),'recovery');assert.equal(stored.recovery_hashes.length,9);
 assert.equal(await mfa.consume(db,secret,7,stored,code,now),null);assert.equal(writes,1);
 const next=mfa.hotp(decodeSeed(x.ticket),step+1);assert.equal(await mfa.consume(db,secret,7,stored,next,now+30000),'totp');assert.equal(await mfa.consume(db,secret,7,stored,next,now+30000),null);assert.equal(writes,2);
 await assert.rejects(mfa.consume({query:async()=>({rowCount:0})},secret,7,stored,x.codes[1],now));
});
test('Estado incoherente falla cerrado y revision MFA no depende de token_version',()=>{
 assert.equal(mfa.sessionMatches({},empty),true);const {state}=makeState();assert.equal(mfa.sessionMatches({},state),false);assert.equal(mfa.sessionMatches({mfa_epoch:1},state),false);assert.equal(mfa.sessionMatches({mfa_epoch:1,mfa_verified:true},state),true);assert.equal(mfa.sessionMatches({mfa_epoch:'1',mfa_verified:true},state),false);
 for(const change of [{epoch:0},{sealed_secret:null},{last_step:null},{recovery_hashes:['bad']},{recovery_hashes:[state.recovery_hashes[0],state.recovery_hashes[0]]}])assert.throws(()=>mfa.stateOf({...state,...change}));
});
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function sign(claims,key,opts={}){const at=Math.floor(Date.now()/1000),text=encode({alg:'HS256',typ:'JWT'})+'.'+encode({...claims,iat:at,exp:at+(opts.expiresIn||10800),...(opts.jwtid?{jti:opts.jwtid}:{})});return text+'.'+crypto.createHmac('sha256',key).update(text).digest('base64url');}
function verify(token,key,opts={}){const [a,b,c,...rest]=token.split('.');if(rest.length||c!==crypto.createHmac('sha256',key).update(a+'.'+b).digest('base64url'))throw Error('Invalid');const value=JSON.parse(Buffer.from(b,'base64url'));if(!opts.ignoreExpiration&&value.exp<=Math.floor(Date.now()/1000))throw Object.assign(Error('Expired'),{name:'TokenExpiredError'});return value;}
const jwt={sign,verify};
function load(file,deps){const filename=path.join(__dirname,'..',file),m={exports:{}};vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module:m,exports:m.exports,require:n=>{if(n in deps)return deps[n];throw Error('Unexpected dependency '+n);},process:{env:{JWT_SECRET:secret}},Date,console:{error(){}}},{filename});return m.exports;}
function response(){return {code:200,body:null,headers:{},status(n){this.code=n;return this;},json(x){this.body=x;return this;},set(k,v){this.headers[k]=v;return this;},end(){return this;}};}
function fixture(role='administrador'){
 const user={id_usuario:7,id_rol:1,nombre_rol:role,email:'demo@example.invalid',nombre_usuario:'Demo',documento:'TEST',password_hash:'fixture',token_version:3,must_change_password:false,estado:'activo',estado_acceso:'activo',estado_rol:'activo'};
 let factor=null,failAudit=false,scope='finanzas_verdes_demo',snapshot=null;const events=[],queries=[];
 const db={async query(sql,args=[]){queries.push({sql,args});
  if(sql==='BEGIN'){snapshot={factor:structuredClone(factor),events:events.length};return {rows:[]};}
  if(sql==='ROLLBACK'){factor=snapshot.factor;events.splice(snapshot.events);return {rows:[]};}
  if(/^(COMMIT|SET LOCAL|SELECT pg_advisory_xact_lock)/.test(sql))return {rows:[]};
  if(sql.includes('current_database()'))return {rows:[{db:scope,host:'127.0.0.1'}]};
  if(sql.includes('WITH last_success')){const last=events.findLastIndex(e=>['LOGIN_EXITOSO','RENOVACION_EXITOSA'].includes(e.action));const fails=events.slice(last+1).filter(e=>e.action==='LOGIN_FALLIDO').length;return {rows:[{account5:fails,account30:fails,account120:fails,source5:0}]};}
  if(sql.includes('INSERT INTO public.audit_log')){if(failAudit)throw Error('audit fail');const action=args[1];events.push({action,data:JSON.parse(args.at(-1)),id:args.length===3?args[0]:args[3]});return {rows:[]};}
  if(sql.includes('SELECT accion,datos_nuevos')){const e=events.filter(e=>e.id===args[1]&&e.data.sesion===args[2]&&['LOGIN_EXITOSO','RENOVACION_EXITOSA','CERRAR_SESION'].includes(e.action)).at(-1);return {rows:e?[{accion:e.action,token:e.data.token}]:[]};}
  if(sql.includes('SELECT email FROM public.usuario'))return {rows:[{email:user.email}]};
  if(sql.includes('WHERE u.email=$1'))return {rows:args[0]===user.email?[{...user}]:[]};
  if(sql.includes('WHERE u.id_usuario=$1')&&sql.includes('FOR UPDATE OF u'))return {rows:[{...user}]};
  if(sql.includes('WHERE u.id_usuario = $1'))return {rows:[{...user,mfa_epoch:factor?.epoch??0,mfa_enabled:factor?.enabled??false}]};
  if(sql.includes('FROM public.usuario_mfa WHERE'))return {rows:factor?[structuredClone(factor)]:[]};
  if(sql.includes('INSERT INTO public.usuario_mfa')){factor={epoch:args[1],enabled:true,sealed_secret:args[2],last_step:args[3],recovery_hashes:args[4]};return {rowCount:1};}
  if(sql.includes('UPDATE public.usuario_mfa SET last_step=')){factor={...factor,last_step:args[2],recovery_hashes:args[3]};return {rowCount:1};}
  if(sql.includes('UPDATE public.usuario_mfa SET epoch=')){factor={epoch:factor.epoch+1,enabled:false,sealed_secret:null,last_step:null,recovery_hashes:[]};return {rowCount:1};}
  if(sql.includes('UPDATE public.usuario SET last_login_at'))return {rows:[]};
  if(sql.includes('SELECT id_usuario FROM public.usuario'))return {rows:[user]};
  throw Error('Unexpected SQL '+sql);
 },async connect(){return {query:db.query,release(){}};}};
 const deps={'../db':db,'../services/authLedger':ledger,'../services/mfa':mfa,'bcrypt':{compare:async(p)=>p===pw},'jsonwebtoken':jwt,'../services/sessionPolicy':{tokenSeconds:async()=>10800}};
 const loginController=load('controllers/login.controller.js',deps),config=load('controllers/mfa.controller.js',deps),auth=load('middleware/auth.js',deps);
 function req(token,body={},method='POST',url='/api/login/login'){return {headers:token?{authorization:'Bearer '+token}:{},body,method,originalUrl:url,socket:{remoteAddress:'127.0.0.1'}};}
 async function login(code,token,password=pw){const r=response();await loginController.loginUser(req(token,{email:user.email,password,...(code!==undefined?{mfa_code:code}:{})}),r);return r;}
 async function access(token){const r=response();let allowed=false;await auth(req(token,{},'GET','/api/client'),r,()=>{allowed=true;});return {allowed,r};}
 async function manage(token,op,body={}){const r=response(),q=req(token,{password:pw,...body},op==='status'?'GET':'POST','/api/login/mfa/'+op);let entered=false;await auth(q,r,()=>{entered=true;});if(entered)await config[op](q,r);return r;}
 return {user,db,events,queries,login,access,manage,factor:()=>factor,fail:()=>failAudit=true,scope:s=>scope=s};
}
async function enroll(f){const a=await f.login();assert.equal(a.code,200);const token=a.body.token;const r=await f.manage(token,'start');assert.equal(r.code,200);const data=r.body,raw=decodeSeed(data.ticket),code=mfa.hotp(raw,Math.floor(Date.now()/30000));const confirmed=await f.manage(token,'confirm',{ticket:data.ticket,mfa_code:code,codes_saved:true});assert.equal(confirmed.code,200);return {token,data,raw,code};}
test('Ciclo integral: enrolamiento voluntario, sesion previa revocada, MFA obligatorio solo si activado, renovacion y desactivacion',async t=>{
 let clock=now;t.mock.method(Date,'now',()=>clock);const f=fixture();const {token,data,raw,code}=await enroll(f);
 assert.equal(f.user.token_version,3);assert.equal((await f.access(token)).r.body.code,'AUTH_SESSION_REVOKED');
 const missing=await f.login();assert.equal(missing.code,428);assert.equal(missing.body.code,'MFA_REQUIRED');assert.equal(missing.body.token,undefined);assert.equal((await f.login(code)).body.code,'MFA_INVALID');
 clock+=30000;const a=await f.login(mfa.hotp(raw,Math.floor(clock/30000)));assert.equal(a.code,200);assert.equal(a.body.user.mfa_enabled,true);assert.equal((await f.access(a.body.token)).allowed,true);
 assert.equal((await f.login(undefined,a.body.token)).body.code,'MFA_REQUIRED');clock+=30000;
 const b=await f.login(mfa.hotp(raw,Math.floor(clock/30000)),a.body.token);assert.equal(b.code,200);assert.equal(verify(b.body.token,secret).sid,verify(a.body.token,secret).sid);assert.equal((await f.access(a.body.token)).r.body.code,'AUTH_TOKEN_REPLACED');
 const c=await f.manage(b.body.token,'disable',{mfa_code:data.codes[0]});assert.equal(c.code,200);assert.equal(f.factor().enabled,false);assert.equal((await f.access(b.body.token)).r.body.code,'AUTH_SESSION_REVOKED');
 const d=await f.login();assert.equal(d.code,200);assert.equal(d.body.user.mfa_enabled,false);assert.equal(verify(d.body.token,secret).mfa_epoch,2);assert.equal((await f.access(d.body.token)).allowed,true);
 const audits=JSON.stringify(f.events);assert(!audits.includes(data.secret));assert(!audits.includes(data.codes[0]));assert(!audits.includes(pw));assert(f.events.some(e=>e.action==='MFA_ACTIVADO'));assert(f.events.some(e=>e.action==='MFA_DESACTIVADO'));
});
test('No revela MFA con contrasena incorrecta; intentos fallidos limitados',async t=>{
 t.mock.method(Date,'now',()=>now);const f=fixture();await enroll(f);assert.equal((await f.login(undefined,undefined,'wrong')).code,401);
 for(let i=0;i<4;i++)assert.equal((await f.login('invalid')).code,401);assert.equal((await f.login()).code,429);
});
test('No permite configurar desde otros roles, otro ambiente, sin password o sin guardar codigos',async t=>{
 t.mock.method(Date,'now',()=>now);const a=fixture('asesor'),b=fixture();const at=(await a.login()).body.token,bt=(await b.login()).body.token;
 assert.equal((await a.manage(at,'start')).code,403);assert.equal((await b.manage(bt,'start',{password:'wrong'})).code,400);
 b.scope('finanzas_verdes_dev');assert.equal((await b.manage(bt,'start')).code,403);b.scope('finanzas_verdes_demo');
 const s=(await b.manage(bt,'start')).body;assert.equal((await b.manage(bt,'confirm',{ticket:s.ticket,mfa_code:mfa.hotp(decodeSeed(s.ticket),step),codes_saved:false})).code,400);assert.equal(b.factor(),null);
});
test('Desactivacion no se autoriza solo con contrasena; recuperacion de un solo uso y MFA persiste tras cambio de rol',async t=>{
 t.mock.method(Date,'now',()=>now);const f=fixture();const {data}=await enroll(f);const a=await f.login(data.codes[0]);assert.equal(a.code,200);assert.equal((await f.login(data.codes[0])).code,401);assert.equal(f.factor().recovery_hashes.length,9);
 assert.equal((await f.manage(a.body.token,'disable')).code,400);assert.equal(f.factor().enabled,true);f.user.nombre_rol='asesor';f.user.id_rol=2;
 assert.equal((await f.login()).body.code,'MFA_REQUIRED');const b=await f.login(data.codes[1]);assert.equal(b.code,200);assert.equal((await f.manage(b.body.token,'disable',{mfa_code:data.codes[2]})).code,200);
});
test('Fallo de auditoria revierte activacion y no se informa exito',async t=>{
 t.mock.method(Date,'now',()=>now);const f=fixture();const token=(await f.login()).body.token;const data=(await f.manage(token,'start')).body;f.fail();
 assert.equal((await f.manage(token,'confirm',{ticket:data.ticket,codes_saved:true,mfa_code:mfa.hotp(decodeSeed(data.ticket),step)})).code,503);assert.equal(f.factor(),null);assert.equal((await f.access(token)).allowed,true);assert(f.queries.some(q=>q.sql==='ROLLBACK'));
});
