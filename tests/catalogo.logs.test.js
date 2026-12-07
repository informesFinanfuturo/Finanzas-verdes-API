'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'controllers/catalogo.logs.controller.js'), 'utf8');
function handler(query) {
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', src)(name => {
    assert.equal(name, '../db'); return { query };
  }, mod, mod.exports);
  return mod.exports.getSyncLogs;
}
function response() { return { statusCode: 200, body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; } }; }
const example = { id_sincronizacion: '15', log_sync_id: '15', nivel: 'WARN', proveedor: 'Prueba', etapa: 'EXTRACCION', mensaje: 'Evento ficticio', detalle: { prueba: true }, created_at: '2026-12-01T00:00:00Z', secreto: 'no devolver' };
test('devuelve eventos existentes sin alterarlos y con campos permitidos', async () => {
  const res = response();
  await handler(async (sql, params) => {
    assert.match(sql, /LEFT JOIN public\.catalogo_sincronizacion_log/);
    assert.match(sql, /WHERE s\.id_sincronizacion = \$1/);
    assert.match(sql, /ORDER BY l\.created_at ASC/);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|ALTER)\b/i);
    assert.deepEqual(params, [15]);
    return { rows: [example] };
  })({ params: { id: '15' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.logs, [{ nivel: example.nivel, proveedor: example.proveedor, etapa: example.etapa, mensaje: example.mensaje, detalle: example.detalle, created_at: example.created_at }]);
});
test('sincronizacion existente sin eventos devuelve lista vacia', async () => {
  const res = response();
  await handler(async () => ({ rows: [{ id_sincronizacion: '15', log_sync_id: null }] }))({ params: { id: '15' } }, res);
  assert.deepEqual(res.body, { logs: [] });
});
test('sincronizacion inexistente devuelve 404', async () => {
  const res = response();
  await handler(async () => ({ rows: [] }))({ params: { id: '15' } }, res);
  assert.equal(res.statusCode, 404);
});
test('identificadores invalidos no consultan PostgreSQL', async () => {
  for (const id of ['0', '-1', '1.5', '15 OR 1=1', '1e2', '9007199254740992']) {
    const res = response();
    await handler(async () => { assert.fail('Consulta inesperada'); })({ params: { id } }, res);
    assert.equal(res.statusCode, 400);
  }
});
test('fallo de PostgreSQL devuelve JSON sin detalles internos', async () => {
  const res = response();
  await handler(async () => { throw Object.assign(new Error('dato privado'), { code: 'XX000' }); })({ params: { id: '15' } }, res);
  assert.equal(res.statusCode, 500);
  assert.doesNotMatch(JSON.stringify(res.body), /dato privado/);
});
test('ruta registrada y protegida por middleware de administrador', () => {
  const routes = fs.readFileSync(path.join(root, 'routes/catalogo.routes.js'), 'utf8');
  assert.match(routes, /router\.get\('\/sync\/:id\/logs', requireAdministrator, getSyncLogs\)/);
  assert.match(routes, /require\('\.\.\/controllers\/catalogo\.logs\.controller'\)/);
});
