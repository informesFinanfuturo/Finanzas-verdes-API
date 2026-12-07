'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// No PostgreSQL, Teams, network, or real accounts are used by these tests.
let calendarConnection;
const originalLoad = Module._load;
let conversion, cancel;
try {
  Module._load = function (name, parent, ...args) {
    if (parent && /[\\/]controllers[\\/](prospecto\.conversion|calendario)\.controller\.js$/.test(parent.filename)) {
      if (name === '../db') return { connect: async () => calendarConnection };
      if (name === 'bcrypt') return { hash: async () => 'fake-hash' };
      if (name === 'jsonwebtoken') return {};
      if (name === 'axios') return { post: async () => { throw Error('Network forbidden in test'); } };
    }
    return originalLoad.call(this, name, parent, ...args);
  };
  conversion = require('../controllers/prospecto.conversion.controller').crearControlador;
  cancel = require('../controllers/calendario.controller').cancelarCalendario;
} finally { Module._load = originalLoad; }

function response() {
  return { code: 200, data: null, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
}
const rows = (...values) => ({ rows: values, rowCount: values.length });
function fixture({ estado = 'nuevo', correo = 'demo@example.invalid', documento = '9999000789', owner = 1, duplicate = false, fail = false } = {}) {
  const p = { id_prospecto: 99, id_asesor_usuario: owner, estado, documento, nombres: 'Prueba', apellidos: 'DEMO', correo, departamento: 'Caldas', municipio: 'Manizales', id_mipyme: estado === 'convertido' ? 8 : null };
  const calls = [];
  let released = false;
  const db = { async query(sql, values) {
    const q = sql.trim().replace(/\s+/g, ' ');
    calls.push({ q, values });
    if (['BEGIN','COMMIT','ROLLBACK'].includes(q)) return rows();
    if (q.includes('FROM public.prospecto WHERE') && q.includes('FOR UPDATE')) return rows(p);
    if (q.includes('JOIN public.mipyme_usuario mu')) return rows({ id_usuario: 7, id_mipyme: 8, documento: p.documento, nombre_usuario: 'Prueba DEMO', nombre_mipyme: 'Negocio DEMO', email: p.correo });
    if (q.startsWith('SELECT id_rol')) return rows({ id_rol: 3 });
    if (q.startsWith('SELECT id_usuario FROM public.usuario')) return duplicate ? rows({ id_usuario: 88 }) : rows();
    if (q.startsWith('SELECT id_asesor')) return rows({ id_asesor: 4 });
    if (q.startsWith('INSERT INTO public.usuario ')) return rows({ id_usuario: 7, documento: p.documento, email: p.correo });
    if (q.startsWith('INSERT INTO public.mipyme ')) return rows({ id_mipyme: 8 });
    if (q.startsWith('INSERT INTO public.mipyme_usuario') || q.startsWith('INSERT INTO public.asesor_mipyme') || q.startsWith('UPDATE public.prospecto') || q.startsWith('INSERT INTO public.audit_log')) return rows();
    if (q.startsWith('INSERT INTO public.prospecto_evento')) { if (fail) throw Error('Fallo simulado'); return rows(); }
    throw Error('Unexpected query: ' + q);
  }, release() { released = true; } };
  const req = { user: { id_usuario: 1 }, params: { idProspecto: 99 }, body: { nombre_mipyme: 'Negocio DEMO' } };
  return { calls, req, res: response(), released: () => released, handler: conversion({ database: { connect: async () => db }, hash: async () => 'fake-hash', randomBytes: n => Buffer.alloc(n) }).convertir };
}
for (const estado of ['nuevo', 'en_gestion', 'agendado']) test('conversion permitida desde ' + estado, async () => {
  const s = fixture({ estado }); await s.handler(s.req, s.res);
  assert.equal(s.res.code, 201); assert.equal(s.res.data.prospecto.estado, 'convertido');
  for (const table of ['usuario ', 'mipyme ', 'mipyme_usuario', 'asesor_mipyme', 'prospecto_evento', 'audit_log']) assert.ok(s.calls.some(c => c.q.startsWith('INSERT INTO public.' + table)));
  const event = s.calls.find(c => c.q.startsWith('INSERT INTO public.prospecto_evento'));
  assert.equal(JSON.parse(event.values[1]).estado_anterior, estado);
  assert.equal(s.calls.at(-1).q, 'COMMIT'); assert.ok(s.released());
});
for (const [name, opts, expected] of [
  ['descartado', { estado: 'descartado' }, 409],
  ['estado desconocido', { estado: 'otro' }, 409],
  ['sin correo', { correo: null }, 422],
  ['correo invalido', { correo: 'incorrecto' }, 422],
  ['documento invalido', { documento: '1234' }, 422],
  ['asesor ajeno', { owner: 2 }, 404],
  ['duplicado', { duplicate: true }, 409]
]) test('conversion rechazada: ' + name, async () => {
  const s = fixture(opts); await s.handler(s.req, s.res);
  assert.equal(s.res.code, expected); assert.ok(!s.calls.some(c => c.q.startsWith('INSERT'))); assert.equal(s.calls.at(-1).q, 'ROLLBACK'); assert.ok(s.released());
});
test('reintento de convertido no crea registros nuevos', async () => {
  const s = fixture({ estado: 'convertido' }); await s.handler(s.req,s.res);
  assert.equal(s.res.code,200); assert.equal(s.res.data.ya_convertido,true); assert.ok(!s.calls.some(c=>c.q.startsWith('INSERT'))); assert.ok(s.released());
});
test('fallo de historial revierte conversion', async () => {
  const s=fixture({fail:true}); const orig=console.error; try { console.error=()=>{}; await s.handler(s.req,s.res); } finally {console.error=orig;}
  assert.equal(s.res.code,500); assert.equal(s.calls.at(-1).q,'ROLLBACK'); assert.ok(!s.calls.some(c=>c.q==='COMMIT')); assert.ok(s.released());
});
function calendarFixture({ estado='agendado', linked=true, owner=1, fail=false }={}) {
  const calls=[]; let released=false;
  calendarConnection={ async query(sql, values) {
    const q=sql.trim().replace(/\s+/g,' '); calls.push({q,values});
    if (['BEGIN','COMMIT','ROLLBACK'].includes(q)) return rows();
    if (q.startsWith('SELECT * FROM calendario')) return rows({id_calendario:12,estado:'activo',id_teams:null});
    if (q.includes('FROM public.prospecto_calendario pc')) return linked ? rows({id_prospecto:99,id_asesor_usuario:owner}) : rows();
    if (q.startsWith('DELETE FROM usuario_calendario') || q.startsWith('UPDATE calendario')) return rows();
    if (q.startsWith('UPDATE public.prospecto')) {
      assert.match(q,/SET estado = 'nuevo'/); assert.match(q,/AND estado = 'agendado'/);
      return estado==='agendado' ? rows({id_prospecto:99}) : rows();
    }
    if (q.startsWith('INSERT INTO public.prospecto_evento')) {if(fail)throw Error('Fallo simulado');return rows();}
    throw Error('Unexpected query: '+q);
  },release(){released=true;}};
  return {calls, req:{params:{id:12},user:{id_usuario:1}},res:response(),released:()=>released};
}
test('cancelar visita de prospecto agendado retorna a nuevo y conserva historial',async()=>{
  const s=calendarFixture(); await cancel(s.req,s.res);
  assert.equal(s.res.code,200); const event=s.calls.find(c=>c.q.includes('INSERT INTO public.prospecto_evento'));
  assert.deepEqual(JSON.parse(event.values[1]),{id_calendario:12,estado_anterior:'agendado',estado_nuevo:'nuevo'});
  assert.equal(s.calls.at(-1).q,'COMMIT');assert.ok(s.released());
});
for (const estado of ['convertido','descartado','en_gestion','nuevo']) test('cancelacion no altera prospecto '+estado,async()=>{
  const s=calendarFixture({estado}); await cancel(s.req,s.res);assert.equal(s.res.code,200);assert.ok(!s.calls.some(c=>c.q.startsWith('INSERT INTO public.prospecto_evento')));assert.ok(s.released());
});
test('cancelacion de cita de cliente no toca prospectos',async()=>{
  const s=calendarFixture({linked:false});await cancel(s.req,s.res);assert.equal(s.res.code,200);assert.ok(!s.calls.some(c=>c.q.startsWith('UPDATE public.prospecto')));
});
test('asesor ajeno no cancela cita de prospecto',async()=>{
  const s=calendarFixture({owner:2});await cancel(s.req,s.res);assert.equal(s.res.code,403);assert.ok(!s.calls.some(c=>c.q.startsWith('UPDATE')||c.q.startsWith('DELETE')));assert.equal(s.calls.at(-1).q,'ROLLBACK');
});
test('fallo de historial de cancelacion revierte transaccion',async()=>{
  const s=calendarFixture({fail:true});const orig=console.error;try{console.error=()=>{};await cancel(s.req,s.res);}finally{console.error=orig;}
  assert.equal(s.res.code,500);assert.equal(s.calls.at(-1).q,'ROLLBACK');assert.ok(!s.calls.some(c=>c.q==='COMMIT'));assert.ok(s.released());
});
test('frontend: conversion directa y compatibilidad historica sin boton iniciar gestion',()=>{
  const f=path.resolve(__dirname,'../../flutter/lib/views/asesor/asesor/prospectosGestionAsesor.dart');const src=fs.readFileSync(f,'utf8');
  assert.match(src,/estado == 'nuevo' \|\| estado == 'en_gestion'/); assert.match(src,/if \(disponible \|\| estado == 'agendado'\)[\s\S]*?Text\('Convertir en cliente'\)/);assert.doesNotMatch(src,/Text\('Iniciar gestión'\)/);
  assert.match(src,/'en_gestion': 'En gestión'/);for(const label of ['Agendar visita','Descartar','Ver historial'])assert.ok(src.includes(label));
});
