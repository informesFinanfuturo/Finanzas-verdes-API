'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const pool = require('../db');
const { createUser } = require('../controllers/user.controller');

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

test('createUser genera temporary_password y must_change_password=true cuando no se envia password', async () => {
  const queries = [];
  const origConnect = pool.connect;
  pool.connect = async () => ({
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 };
      if (sql.includes('FROM public.rol')) return { rows: [{ nombre_rol: 'Asesor' }], rowCount: 1 };
      if (sql.includes('FROM usuario WHERE email')) return { rows: [], rowCount: 0 };
      if (sql.includes('INSERT INTO usuario')) return { rows: [{ id_usuario: 999 }], rowCount: 1 };
      if (sql.includes('SELECT nombre_rol FROM rol')) return { rows: [{ nombre_rol: 'Asesor' }], rowCount: 1 };
      if (sql.includes('INSERT INTO asesor')) return { rows: [], rowCount: 1 };
      throw new Error('Unexpected SQL: ' + sql);
    },
    release() {},
  });

  try {
    const req = {
      user: { id_usuario: 1 },
      body: {
        documento: '1000000000',
        nombre_usuario: 'Asesor prueba',
        email: 'asesorprueba@finanfuturo.org',
        telefono: '3111111111',
        id_rol: 2,
        nombre_cargo: 'Asesor',
        sede: 'Manizales',
      },
    };
    const res = makeRes();
    await createUser(req, res);
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.id_usuario, 999);
    assert.equal(res.body.rol, 'Asesor');
    assert.ok(typeof res.body.temporary_password === 'string' && res.body.temporary_password.length >= 20);

    const insertUser = queries.find((q) => q.sql.includes('INSERT INTO usuario'));
    assert.ok(insertUser);
    assert.ok(insertUser.sql.includes('must_change_password'));
    assert.equal(insertUser.params[6], true);
    assert.equal(await bcrypt.compare(res.body.temporary_password, insertUser.params[4]), true);
  } finally {
    pool.connect = origConnect;
  }
});

test('createUser retorna 400 si faltan campos obligatorios sin exigir password', async () => {
  const origConnect = pool.connect;
  pool.connect = async () => ({
    async query() { return { rows: [], rowCount: 0 }; },
    release() {},
  });
  try {
    const req = { user: { id_usuario: 1 }, body: { documento: '123' } };
    const res = makeRes();
    await createUser(req, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error, 'documento, nombre_usuario, email e id_rol son obligatorios');
  } finally {
    pool.connect = origConnect;
  }
});
