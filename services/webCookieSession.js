'use strict';
const crypto = require('node:crypto');

const COOKIE = '__Host-FV_DEMO_Web';
const ORIGIN = 'http://localhost:5500';
const MAX_AGE = 24 * 60 * 60;
const TYPE = 'fv-demo-web-descriptor-v1';
const header = Buffer.from(JSON.stringify({alg:'HS256',typ:'FV-WEB-DESCRIPTOR'})).toString('base64url');
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const hex64 = /^[a-f0-9]{64}$/;
const base64url = /^[A-Za-z0-9_-]+$/;
const maxLength = 3800;
function derive(secret, purpose) {
  if (typeof secret !== 'string' || !secret) throw Error('Secreto de sesion no configurado.');
  return crypto.createHmac('sha256', secret).update('FVE:DEMO:web-cookie:v1:' + purpose).digest();
}
function claimsOf(token) {
  if (typeof token !== 'string' || token.length > maxLength) throw Error('Credencial invalida.');
  const parts = token.split('.');
  if (parts.length !== 3 || !parts.every(p => base64url.test(p))) throw Error('Credencial invalida.');
  const c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (!c || !hex64.test(c.sid || '') || !hex64.test(c.jti || '') ||
      !Number.isSafeInteger(Number(c.id_usuario)) || Number(c.id_usuario) <= 0 ||
      !Number.isSafeInteger(Number(c.id_rol)) || Number(c.id_rol) <= 0 ||
      typeof c.nombre_rol !== 'string' || !c.nombre_rol.trim() ||
      !Number.isSafeInteger(c.token_version) || c.token_version < 0 ||
      !Number.isSafeInteger(c.exp) || !Number.isSafeInteger(c.iat) || c.exp <= c.iat) throw Error('Identidad invalida.');
  return c;
}
function sameSession(a,b) {
  return a.sid === b.sid && Number(a.id_usuario) === Number(b.id_usuario) &&
    Number(a.id_rol) === Number(b.id_rol) && a.nombre_rol === b.nombre_rol && a.token_version === b.token_version;
}
function readCookie(value) {
  if (typeof value !== 'string') return null;
  const matches = value.split(';').map(v => v.trim()).filter(v => v.startsWith(COOKIE + '='));
  if (matches.length !== 1) return null;
  const raw = matches[0].slice(COOKIE.length + 1);
  return raw.length <= maxLength && /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw) ? raw : null;
}
function cookieLine(value, age) {
  return `${COOKIE}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;
}
function createWebCookieSession(secret, origin = ORIGIN) {
  const key = derive(secret, 'encryption');
  const markerKey = derive(secret, 'descriptor');
  const aad = Buffer.from('FVE:DEMO:web-cookie:v1');
  const signature = value => crypto.createHmac('sha256', markerKey).update(value).digest('base64url');
  function makeDescriptor(c) {
    const payload = encode({kind:TYPE,id_usuario:c.id_usuario,id_rol:c.id_rol,nombre_rol:c.nombre_rol,
      token_version:c.token_version,sid:c.sid,jti:c.jti,iat:c.iat,exp:c.exp});
    return `${header}.${payload}.${signature(`${header}.${payload}`)}`;
  }
  function readDescriptor(raw) {
    const c = claimsOf(raw);
    const [h,p,s] = raw.split('.');
    const expected = signature(`${h}.${p}`);
    if (h !== header || c.kind !== TYPE || s.length !== expected.length ||
        !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected))) throw Error('Descriptor invalido.');
    return c;
  }
  function seal(token) {
    const nonce = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(token,'utf8'), cipher.final()]);
    const value = ['v1',nonce.toString('base64url'),ciphertext.toString('base64url'),cipher.getAuthTag().toString('base64url')].join('.');
    if (value.length > maxLength) throw Error('Credencial demasiado extensa.');
    return value;
  }
  function open(value) {
    const [version,n,c,t,...rest] = value.split('.');
    if (version !== 'v1' || rest.length || ![n,c,t].every(x=>typeof x==='string'&&base64url.test(x))) throw Error('Cookie invalida.');
    const nonce=Buffer.from(n,'base64url'), tag=Buffer.from(t,'base64url');
    if (nonce.length!==12 || tag.length!==16) throw Error('Cookie invalida.');
    const decipher = crypto.createDecipheriv('aes-256-gcm',key,nonce);
    decipher.setAAD(aad); decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(c,'base64url')),decipher.final()]).toString('utf8');
  }
  function invalid(res) { return res.status(401).json({error:'Sesion web no valida. Inicia sesion nuevamente.',code:'AUTH_TOKEN_INVALID'}); }
  function changed(res) { return res.status(401).json({error:'La sesión web cambió en otra pestaña. No se ejecutó la operación.',code:'AUTH_WEB_SESSION_CHANGED'}); }
  function gate(req,res,next) {
    res.set('Cache-Control','private, no-store');
    res.set('X-Content-Type-Options','nosniff');
    res.set('Referrer-Policy','no-referrer');
    const method = String(req.method).toUpperCase();
    const safe = method === 'GET' || method === 'HEAD';
    const requestOrigin = req.headers.origin;
    const fetchSite = req.headers['sec-fetch-site'];
    if ((requestOrigin !== undefined && requestOrigin !== origin) ||
        (fetchSite !== undefined && fetchSite !== 'same-origin') ||
        (!safe && requestOrigin !== origin)) {
      return res.status(403).json({error:'Origen de sesion web no autorizado'});
    }
    const pathname = req.path.toLowerCase().replace(/\/+$/,'');
    const login = method === 'POST' && pathname === '/api/login/login';
    const logout = method === 'POST' && pathname === '/api/login/logout';
    if (login && !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      return res.status(415).json({error:'Formato de autenticacion no admitido'});
    }
    const authorization = req.headers.authorization;
    // Only this local web listener can issue or clear the browser cookie.
    req.fvWebCookie = {
      issue(token) {
        const c = claimsOf(token);
        const descriptor = makeDescriptor(c);
        res.set('Set-Cookie',cookieLine(seal(token),MAX_AGE));
        return descriptor;
      },
      clear() { res.set('Set-Cookie',cookieLine('',0)); },
    };
    if (authorization === undefined && (login || (safe && (pathname === '/api/ping' || pathname === '/api/services' || pathname.startsWith('/api/services/'))))) {
      // New login never uses an ambient cookie as authorization.
      delete req.headers.cookie;
      return next();
    }
    const match = /^Bearer\s+(\S+)$/i.exec(String(authorization || ''));
    if (!match) return invalid(res);
    try {
      const descriptor = readDescriptor(match[1]);
      const cookie = readCookie(req.headers.cookie);
      if (!cookie) return changed(res);
      const token = open(cookie);
      const c = claimsOf(token);
      if (!sameSession(descriptor,c)) return changed(res);
      // A stale descriptor cannot perform operations under the new cookie.
      // Renewal requires the same password and logout only revokes the session.
      if (descriptor.jti !== c.jti && !login && !logout) {
        return res.status(401).json({error:'El token fue renovado',code:'AUTH_TOKEN_REPLACED'});
      }
      req.headers.authorization = 'Bearer ' + token;
      delete req.headers.cookie;
    } catch (_) { return invalid(res); }
    // The original JWT middleware and ledger still validate signature, expiry,
    // revocation, account, role and record permissions. Never authorize here.
    return next();
  }
  return {gate};
}
module.exports = {createWebCookieSession, COOKIE, ORIGIN, MAX_AGE};
