'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const {createWebCookieSession, ORIGIN} = require('./webCookieSession');
const {isLocalDemo} = require('../middleware/browserSecurity');

const loopback = new Set(['127.0.0.1','::1','::ffff:127.0.0.1']);
const CSP_REPORT = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
function checkEnvironment(env) {
  if (env.FV_DEMO_WEB_COOKIE_MODE !== '1' || !isLocalDemo(env) || env.DISABLE_SCHEDULER !== 'true' ||
      !env.DB_USER || !env.JWT_SECRET || !/^\d+$/.test(String(env.DB_PORT)) || +env.DB_PORT < 1 || +env.DB_PORT > 65535) {
    throw Error('Modo cookies permitido exclusivamente en DEMO local, sin scheduler.');
  }
}
function validateConnection(row,env) {
  if (!row || row.db !== 'finanzas_verdes_demo' || !loopback.has(row.host) || Number(row.port) !== Number(env.DB_PORT) || row.role !== env.DB_USER) {
    throw Error('No se confirmo la conexion efectiva a DEMO local.');
  }
}
function validateBuild(dir, tempRoot = os.tmpdir()) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('Falta compilacion temporal DEMO.');
  const root=fs.realpathSync(dir), parent=fs.realpathSync(tempRoot);
  const norm=x=>process.platform==='win32'?x.toLowerCase():x;
  if (norm(path.dirname(root))!==norm(parent) || !/^FV_WebCookies_DEMO_[a-f0-9]{32}$/.test(path.basename(root)) || fs.lstatSync(dir).isSymbolicLink()) throw Error('Ruta de compilacion no autorizada.');
  for(const name of ['index.html','main.dart.js','flutter_bootstrap.js']) {
    const f=fs.lstatSync(path.join(root,name));
    if (!f.isFile() || f.isSymbolicLink() || f.size===0) throw Error('Compilacion temporal incompleta.');
  }
  // Do not publish source maps, dotfiles, junctions or symlinks from the local build.
  function checkTree(folder){for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
    const child=path.join(folder,entry.name);
    if(entry.isSymbolicLink() || (entry.name.startsWith('.') && entry.name !== '.last_build_id') || /\.map$/i.test(entry.name))throw Error('Compilacion contiene un archivo no publicable.');
    if(entry.isDirectory())checkTree(child);else if(!entry.isFile())throw Error('Compilacion contiene un elemento no permitido.');
  }}
  checkTree(root);
  return root;
}
function apiPath(p) {return /^\/(?:api|uploads)(?:\/|$)/i.test(p);}
function webHeaders(_req,res,next) {
  res.set('Cache-Control','private, no-store');
  res.set('X-Content-Type-Options','nosniff');
  res.set('Referrer-Policy','no-referrer');
  res.set('X-Frame-Options','DENY');
  res.set('Content-Security-Policy',"frame-ancestors 'none'");
  res.set('Content-Security-Policy-Report-Only',CSP_REPORT);
  next();
}
function nativeOnly(req,res,app) {
  if (req.headers.origin !== undefined || req.headers['sec-fetch-site'] !== undefined) {
    res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'private, no-store'});
    res.end(JSON.stringify({error:'Usa el origen local de la prueba web'}));return;
  }
  app(req,res);
}
function makeWebApp(express,app,root,secret) {
  const web = express(); web.disable('x-powered-by');
  const {gate} = createWebCookieSession(secret);
  web.use((req,res,next)=>{
    if(req.headers.host !== 'localhost:5500')return res.status(403).json({error:'Host de prueba no autorizado'});
    if(apiPath(req.path))return gate(req,res,()=>app(req,res));
    return next();
  });
  web.use(webHeaders);
  web.use(express.static(root,{index:false,redirect:false,dotfiles:'deny',cacheControl:false,etag:false,lastModified:false}));
  web.use((req,res)=>{
    if (['GET','HEAD'].includes(req.method) && (req.path==='/' || (!path.posix.extname(req.path) && req.accepts('html'))))return res.sendFile(path.join(root,'index.html'),{cacheControl:false,etag:false,lastModified:false});
    return res.status(404).end();
  });
  return web;
}
async function listen(server,port) {
  await new Promise((resolve,reject)=>{
    const fail=e=>reject(e);server.once('error',fail);
    server.listen(port,'127.0.0.1',()=>{server.removeListener('error',fail);resolve();});
  });
}
async function verifyDemoConnection(pool,env=process.env) {
  checkEnvironment(env);
  const {rows:[row]}=await pool.query({text:'SELECT current_database() AS db,host(inet_server_addr()) AS host,inet_server_port() AS port,current_user AS role',query_timeout:10000});
  validateConnection(row,env);
}
async function startDemoWeb({app,express,pool,env=process.env}) {
  checkEnvironment(env);
  const root=validateBuild(env.FV_DEMO_WEB_BUILD_DIR);
  await verifyDemoConnection(pool,env);
  const web=http.createServer(makeWebApp(express,app,root,env.JWT_SECRET));
  const native=http.createServer((req,res)=>nativeOnly(req,res,app));
  try{await listen(native,4000);await listen(web,5500);}
  catch(e){native.close();web.close();throw e;}
  console.log('MODO WEB COOKIES - DEMO LOCAL. Origen: '+ORIGIN);
  console.log('API nativa local: puerto 4000. Navegador: puerto 5500. Scheduler deshabilitado.');
  return {web,native};
}
module.exports={startDemoWeb,verifyDemoConnection,checkEnvironment,validateConnection,validateBuild,apiPath,webHeaders,nativeOnly,makeWebApp};
