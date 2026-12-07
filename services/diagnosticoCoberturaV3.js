'use strict';
const {alternativasCompatibles,normalizar}=require('./diagnosticoAlternativas');
const {resolverSugerencia}=require('./diagnosticoSugerenciaCatalogo');
const {clasificarActivo}=require('./fveClasificacionActivo');
const {CATEGORIAS}=require('./fveMotorElegibilidadV3');
const {evaluarProducto}=require('./diagnosticoEvaluacionV3');
const VERSION_COBERTURA='FVE-COBERTURA-1.0.0';
const id=v=>{const n=Number(v);return v!=null&&v!==''&&Number.isSafeInteger(n)&&n>0?n:null;};
function vincularActivosIA(sugeridos,inventario){
  const result=[],vistos=new Set();
  for(const raw of Array.isArray(sugeridos)?sugeridos:[]){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))continue;
    const nombre=normalizar(raw.nombre_activo);
    const candidatos=raw.id_activo!=null?inventario.filter(a=>id(a.id_activo)===id(raw.id_activo)&&(!nombre||normalizar(a.nombre)===nombre)):inventario.filter(a=>nombre&&normalizar(a.nombre)===nombre);
    if(candidatos.length!==1||vistos.has(id(candidatos[0].id_activo)))continue;
    const a=candidatos[0];vistos.add(id(a.id_activo));
    result.push({...raw,id_activo:id(a.id_activo),nombre_activo:a.nombre,metricas:raw.metricas&&typeof raw.metricas==='object'&&!Array.isArray(raw.metricas)?raw.metricas:{}});
  }
  return result;
}
function candidato(actual,producto,ctx,evaluar){
  return {id_activo:id(actual.id_activo),id_item:id(producto.id_item),nombre:producto.nombre,tipo_item:producto.tipo_item,precio_base:producto.precio_base,
    proveedor:{id_proveedor:producto.id_proveedor,nombre:producto.nombre_proveedor},cantidad_activo:actual.cantidad??1,fuente:'motor',
    ...evaluar(ctx,id(actual.id_activo),producto)};
}
const estado=a=>a?.evaluacion_v3?.estado;
const minimo=a=>Number.isFinite(a?.evaluacion_v3?.ahorro_porcentual_minimo)?a.evaluacion_v3.ahorro_porcentual_minimo:-Infinity;
const precio=a=>a.precio_base!=null&&a.precio_base!==''&&Number.isFinite(Number(a.precio_base))?Number(a.precio_base):Infinity;
function elegirMejor(elegibles){
  if(!elegibles.length)return null;
  const orden=[...elegibles].sort((a,b)=>(minimo(b)-minimo(a))||(precio(a)-precio(b))||a.id_item-b.id_item);
  // No preselect among technically and economically tied offers without advisor confirmation.
  if(orden.length>1&&minimo(orden[0])===minimo(orden[1])&&precio(orden[0])===precio(orden[1]))return null;
  return orden[0];
}
function completarCobertura(diagnostico,inventario,catalogo,ctx,{evaluar=evaluarProducto}={}){
  const activosIA=vincularActivosIA(diagnostico.metricas?.activos,inventario);
  const porId=new Map(activosIA.map(a=>[a.id_activo,a]));
  const activos=[],alternativas=[];
  const disponibles=catalogo.filter(p=>id(p.id_item)&&p.disponible===true&&p.estado==='activo'&&p.estado_proveedor==='activo');
  const evidencia=Array.isArray(diagnostico.metricas?.evidencia_catalogo)?diagnostico.metricas.evidencia_catalogo:[];
  for(const actual of inventario){
    const i=id(actual.id_activo),ia=porId.get(i),codigo=clasificarActivo(actual.tipo,actual.nombre);
    if(!i||(!ia&&!CATEGORIAS.has(codigo)))continue;
    const a=ia?{...ia,origen_analisis:'ia'}:{id_activo:i,nombre_activo:actual.nombre,prioridad:'Sin asignar',confianza:null,metricas:{},origen_analisis:'inventario'};
    activos.push(a);
    if(!CATEGORIAS.has(codigo)){a.estado_cobertura='fuera_alcance';continue;}
    const opciones=alternativasCompatibles(actual,disponibles);
    a.cantidad_alternativas_evaluadas=opciones.length;
    if(!opciones.length){a.estado_cobertura='sin_alternativas';continue;}
    const unicos=opciones.filter((p,n)=>opciones.findIndex(x=>id(x.id_item)===id(p.id_item))===n);
    const resultados=unicos.map(p=>candidato(actual,p,ctx,evaluar));
    // Explicit identifiers are preferred. Legacy name matching only for unambiguous asset names.
    const nombreUnico=inventario.filter(x=>normalizar(x.nombre)===normalizar(actual.nombre)).length===1;
    const evidenciaActivo=evidencia.filter(e=>e&& (e.id_activo!=null?id(e.id_activo)===i:nombreUnico&&normalizar(e.activo_relacionado)===normalizar(actual.nombre)));
    const sugerencia=ia?resolverSugerencia({diagnostico:{...diagnostico,metricas:{...diagnostico.metricas,activos:activosIA,evidencia_catalogo:evidenciaActivo}},idActivo:i,alternativas:unicos}):null;
    const iaValida=sugerencia?.origen==='evidencia_catalogo'?resultados.find(x=>x.id_item===sugerencia.id_item):null;
    const elegibles=resultados.filter(x=>estado(x)==='elegible');
    const pendientes=resultados.filter(x=>estado(x)==='pendiente_dato');
    let elegido=null;
    if(estado(iaValida)==='elegible')elegido=iaValida;
    else if(elegibles.length)elegido=elegirMejor(elegibles);
    else if(estado(iaValida)==='pendiente_dato')elegido=iaValida;
    else if(pendientes.length===1)elegido=pendientes[0];
    else if(!pendientes.length)elegido=iaValida|| (resultados.length===1?resultados[0]:null);
    if(!elegido){a.estado_cobertura=elegibles.length?'seleccionar_alternativa_elegible':pendientes.length?'pendiente_dato':'sin_alternativas_elegibles';continue;}
    if(elegido===iaValida){elegido.fuente='ia';elegido.origen_recomendacion='evidencia_catalogo';}
    a.estado_cobertura=estado(elegido);
    alternativas.push(elegido);
  }
  return {activos,alternativas};
}
module.exports={VERSION_COBERTURA,vincularActivosIA,completarCobertura,elegirMejor};
