'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const Module=require('node:module'), fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const actual=require('../config/prompts/catalogoPrompts');
const previo=require('../config/prompts/historico/catalogo.v2');
const anterior12=require('../config/prompts/historico/catalogo.v3');
const excepcion="Excepción exclusiva para facturas de Aguas de Manizales: el gráfico histórico presenta la barra «Act» como correspondiente al mes inmediatamente anterior al período facturado, incluye su valor dentro de los consumos anteriores y asígnale el mes y año correspondientes.\n\nVerifica esta correspondencia utilizando las etiquetas de los demás meses y el período facturado. Extrae el consumo actual del campo principal «Consumo m³», no de la barra «Act» del gráfico histórico.\n\nExcluye siempre la barra «Prom» del historial. Lee el valor de cada barra y conserva su correspondencia exacta con el mes.\n\nNo apliques esta excepción a otros proveedores ni a formatos donde dicha correspondencia no pueda comprobarse.";
const texto="Devuelve en meses_anteriores el mes y año correspondiente a cada valor de anteriores, utilizando el formato YYYY-MM.\n\nAmbas listas deben tener la misma cantidad de elementos, conservar la correspondencia exacta entre período y consumo y estar ordenadas cronológicamente.\n\nUtiliza las etiquetas del gráfico y el período facturado para identificar los meses y años cuando su correspondencia sea inequívoca.\n\nSi no es posible identificar un período con suficiente confianza, devuelve null en la posición correspondiente. No inventes períodos ni incluyas el consumo actual o el promedio dentro del historial.";
const energia={tipo:'Energía',proveedor:'Chec',periodo_inicio:'2026-05-16',periodo_fin:'2026-06-16',valor:1076880,unidad:'kWh',costo_unitario:966.6785,consumo:{actual:1114,promedio:993,anteriores:[980,1005,1028,954,1023,966],meses_anteriores:['2025-12','2026-01','2026-02','2026-03','2026-04','2026-05']}};
const agua={tipo:'Agua',proveedor:'Empocaldas',periodo_inicio:'2026-06-13',periodo_fin:'2026-07-14',valor:7768,unidad:'m3',costo_unitario:3883.77,consumo:{actual:2,promedio:2,anteriores:[1,1,0,6,1,1],meses_anteriores:['2026-01','2026-02','2026-03','2026-04','2026-05','2026-06']}};
// Response fixtures only; no actual extraction or database connection.
test('catalogo anterior preservado y solo texto literal autorizado, campo y version cambian',()=>{
 const old=fs.readFileSync(path.join(__dirname,'../config/prompts/historico/catalogo.v2.js'),'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/^[\r\n]+|[\r\n]+$/g,'');
 assert.equal(crypto.createHash('sha256').update(old).digest('hex'),"0462ccceb36f6f4475000d9ce223b833d186e9fb6abd51a4057a325a016e5cd3");
 const nuevo=structuredClone(anterior12.lecturaFactura);
 assert.deepEqual(nuevo.outputSchemaExample.consumo.meses_anteriores,[]);
 delete nuevo.outputSchemaExample.consumo.meses_anteriores;
 assert.equal(nuevo.rules.pop(),texto);
 assert.deepEqual(nuevo,previo.lecturaFactura);
 assert.deepEqual(anterior12.versiones,{...previo.versiones,lecturaFactura:'1.1.0'});
 assert.deepEqual(actual.diagnostico,previo.diagnostico);
 assert.deepEqual(actual.identificacionActivo([{codigo:'potencia'}]),previo.identificacionActivo([{codigo:'potencia'}]));
 assert.equal(actual.PROMPT_REFERENCIAS,previo.PROMPT_REFERENCIAS);
 for(const k of ['construirEstructurado','construirReferencias','construirCrawler','leerCrawler'])assert.equal(actual[k].toString(),previo[k].toString());
 assert.equal(actual.construirEstructurado({...nuevo,contextData:{x:1}}),previo.construirEstructurado({...previo.lecturaFactura,contextData:{x:1}}));
 assert.equal(actual.lecturaFactura.outputSchemaExample.valor_total_factura,undefined);
});
async function analizar(datos,guardado={factura_pendiente:true,valor_mensual_declarado:650000,porcentaje_pago:37.5}){
 let persistido,solicitud,commit=false,liberado=false;
 const previo={revision_registro:'42',id_consumo:9,tipo:datos.tipo,consumo:guardado,imagenes:[{extension:'pdf',ubicacion:'pruebas/archivo.pdf'}]};
 const cli={query:async(sql,a)=>{
  if(sql.includes('SELECT')&&sql.includes('FROM consumo c'))return {rows:[previo]};
  if(sql.includes('UPDATE consumo')){persistido=a;return {rows:[{id_consumo:9,valor:a[4],consumo:a[5],costo_unitario:a[8]}]};}
  if(sql==='COMMIT')commit=true;
  return {rows:[]};
 },release(){liberado=true;}};
 const archivo=require.resolve('../controllers/consumo.controller'), load=Module._load;
 Module._load=function(n,p){if(p?.filename===archivo){if(n==='jsonwebtoken')return {};if(n==='../db')return {connect:async()=>cli};if(n==='../services/iaService')return {askAIStructured:async o=>{solicitud=o;return datos;}};}return load.apply(this,arguments);};
 let ctrl;try{delete require.cache[archivo];ctrl=require(archivo);}finally{Module._load=load;delete require.cache[archivo];}
 const r={code:0,status(n){this.code=n;return this;},json(b){this.body=b;return this;}};
 await ctrl.analizarConsumo({params:{id:'9'}},r);
 assert.equal(r.code,200,JSON.stringify(r.body));assert.ok(commit&&liberado);
 assert.equal(solicitud.modelo,'gemini-3.1-flash-lite');assert.deepEqual(solicitud.rules,actual.lecturaFactura.rules);assert.deepEqual(solicitud.outputSchemaExample,actual.lecturaFactura.outputSchemaExample);
 assert.equal(persistido[5].version_prompt_lectura_factura,'1.2.0');
 assert.equal(persistido[4],datos.valor);assert.equal(persistido[8],datos.costo_unitario);
 assert.deepEqual(r.body.consumo.consumo,persistido[5]);
 return persistido[5];
}
test('respuesta de CHEC conserva pares, neto, tarifa, promedio, declaracion y porcentaje',async()=>{
 const c=await analizar(energia);assert.deepEqual(c.anteriores,energia.consumo.anteriores);assert.deepEqual(c.meses_anteriores,energia.consumo.meses_anteriores);assert.equal(c.promedio,992.666667);assert.equal(c.porcentaje_pago,37.5);assert.equal(c.valor_mensual_declarado,650000);assert.equal(c.factura_pendiente,true);
});
test('respuesta de agua conserva consumo cero y su mes',async()=>{const c=await analizar(agua);assert.deepEqual(c.meses_anteriores,agua.consumo.meses_anteriores);assert.equal(c.anteriores[2],0);assert.equal(c.promedio,1.666667);});
test('cuatro periodos con un mes no identificable y sin completar a seis',async()=>{const c=await analizar({...energia,consumo:{anteriores:[3,5,2,0],meses_anteriores:['2026-01',null,'2026-03','2026-04']}});assert.deepEqual(c.meses_anteriores,['2026-01',null,'2026-03','2026-04']);assert.deepEqual(c.anteriores,[3,5,2,0]);assert.equal(c.promedio,2.5);});
test('mes con formato invalido queda nulo; el resto conserva sus posiciones',async()=>{const c=await analizar({...energia,consumo:{anteriores:[1,2,3],meses_anteriores:['2026-01','2026-13','2026-03']}});assert.deepEqual(c.meses_anteriores,['2026-01',null,'2026-03']);});
test('desalineacion o meses repetidos no crean fechas falsas ni descartan consumos',async()=>{for(const meses_anteriores of [['2026-01'],['2026-01','2026-01']]){const c=await analizar({...energia,consumo:{anteriores:[1,2],meses_anteriores}});assert.deepEqual(c.anteriores,[1,2]);assert.equal(c.meses_anteriores,undefined);}});
test('respuesta antigua sin meses conserva fechas ya guardadas solo con historial identico',async()=>{const c=await analizar({...energia,consumo:{anteriores:[1,2]}},{anteriores:[1,2],meses_anteriores:['2026-01','2026-02'],porcentaje_pago:100});assert.deepEqual(c.meses_anteriores,['2026-01','2026-02']);const d=await analizar({...energia,consumo:{anteriores:[2,1]}},{anteriores:[1,2],meses_anteriores:['2026-01','2026-02']});assert.equal(d.meses_anteriores,undefined);});


// Exact Gemini response provided by the user; mock only the I/O boundaries.
const geminiAgua={
  "tipo": "Agua",
  "proveedor": "Aguas de Manizales",
  "periodo_inicio": "2026-05-12",
  "periodo_fin": "2026-06-11",
  "valor": 101607,
  "consumo": {
    "actual": 30,
    "promedio": 27,
    "anteriores": [27,27,27,31,27,27],
    "meses_anteriores": ["2026-05","2026-04","2026-03","2026-02","2026-01","2025-12"]
  },
  "unidad": "m3",
  "observacion_ia": "El valor de $101.607 corresponde al subtotal de servicios de acueducto y alcantarillado (suma de cargos fijos y consumo), excluyendo aportes, aseo y otros cargos. El costo unitario se calculó promediando los costos unitarios de acueducto y alcantarillado visibles en la tabla de la factura ($4.312,22 + $4.312,22).",
  "costo_unitario": 4312.22
};
test('output real de Gemini compartido por el usuario: febrero mantiene 31 y junio actual 30',async()=>{
 const original=structuredClone(geminiAgua);
 const c=await analizar(geminiAgua,{factura_pendiente:true,valor_mensual_declarado:125000,porcentaje_pago:50});
 assert.deepEqual(c.meses_anteriores,['2025-12','2026-01','2026-02','2026-03','2026-04','2026-05']);
 assert.deepEqual(c.anteriores,[27,27,31,27,27,27]);
 assert.equal(c.actual,30);assert.equal(c.promedio,27.666667);
 assert.equal(c.valor_mensual_declarado,125000);assert.equal(c.porcentaje_pago,50);assert.equal(c.factura_pendiente,true);
 assert.deepEqual(geminiAgua,original);
});
test('pares descendentes con valores distintos y cero se ordenan sin perder correspondencia',async()=>{
 const c=await analizar({...agua,consumo:{actual:5,anteriores:[7,6,0,4],meses_anteriores:['2026-06','2026-05','2026-04','2026-03']}});
 assert.deepEqual(c.meses_anteriores,['2026-03','2026-04','2026-05','2026-06']);assert.deepEqual(c.anteriores,[4,0,6,7]);assert.equal(c.promedio,4.25);assert.equal(c.actual,5);
});
test('pares validos desordenados se ordenan conjuntamente, incluso al cambiar de anio',async()=>{
 const c=await analizar({...energia,consumo:{anteriores:[30,10,20],meses_anteriores:['2026-02','2025-12','2026-01']}});
 assert.deepEqual(c.meses_anteriores,['2025-12','2026-01','2026-02']);assert.deepEqual(c.anteriores,[10,20,30]);assert.equal(c.promedio,20);
});
test('meses nulos o invalidos conservan su posicion y su consumo mientras se ordenan los pares conocidos',async()=>{
 const c=await analizar({...energia,consumo:{anteriores:[50,99,30,88,10],meses_anteriores:['2026-05',null,'2026-03','2026-13','2026-01']}});
 assert.deepEqual(c.meses_anteriores,['2026-01',null,'2026-03',null,'2026-05']);assert.deepEqual(c.anteriores,[10,99,30,88,50]);assert.equal(c.promedio,55.4);
});
test('historial repetido en orden descendente no altera fechas ni resultados ya ordenados',async()=>{
 const guardado=await analizar(geminiAgua);
 const c=await analizar(geminiAgua,guardado);assert.deepEqual(c,guardado);
});
test('reordenar respuesta descendente no depende de valores guardados ni copia meses antiguos',async()=>{
 const c=await analizar({...energia,consumo:{anteriores:[40,20],meses_anteriores:['2026-05','2026-04']}},{anteriores:[40,20],meses_anteriores:['2025-01','2025-02']});
 assert.deepEqual(c.meses_anteriores,['2026-04','2026-05']);assert.deepEqual(c.anteriores,[20,40]);
});

// Exact approved exception and regression against the actual previous catalog bytes.
test('version 1.2.0: solo excepcion literal autorizada, archivo anterior y version',()=>{
 const anteriorBytes=fs.readFileSync(path.join(__dirname,'../config/prompts/historico/catalogo.v3.js'),'utf8').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/^[\r\n]+|[\r\n]+$/g,'');
 assert.equal(crypto.createHash('sha256').update(anteriorBytes).digest('hex'),"b9b123134663342b047e693a26828d185befa93e72085c22f83d511da6e57fb8");
 const original=structuredClone(actual.lecturaFactura);
 assert.equal(original.rules.pop(),excepcion);
 assert.deepEqual(original,anterior12.lecturaFactura);
 assert.deepEqual(actual.versiones,{...anterior12.versiones,lecturaFactura:'1.2.0'});
 assert.deepEqual(actual.diagnostico,anterior12.diagnostico);
 assert.deepEqual(actual.identificacionActivo([{codigo:'potencia'}]),anterior12.identificacionActivo([{codigo:'potencia'}]));
 assert.equal(actual.PROMPT_REFERENCIAS,anterior12.PROMPT_REFERENCIAS);
 for(const k of ['construirEstructurado','construirReferencias','construirCrawler','leerCrawler'])assert.equal(actual[k].toString(),anterior12[k].toString());
 assert.deepEqual(actual.lecturaFactura.outputSchemaExample,anterior12.lecturaFactura.outputSchemaExample);
 assert.equal(actual.lecturaFactura.outputSchemaExample.valor_total_factura,undefined);
});
// Expected interpretation of the supplied document, not an actual model response.
test('Aguas de Manizales: Act de mayo 26 y consumo principal de junio 30',async()=>{
 const c=await analizar({...geminiAgua,consumo:{actual:30,promedio:26,anteriores:[26,25,25,27,31,27],meses_anteriores:['2026-05','2026-04','2026-03','2026-02','2026-01','2025-12']}});
 assert.deepEqual(c.meses_anteriores,['2025-12','2026-01','2026-02','2026-03','2026-04','2026-05']);
 assert.deepEqual(c.anteriores,[27,31,27,25,25,26]);
 assert.equal(c.actual,30); assert.equal(c.promedio,26.833333);
});
test('consumos decimales permanecen exactos en persistencia y promedio no se redondea a entero',async()=>{
 const c=await analizar({...agua,consumo:{actual:2.75,anteriores:[1.25,0,2.5],meses_anteriores:['2026-01','2026-02','2026-03']}});
 assert.equal(c.actual,2.75); assert.deepEqual(c.anteriores,[1.25,0,2.5]);assert.equal(c.promedio,1.25);
});
