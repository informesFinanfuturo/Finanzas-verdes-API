'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const vm=require('node:vm');
const revision=require('../services/revisionRegistro');
const source=fs.readFileSync(path.join(__dirname,'../controllers/plan.trabajo.controller.js'),'utf8');
function response(){return {code:200,body:null,status(n){this.code=n;return this;},json(x){this.body=x;return this;}};}
function fixture({failAt,initialRevision='42',missingTask=false,lockFailure=false}={}){
 const calls=[],rows=new Map([[7,{id_tarea:7,nombre_tarea:'Tarea ficticia',estado:'pendiente'}],[8,{id_tarea:8,nombre_tarea:'Otra tarea',estado:'pendiente'}]]);
 let parent={id_plan_trabajo:5,id_mipyme:3,revision_registro:initialRevision},snapshot,commit=0,rollback=0,released=0,writes=0;
 const clone=x=>JSON.parse(JSON.stringify(x));
 const client={async query(sql,params=[]){
   sql=sql.replace(/\s+/g,' ').trim();calls.push({sql,params});
   if(sql==='BEGIN'){snapshot={parent:clone(parent),rows:clone([...rows])};return {rows:[]};}
   if(sql==='COMMIT'){commit++;return {rows:[]};}
   if(sql==='ROLLBACK'){rollback++;if(snapshot){parent=snapshot.parent;rows.clear();for(const [k,v] of snapshot.rows)rows.set(k,v);}return {rows:[]};}
   if(sql.startsWith('SET LOCAL'))return {rows:[]};
   if(sql.includes('FROM plan_trabajo WHERE id_plan_trabajo=$1 FOR UPDATE')){if(lockFailure)throw Object.assign(Error('timeout'),{code:'55P03'});return {rows:[clone(parent)]};}
   if(sql.startsWith('SELECT id_tarea FROM tarea'))return {rows:[...rows.values()].map(x=>({id_tarea:x.id_tarea}))};
   if(sql.startsWith('SELECT id_plan_trabajo FROM tarea'))return {rows:rows.has(params[0])?[{id_plan_trabajo:5}]:[]};
   if(sql.startsWith('SELECT id_tarea,estado FROM tarea'))return {rows:!missingTask&&rows.has(params[0])?[clone(rows.get(params[0]))]:[]};
   if(sql.startsWith('SELECT pt.id_plan_trabajo,'))return {rows:[{...parent,tareas:[...rows.values()].map(clone)}]};
   if(/^(UPDATE|INSERT|DELETE) /.test(sql)){writes++;if(failAt===writes)throw Error('fixture failure');}
   if(sql.startsWith('UPDATE plan_trabajo')){assert.match(sql,/AND xmin::text=\$[37]/);if(params.at(-1)!==parent.revision_registro)return {rows:[]};parent={...parent,revision_registro:String(Number(parent.revision_registro)+1)};return {rows:[clone(parent)]};}
   if(sql.startsWith('UPDATE tarea SET nombre_tarea')){const row={...rows.get(params[4]),nombre_tarea:params[0],estado:params[3]};rows.set(row.id_tarea,row);return {rows:[clone(row)]};}
   if(sql.startsWith('UPDATE tarea SET estado')){const row={...rows.get(params[2]),estado:params[0]};rows.set(row.id_tarea,row);return {rows:[{id_tarea:row.id_tarea}]};}
   if(sql.startsWith('INSERT INTO tarea')){const row={id_tarea:99,nombre_tarea:params[0],estado:params[3]};rows.set(99,row);return {rows:[clone(row)]};}
   if(sql.startsWith('DELETE FROM tarea')){const deleted=params[1].map(n=>rows.get(n));for(const n of params[1])rows.delete(n);return {rows:deleted};}
   throw Error('Unexpected query: '+sql);
 },release(){released++;}};
 const db={connect:async()=>client,query:async()=>{throw Error('Expected one transaction');}};
 const module={exports:{}};
 vm.runInNewContext(source,{module,exports:module.exports,require:n=>({'../db':db,'../services/revisionRegistro':revision,'jsonwebtoken':{},path,fs})[n],console:{error(){}}});
 async function edit(extra={}){const res=response();await module.exports.updatePlanTrabajo({params:{id:'5'},body:{nombre_plan_trabajo:'Plan ficticio',updated_by:1,tareas:[{id_tarea:7,nombre_tarea:'Tarea ficticia',estado:'pendiente'},{id_tarea:8,nombre_tarea:'Otra tarea',estado:'pendiente'}],revision_registro:'42',...extra}},res);return res;}
 async function toggle(extra={}){const res=response();await module.exports.toggleEstadoTarea({params:{idTarea:'7'},body:{updated_by:1,revision_registro:'42',...extra}},res);return res;}
 return {edit,toggle,calls,rows,get parent(){return parent;},counts:()=>({commit,rollback,released,writes})};
}
test('Plan: edicion valida serializa plan y tareas, actualiza revision y conserva respuesta',async()=>{
 const f=fixture();const r=await f.edit();assert.equal(r.code,200);assert.equal(r.body.plan_trabajo.revision_registro,'43');assert.equal(f.counts().commit,1);assert.equal(f.counts().released,1);
 const parent=f.calls.findIndex(x=>x.sql.includes('FROM plan_trabajo WHERE')&&x.sql.includes('FOR UPDATE'));const children=f.calls.findIndex(x=>x.sql.startsWith('SELECT id_tarea FROM tarea'));assert.ok(parent>0&&children>parent);assert.equal(f.rows.size,2);
});
test('Plan: una revision antigua no actualiza ni elimina tareas',async()=>{const f=fixture({initialRevision:'43'});const r=await f.edit({tareas:[]});assert.equal(r.code,409);assert.equal(r.body.code,'FV_RECORD_CONFLICT');assert.equal(f.counts().writes,0);assert.equal(f.counts().rollback,1);assert.equal(f.rows.size,2);});
test('Plan: omitir el listado de tareas no equivale a borrarlas',async()=>{const f=fixture();assert.equal((await f.edit({tareas:undefined})).code,400);assert.equal(f.calls.length,0);});
test('Plan: un cliente antiguo sin revision no puede borrar tareas omitidas',async()=>{const f=fixture();assert.equal((await f.edit({revision_registro:undefined,tareas:[]})).code,409);assert.equal(f.counts().writes,0);assert.equal(f.rows.size,2);});
test('Plan: una eliminacion expresamente solicitada con revision vigente conserva el flujo existente',async()=>{const f=fixture();const r=await f.edit({tareas:[{id_tarea:7,nombre_tarea:'Tarea ficticia'}]});assert.equal(r.code,200);assert.equal(r.body.tareas_eliminadas[0].id_tarea,8);assert.equal(f.rows.has(8),false);});
test('Plan: una tarea de otro plan o que desaparecio no se transforma en borrados',async()=>{const f=fixture();assert.equal((await f.edit({tareas:[{id_tarea:100,nombre_tarea:'No pertenece'}]})).code,409);assert.equal(f.counts().writes,0);});
test('Plan: rechazo previo de revision malformada o identificadores duplicados',async()=>{for(const extra of [{revision_registro:42},{tareas:[{id_tarea:7,nombre_tarea:'A'},{id_tarea:7,nombre_tarea:'B'}]},{tareas:[null]}]){const f=fixture();assert.equal((await f.edit(extra)).code,400);assert.equal(f.calls.length,0);}});
test('Plan: toggle usa el mismo bloqueo del padre y hace caducar la revision del editor',async()=>{const f=fixture();const r=await f.toggle();assert.equal(r.code,200);assert.equal(f.rows.get(7).estado,'completada');assert.equal(r.body.plan_trabajo.revision_registro,'43');const p=f.calls.findIndex(x=>x.sql.includes('FROM plan_trabajo WHERE')&&x.sql.includes('FOR UPDATE'));const t=f.calls.findIndex(x=>x.sql.includes('SELECT id_tarea,estado FROM tarea'));assert.ok(p>0&&t>p);assert.equal((await f.edit()).code,409);assert.equal(f.rows.get(7).estado,'completada');});
test('Plan: dos toggles con misma revision no revierten dos veces la tarea',async()=>{const f=fixture();assert.equal((await f.toggle()).code,200);assert.equal((await f.toggle()).code,409);assert.equal(f.rows.get(7).estado,'completada');});
test('Plan: edicion del conjunto impide un toggle de la revision anterior',async()=>{const f=fixture();assert.equal((await f.edit()).code,200);assert.equal((await f.toggle()).code,409);assert.equal(f.rows.get(7).estado,'pendiente');});
test('Plan: si la tarea desaparece mientras espera al padre no modifica el registro',async()=>{const f=fixture({missingTask:true});assert.equal((await f.toggle()).code,409);assert.equal(f.counts().writes,0);assert.equal(f.counts().rollback,1);});
test('Plan: fallo despues del primer cambio revierte toda la transaccion',async()=>{const f=fixture({failAt:2});assert.equal((await f.edit()).code,500);assert.equal(f.parent.revision_registro,'42');assert.equal(f.counts().rollback,1);assert.equal(f.rows.size,2);const g=fixture({failAt:2});assert.equal((await g.toggle()).code,500);assert.equal(g.rows.get(7).estado,'pendiente');assert.equal(g.parent.revision_registro,'42');});
test('Plan: bloqueo prolongado devuelve conflicto, no guarda parcialmente',async()=>{const f=fixture({lockFailure:true});assert.equal((await f.toggle()).code,409);assert.equal(f.counts().writes,0);assert.equal(f.counts().rollback,1);});
test('Plan: listados y detalle de cliente incluyen la misma revision del padre',()=>{assert.equal((source.match(/pt\.xmin::text AS revision_registro/g)||[]).length,3);assert.equal((source.match(/GROUP BY pt\.id_plan_trabajo, pt\.xmin::text/g)||[]).length,3);const client=fs.readFileSync(path.join(__dirname,'../controllers/client.controller.js'),'utf8');assert.match(client,/'revision_registro', planes_por_mipyme\.revision_registro/);assert.match(client,/pt\.xmin::text AS revision_registro/);});
