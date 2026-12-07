'use strict';

const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const localDbHosts = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1']);
const demoOrigins = Object.freeze([...localHosts].flatMap(host => [5500, 4000].map(port => `http://${host}:${port}`)));

function isLocalDemo(env) {
  return env.DB_NAME === 'finanzas_verdes_demo' &&
    localDbHosts.has(String(env.DB_HOST || '').toLowerCase()) &&
    String(env.NODE_ENV || '').toLowerCase() !== 'production';
}

function parseOrigin(value) {
  if (typeof value !== 'string' || !value || value === 'null' || value === '*') return null;
  try {
    const url = new URL(value);
    if (url.origin !== value || url.username || url.password ||
        !['https:', 'http:'].includes(url.protocol)) return null;
    if (url.protocol === 'http:' && !localHosts.has(url.hostname)) return null;
    return url.origin;
  } catch (_) { return null; }
}

function createBrowserPolicy(env = process.env) {
  const demo = isLocalDemo(env);
  const configured = env.FV_WEB_ALLOWED_ORIGINS;
  const explicit = configured !== undefined;
  const allowed = new Set(demo ? demoOrigins : []);
  if (explicit) {
    const values = String(configured).split(',').map(v => v.trim());
    for (const value of values) {
      const origin = parseOrigin(value);
      if (!origin) throw new Error('FV_WEB_ALLOWED_ORIGINS contiene un origen no valido.');
      allowed.add(origin);
    }
  }
  const restricted = demo || explicit;
  // Outside local DEMO the legacy CORS policy is preserved until the real
  // deployment origins and TLS topology are verified. Never enable credentials.
  function permits(origin) {
    return origin === undefined || (typeof origin === 'string' && allowed.has(origin));
  }
  function enforceOrigin(req, res, next) {
    if (restricted && !permits(req.headers.origin)) {
      res.vary('Origin');
      return res.status(403).json({ error: 'Origen web no autorizado' });
    }
    return next();
  }
  const corsOptions = restricted ? {
    origin: (origin, callback) => callback(null, origin !== undefined && permits(origin)),
    credentials: false,
  } : {};
  return { restricted, demo, permits, enforceOrigin, corsOptions };
}

function responseSecurity(req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer');
  // Prevent HTTP caches from retaining authenticated data, token responses,
  // private downloads and error bodies. Do not change public CIIU/ping caching.
  const pathname = req.path;
  const isPublic = pathname === '/api/ping' || pathname === '/api/services' || pathname.startsWith('/api/services/');
  if (!isPublic) res.set('Cache-Control', 'private, no-store');
  return next();
}

module.exports = { createBrowserPolicy, responseSecurity, parseOrigin, isLocalDemo };
