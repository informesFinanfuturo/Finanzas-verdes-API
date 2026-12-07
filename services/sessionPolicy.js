'use strict';
const crypto = require('node:crypto');
const loopback = new Set(['localhost','127.0.0.1','::1','::ffff:127.0.0.1']);
const NORMAL_TTL = 3 * 60 * 60;

// The optional short TTL is a process-local test setting, never a request parameter.
async function tokenSeconds(db, env = process.env) {
  const raw = env.FV_DEMO_TOKEN_SECONDS;
  if (raw == null || raw === '') return NORMAL_TTL;
  if (env.DB_NAME !== 'finanzas_verdes_demo' ||
      !loopback.has(String(env.DB_HOST || '').toLowerCase()) ||
      String(env.NODE_ENV || '').toLowerCase() === 'production') return NORMAL_TTL;
  if (!/^\d+$/.test(String(raw)) || Number(raw) < 30 || Number(raw) > 300) {
    throw new Error('FV_DEMO_TOKEN_SECONDS debe estar entre 30 y 300 segundos.');
  }
  const {rows:[r]} = await db.query(`SELECT current_database() AS db,
    host(inet_server_addr()) AS host, inet_server_port() AS port`);
  if (!r || r.db !== 'finanzas_verdes_demo' || !loopback.has(r.host) ||
      Number(r.port) !== Number(env.DB_PORT)) {
    throw new Error('No se confirmo la base DEMO local para la prueba de token.');
  }
  return Number(raw);
}

// Separate the encryption-key domain from signing JWTs; no new credentials.
function draftKey(secret, identity, idMipyme) {
  if (!secret) throw new Error('No hay secreto de sesion configurado.');
  const data = [identity.id_usuario,identity.id_rol,identity.token_version ?? 0,idMipyme].map(Number);
  if (data.some((x,i)=>!Number.isSafeInteger(x)||x<(i===2?0:1))) throw new Error('Identidad de borrador invalida.');
  return crypto.createHmac('sha256',secret).update('FVE:borrador:clave:v1\0'+JSON.stringify(data)).digest('base64');
}
module.exports = { tokenSeconds, draftKey, NORMAL_TTL };
