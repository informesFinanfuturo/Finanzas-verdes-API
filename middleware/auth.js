'use strict';
const jwt = require('jsonwebtoken');
const pool = require('../db');
const ledger = require('../services/authLedger');

async function auth(req, res, next) {
  const match = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  if (!match) return res.status(401).json({ error: 'Token Bearer requerido', code: 'AUTH_TOKEN_INVALID' });
  let decoded, expired = false;
  try { decoded = jwt.verify(match[1], process.env.JWT_SECRET, { algorithms: ['HS256'] }); }
  catch (err) {
    if (err?.name !== 'TokenExpiredError') return res.status(401).json({ error: 'Token invalido', code: 'AUTH_TOKEN_INVALID' });
    // Verify signature again, ignoring expiration ONLY to check account/version.
    // An expired token will never reach next() or execute a controller.
    try { decoded = jwt.verify(match[1], process.env.JWT_SECRET, { algorithms: ['HS256'], ignoreExpiration: true }); expired = true; }
    catch (_) { return res.status(401).json({ error: 'Token invalido', code: 'AUTH_TOKEN_INVALID' }); }
  }
  const id = Number(decoded?.id_usuario);
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(decoded?.exp)) {
    return res.status(401).json({ error: 'Identidad invalida', code: 'AUTH_TOKEN_INVALID' });
  }
  try {
    // Los claims de rol del JWT pueden estar desactualizados. Solo se confia
    // en los atributos del usuario/rol actuales en PostgreSQL.
    const r = await pool.query(`
      SELECT u.id_usuario, u.id_rol, u.estado, u.estado_acceso,
             u.token_version, u.must_change_password,
             u.locked_until, ro.nombre_rol, ro.estado AS estado_rol,
             COALESCE(m.epoch,0) AS mfa_epoch, COALESCE(m.enabled,FALSE) AS mfa_enabled
      FROM public.usuario u JOIN public.rol ro ON ro.id_rol = u.id_rol
      LEFT JOIN public.usuario_mfa m ON m.id_usuario = u.id_usuario
      WHERE u.id_usuario = $1
    `, [id]);
    const u = r.rows[0];
    if (!u || String(u.estado).toLowerCase() !== 'activo' ||
        String(u.estado_acceso).toLowerCase() !== 'activo' ||
        String(u.estado_rol).toLowerCase() !== 'activo' ||
        (u.locked_until && new Date(u.locked_until).getTime() > Date.now())) {
      return res.status(401).json({ error: 'Cuenta sin acceso vigente', code: 'AUTH_ACCOUNT_DISABLED' });
    }
    if (Number(decoded.token_version ?? 0) !== Number(u.token_version ?? 0)) {
      return res.status(401).json({ error: 'La sesion fue revocada', code: 'AUTH_SESSION_REVOKED' });
    }
    if (Number(decoded.id_rol) !== Number(u.id_rol)) {
      return res.status(401).json({ error: 'El rol de la sesion cambio', code: 'AUTH_SESSION_REVOKED' });
    }
    const epoch=decoded.mfa_epoch===undefined?0:decoded.mfa_epoch;
    if (!Number.isSafeInteger(epoch)||epoch!==Number(u.mfa_epoch??0)||(u.mfa_enabled===true&&decoded.mfa_verified!==true)) {
      return res.status(401).json({error:'La configuración de seguridad cambió. Inicia sesión nuevamente.',code:'AUTH_SESSION_REVOKED'});
    }
    let ref;
    try { ref = ledger.sessionRef(process.env.JWT_SECRET, match[1], decoded); }
    catch (_) { return res.status(401).json({ error: 'Token invalido', code: 'AUTH_TOKEN_INVALID' }); }
    const state = await ledger.readSession(pool, id, ref);
    if (state === 'revoked') {
      return res.status(401).json({ error: 'La sesion fue cerrada', code: 'AUTH_SESSION_REVOKED' });
    }
    if (state === 'replaced') {
      if (Number(decoded.id_rol) !== Number(u.id_rol) || u.must_change_password) {
        return res.status(401).json({ error: 'La sesion cambio', code: 'AUTH_SESSION_REVOKED' });
      }
      return res.status(401).json({ error: 'El token fue renovado', code: 'AUTH_TOKEN_REPLACED' });
    }
    if (expired) {
      if (Number(decoded.id_rol) !== Number(u.id_rol) || u.must_change_password) {
        return res.status(401).json({ error: 'La sesion cambio. Inicia sesion nuevamente.', code: 'AUTH_SESSION_REVOKED' });
      }
      return res.status(401).json({ error: 'La sesion expiro', code: 'AUTH_TOKEN_EXPIRED' });
    }
    const isOwnPasswordChange = req.method === 'PUT' &&
      req.originalUrl.split('?')[0] === '/api/user/me/password';
    if (u.must_change_password && !isOwnPasswordChange) {
      return res.status(403).json({ error: 'Debe actualizar su contrasena' });
    }
    req.user = { ...decoded, id_usuario: u.id_usuario,
      id_rol: u.id_rol, nombre_rol: u.nombre_rol };
    next();
  } catch (err) {
    console.error('Error comprobando estado de la sesion:', err?.code || err?.name || 'Error');
    return res.status(503).json({ error: 'No se pudo validar la sesion' });
  }
}
module.exports = auth;
