'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dbFile = require.resolve('../db');
const controllerFile = require.resolve('../controllers/prospecto.gestion.controller');
let connection;
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { connect: async () => connection } };
delete require.cache[controllerFile];
const { actualizarDecision } = require(controllerFile);
function setup({ estado = 'nuevo', asesor = 1, existe = true, fail = null } = {}) {
  const calls = [];
  let released = false;
  connection = {
    async query(sql, values) {
      const q = sql.trim();
      calls.push({ q, values });
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return {};
      if (q.startsWith('SELECT') && q.includes('FOR UPDATE')) return { rowCount: existe ? 1 : 0, rows: existe ? [{ id_prospecto: 99, id_asesor_usuario: asesor, estado }] : [] };
      if (q.startsWith('UPDATE public.prospecto')) {
        assert.deepEqual(q.match(/\$1(?:::varchar)?/g), ['$1::varchar', '$1::varchar', '$1::varchar']);
        if (fail === 'update') throw Error('fallo simulado en UPDATE');
        return { rowCount: 1, rows: [{ id_prospecto: 99, estado: values[0], motivo_descarte: values[0] === 'descartado' ? values[1] : null, motivo_descarte_codigo: values[0] === 'descartado' ? values[2] : null }] };
      }
      if (q.startsWith('INSERT INTO public.prospecto_evento')) {
        if (fail === 'evento') throw Error('fallo simulado en historial');
        return { rowCount: 1, rows: [] };
      }
      throw Error('Consulta inesperada: ' + q);
    },
    release() { released = true; }
  };
  const res = { code: 200, data: null, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
  const req = { user: { id_usuario: 1 }, params: { idProspecto: 99 }, body: { decision: 'en_gestion' } };
  return { req, res, calls, released: () => released, update: () => calls.find(c => c.q.startsWith('UPDATE')), event: () => calls.find(c => c.q.startsWith('INSERT')), last: () => calls.at(-1)?.q };
}
test('SQL: las tres referencias al parametro 1 del UPDATE tienen tipo explicito uniforme', () => {
  const source = fs.readFileSync(controllerFile, 'utf8');
  const matches = source.match(/const nuevo = await db\.query\(`([\s\S]*?)`\s*,\s*\[/);
  assert.ok(matches);
  assert.match(matches[1], /estado = \$1::varchar,/);
  assert.equal((matches[1].match(/WHEN \$1::varchar = 'descartado'/g) || []).length, 2);
  assert.equal((matches[1].match(/\$1\b/g) || []).length, 3);
});
test('nuevo a en_gestion: guarda estado, evento y confirma transaccion', async () => {
  const s = setup(); await actualizarDecision(s.req, s.res);
  assert.equal(s.res.code, 200); assert.equal(s.res.data.actualizado, true); assert.equal(s.res.data.prospecto.estado, 'en_gestion');
  assert.equal(s.res.data.prospecto.motivo_descarte, null);
  assert.deepEqual(s.update().values, ['en_gestion', null, 'otro', 99]);
  assert.deepEqual(s.event().values, [99, JSON.stringify({ anterior: 'nuevo', nuevo: 'en_gestion', motivo: null }), 1]);
  assert.equal(s.last(), 'COMMIT'); assert.ok(s.released());
});
test('descarte: conserva motivo y codigo; registra evento', async () => {
  const s = setup({ estado: 'en_gestion' }); s.req.body = { decision: 'descartado', motivo: 'Prueba DEMO', motivo_codigo: 'otro' };
  await actualizarDecision(s.req, s.res);
  assert.equal(s.res.code, 200); assert.equal(s.res.data.prospecto.estado, 'descartado'); assert.equal(s.res.data.prospecto.motivo_descarte, 'Prueba DEMO');
  assert.equal(s.res.data.prospecto.motivo_descarte_codigo, 'otro');
  assert.deepEqual(JSON.parse(s.event().values[1]), { anterior: 'en_gestion', nuevo: 'descartado', motivo: 'Prueba DEMO' });
  assert.equal(s.last(), 'COMMIT'); assert.ok(s.released());
});
test('reintento idempotente: no duplica evento', async () => {
  const s = setup({ estado: 'en_gestion' }); await actualizarDecision(s.req, s.res);
  assert.deepEqual(s.res.data, { actualizado: false, estado: 'en_gestion' }); assert.equal(s.update(), undefined); assert.equal(s.event(), undefined); assert.equal(s.last(), 'COMMIT'); assert.ok(s.released());
});
test('asesor ajeno no cambia prospecto', async () => {
  const s = setup({ asesor: 2 }); await actualizarDecision(s.req, s.res);
  assert.equal(s.res.code, 404); assert.equal(s.update(), undefined); assert.equal(s.last(), 'ROLLBACK'); assert.ok(s.released());
});
test('prospecto inexistente no cambia registros', async () => {
  const s = setup({ existe: false }); await actualizarDecision(s.req, s.res);
  assert.equal(s.res.code, 404); assert.equal(s.update(), undefined); assert.equal(s.last(), 'ROLLBACK');
});
test('estado convertido no admite transicion', async () => {
  const s = setup({ estado: 'convertido' }); await actualizarDecision(s.req, s.res);
  assert.equal(s.res.code, 409); assert.equal(s.update(), undefined); assert.equal(s.last(), 'ROLLBACK');
});
test('descarte sin motivo se rechaza antes de conectar', async () => {
  const s = setup(); s.req.body = { decision: 'descartado', motivo: '  ' }; await actualizarDecision(s.req, s.res);
  assert.equal(s.res.code, 400); assert.equal(s.calls.length, 0);
});
test('estado invalido se rechaza antes de conectar', async () => {
  const s = setup(); s.req.body = { decision: 'convertido' }; await actualizarDecision(s.req, s.res);
  assert.equal(s.res.code, 400); assert.equal(s.calls.length, 0);
});
for (const fail of ['update', 'evento']) test(`fallo ${fail}: rollback, no commit y conexion liberada`, async () => {
  const s = setup({ fail });
  const original = console.error;
  try { console.error = () => {}; await actualizarDecision(s.req, s.res); } finally { console.error = original; }
  assert.equal(s.res.code, 500); assert.equal(s.last(), 'ROLLBACK'); assert.ok(!s.calls.some(c => c.q === 'COMMIT')); assert.ok(s.released());
});
