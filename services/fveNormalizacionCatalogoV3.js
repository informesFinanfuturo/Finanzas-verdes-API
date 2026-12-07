'use strict';
// Normaliza evidencia de proveedor; no verifica certificados ni cambia reglas SV V3.
const VERSION_NORMALIZACION='FVE-CATALOGO-NORMALIZACION-1.0.0';
const obj=v=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};
const norm=v=>String(v??'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/\s+/g,' ');
const key=v=>norm(v).replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'');
const vacio=v=>v===undefined||v===null||(typeof v==='string'&&!v.trim());
const numeroCanonico=v=>(typeof v==='number'||typeof v==='string'&&/^\d+(?:[.,]\d+)?$/.test(v.trim()))&&Number.isFinite(Number(String(v).replace(',','.')))&&Number(String(v).replace(',','.'))>0?Number(String(v).replace(',','.')):null;
const numeroComercial=s=>{if(!/^\d+(?:[.,]\d+)?$/.test(s)||/^[1-9]\d{0,2}[.,]\d{3}$/.test(s))return null;return numeroCanonico(s);};
const unidades={
 W:[['w|watts?|vatios?',1],['kw|kilowatts?|kilovatios?',1000]],
 L:[['l|lt|lts|litros?',1]],kg:[['kg|kilogramos?',1],['g|gramos?',0.001]],
 kWh_mes:[['(?:kwh|kilovatios?[- ]hora)\\s*(?:/\\s*(?:mes|month)|(?:al|por)\\s+mes|mensuales?)',1],['(?:kwh|kilovatios?[- ]hora)\\s*(?:/\\s*(?:ano|year)|(?:al|por)\\s+ano|anuales?)',1/12]],
 kWh_ciclo:[['kwh\\s*(?:/\\s*ciclo|por\\s+ciclo)',1]], kWh_dia:[['kwh\\s*(?:/\\s*(?:dia|24\\s*h)|por\\s+dia)',1]],
 kWh_hora:[['kwh\\s*(?:/\\s*(?:hora|h)|por\\s+hora)',1]],
 BTU_h:[['btu\\s*/\\s*(?:h|hora)|btu\\s+por\\s+hora',1]],
 pulgadas:[['pulgadas?|in|"',1]], m3_h:[['m3\\s*(?:/\\s*h(?:ora)?|por\\s+hora)',1],['m3\\s*(?:/\\s*min(?:uto)?|por\\s+minuto)',60]],
 L_min:[['(?:l|litros?)\\s*(?:/\\s*min(?:uto)?|por\\s+minuto)',1],['(?:l|litros?)\\s*(?:/\\s*s(?:egundo)?|por\\s+segundo)',60]],
 L_descarga:[['(?:l|litros?)\\s*(?:/\\s*descarga|por\\s+descarga)',1]],L_ciclo:[['(?:l|litros?)\\s*(?:/\\s*ciclo|por\\s+ciclo)',1]],
 pct:[['%|por ciento',1]], indice:[], factor:[['l\\s*/\\s*kwh\\s*/\\s*ciclo',1]],
};
function magnitud(valor,unidad,permiteNumero){
 if(permiteNumero){const n=numeroCanonico(valor);if(n!==null)return n;}
 if(typeof valor!=='string')return null;
 const s=norm(valor).replace(/\u00a0/g,' ');
 for(const [u,f] of unidades[unidad]||[]){const m=s.match(new RegExp('^(\\d+(?:[.,]\\d+)?)\\s*(?:'+u+')$','i'));if(m){const n=numeroComercial(m[1]);return n===null?null:Number((n*f).toPrecision(12));}}
 return null;
}
const n=(unidad,aliases=[],legado=[])=>({unidad,aliases,legado});
const t=(aliases=[],legado=[])=>({texto:true,aliases,legado});
const b=(aliases=[])=>({booleano:true,aliases,legado:[]});
const potencia=n('W',['potencia','potencia nominal','potencia de entrada','potencia (w)','potencia nominal (w)'],['potencia']);
const mensual=n('kWh_mes',['consumo energetico','consumo de energia','consumo mensual','consumo energetico mensual','consumo (kwh/mes)','consumo mensual (kwh)','consumo minimo energetico','consumo energetico minimo']);
const capL=n('L',['capacidad','capacidad (l)','capacidad (litros)','capacidad litros','almacenamiento','capacidad de refrigeracion','capacidad neta','capacidad bruta','capacidad total'],['capacidad']);
const capKg=n('kg',['capacidad','capacidad (kg)','capacidad de carga','capacidad de lavado','capacidad de secado']);
const ciclo=n('kWh_ciclo',['consumo energetico por ciclo','consumo de energia por ciclo','consumo (kwh/ciclo)']);
const tech=t(['tecnologia','tecnologia del equipo']);
const clase=t(['clase retiq','clase energetica retiq','eficiencia energetica retiq']);
const regla=t(['reglamento retiq','reglamento de la etiqueta retiq']);
const fuente=t(['fuente de la ficha tecnica','fuente ficha tecnica']);
const comunes={fuente_ficha_tecnica:fuente};
const etiquetadas=new Set(['NEVERAS_REFRIGERACION','AIRES_ACONDICIONADOS','HORNOS','LAVADORAS','TELEVISORES']);
const motor={potencia_w:potencia,tecnologia_motor:t(['tecnologia del motor','tecnologia motor','motor'],['tecnologia']),tipo_motor:t(['tipo de motor','tipo de alimentacion del motor']),cumple_retiq_motor_2026:b(['cumple minimo de eficiencia retiq 2026','cumple retiq motor 2026'])};
const flujoAire=n('m3_h',['caudal de aire','caudal de aire (m3/h)','flujo de aire','flujo de aire (m3/h)']);
const flujoAgua=n('L_min',['caudal','caudal nominal','caudal (l/min)','flujo de agua'],['caudal_nuevo_l_min']);
const punto=t(['tipo de punto de agua','tipo punto agua']);
const CAMPOS=Object.freeze({
 NEVERAS_REFRIGERACION:{capacidad_l:capL,consumo_kwh_mes:mensual,tipo_refrigeracion:t(['tipo de refrigeracion','tipo refrigeracion']),ahorro_relativo_pct:n('pct',['ahorro relativo','ahorro relativo (%)']),ier_pct:n('pct',['ier','ier (%)','indice de eficiencia relativa'])},
 AIRES_ACONDICIONADOS:{tecnologia:tech,subtipo_equipo:t(['subtipo de equipo','tipo de aire acondicionado']),cspf:n('indice',['cspf']),capacidad_btu_h:n('BTU_h',['capacidad','capacidad (btu/h)','capacidad de enfriamiento']),potencia_w:potencia,consumo_kwh_mes:mensual},
 LUMINARIAS:{tecnologia:tech,potencia_w:potencia},
 HORNOS:{tipo_horno:t(['tipo de horno']),energia:t(['fuente de energia','energia']),capacidad_litros:{...capL,legado:['capacidad_l']},indice_eficiencia_cavidad:n('indice',['indice de eficiencia de cavidad']),sin_etiqueta:b(['fuera del etiquetado retiq','sin etiqueta retiq']),consumo_kwh_mes:mensual,consumo_kwh_hora:n('kWh_hora',['consumo (kwh/h)','consumo por hora de uso'])},
 LAVADORAS:{capacidad_kg:capKg,consumo_kwh_ciclo:ciclo,factor_energia:n('factor',['factor de energia','factor de energia (l/kwh/ciclo)']),tecnologia:tech},
 SECADORAS:{capacidad_kg:capKg,consumo_kwh_ciclo:ciclo},
 CALENTADORES_AGUA:{capacidad_l:{...capL,legado:[]},tecnologia:tech,consumo_kwh_dia:n('kWh_dia',['consumo diario','consumo (kwh/dia)'])},
 TELEVISORES:{tamano_pulgadas:n('pulgadas',['tamano de pantalla','tamano (pulgadas)','diagonal de pantalla']),potencia_w:potencia,consumo_kwh_mes:mensual},
 MICROONDAS_VITRINAS:{subtipo_equipo:t(['subtipo de equipo']),potencia_w:potencia,termostato:b(['termostato','tiene termostato']),vidrio_doble:b(['vidrio doble','tiene vidrio doble']),aislamiento:b(['aislamiento','tiene aislamiento'])},
 EXTRACTORES:{...motor,caudal_aire_m3_h:flujoAire},VENTILADORES:{...motor,caudal_aire_m3_h:flujoAire},
 BATIDORAS_MOLINOS:{...motor,capacidad_l:{...capL,legado:[]},capacidad_kg:capKg},
 SANITARIOS:{descarga_l:n('L_descarga',['descarga','litros por descarga','consumo por descarga']),descarga_solidos_l:n('L_descarga',['descarga de solidos','litros por descarga de solidos']),descarga_liquidos_l:n('L_descarga',['descarga de liquidos','litros por descarga de liquidos'])},
 GRIFERIA:{caudal_l_min:flujoAgua,tipo_punto_agua:punto},REDUCTORES_CAUDAL:{caudal_l_min:flujoAgua,tipo_punto_agua:punto},
 LAVAVAJILLAS_INDUSTRIAL:{consumo_l_ciclo:n('L_ciclo',['consumo de agua por ciclo','consumo (l/ciclo)','litros por ciclo']),consumo_kwh_ciclo:ciclo},
});
// Solo se lee texto tecnico etiquetado, no parrafos comerciales ni porcentajes publicitarios.
function entradasProducto(producto){
 const entradas=Object.entries(obj(producto.especificaciones)).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([campo,original])=>({origen:'especificaciones',campo,original}));
 if(typeof producto.descripcion==='string')for(const linea of producto.descripcion.slice(0,100000).split(/\r?\n/)){
  const m=linea.match(/^\s*[-•]?\s*([^:\n]{1,100}):\s*(.{1,500})\s*$/u);
  if(m)entradas.push({origen:'descripcion',campo:m[1].trim(),original:m[2].trim()});
 }
 return entradas;
}
function calificador(e,campo){
 const s=norm(e.campo+' '+(typeof e.original==='string'?e.original:''));
 if(campo==='consumo_kwh_mes'&&/\bminim[oa]s?\b/.test(s))return 'minimo';
 if(campo==='capacidad_l'||campo==='capacidad_litros'){
  const bruto=/\bbrut[oa]s?\b/.test(s),neto=/\bnet[oa]s?\b/.test(s);
  if(bruto&&neto)return 'bruto_y_neto';if(bruto)return 'bruto';if(neto)return 'neto';
 }
 return null;
}
function evidenciaNumerica(e,campo,d){
 const exacto=e.origen==='especificaciones'&&(e.campo===campo||d.legado.includes(e.campo));
 const k=key(e.campo);
 // Solo una etiqueta que incluye la unidad permite un numero sin unidad.
 const unidadesEnClave={W:/_w$/,L:/_(l|litros)$/,kg:/_kg$/,kWh_mes:/_kwh_mes$/,kWh_ciclo:/_kwh_ciclo$/,kWh_dia:/_kwh_dia$/,kWh_hora:/_kwh_h$/,BTU_h:/_btu_h$/,pulgadas:/_pulgadas$/,m3_h:/_m3_h$/,L_min:/_l_min$/,L_descarga:/_l_descarga$|^litros_por_descarga/,L_ciclo:/_l_ciclo$|^litros_por_ciclo$/,pct:/_pct$/,indice:/^(cspf|indice_de_eficiencia_de_cavidad)$/,factor:/_l_kwh_ciclo$/};
 let original=e.original;
 const q=calificador(e,campo);
 if(q&&typeof original==='string'&&q!=='bruto_y_neto')original=original.replace(/\s+(?:brut[oa]s?|net[oa]s?)\s*$/i,'');
 let valor=magnitud(original,d.unidad,exacto||!!unidadesEnClave[d.unidad]?.test(k)||(d.unidad==='pct'&&/%/.test(e.campo)));
 if(q==='bruto_y_neto'||valor===null)return { ...e,valor:null,calificador:q,utilizable:false,motivo:'valor o unidad ambiguos'};
 return {...e,valor,calificador:q,utilizable:!q,motivo:q?'confirmar magnitud comparable':null};
}
function evidenciaTexto(e,campo,d){
 if(campo==='fuente_ficha_tecnica'||campo==='reglamento_retiq'||campo==='cumple_retiq_motor_2026'){
  if(e.origen!=='especificaciones')return null;
 }
 if(d.booleano){const s=norm(e.original);const valor=e.original===true||['si','true'].includes(s)?true:e.original===false||['no','false'].includes(s)?false:null;return {...e,valor,utilizable:valor!==null};}
 if(typeof e.original!=='string'||!e.original.trim())return {...e,valor:null,utilizable:false};
 const valor=e.original.trim();
 if(/^(?:no se conoce|no sabe|desconocid[oa]|n\/?a|ningun[oa]|no disponible|sin dato|sin informacion)$/i.test(norm(valor)))return {...e,valor:null,utilizable:false};
 const explicito=e.origen==='especificaciones'&&(e.campo===campo||d.legado.includes(e.campo));
 if(!explicito){
  const v=norm(valor);
  if(campo==='tipo_refrigeracion'&&!['domestica','comercial cerrada','comercial abierta'].includes(v))return {...e,valor:null,utilizable:false};
  if(campo==='tecnologia_motor'&&!/^(?:motor )?(?:ec|inverter|brushless|dc sin escobillas|dc brushless|sin escobillas|convencional|ac|dc|induccion)$/.test(v))return {...e,valor:null,utilizable:false};
  if(campo==='tipo_motor'&&!['monofasico','trifasico','otro'].includes(v))return {...e,valor:null,utilizable:false};
  if(campo==='clase_retiq'&&!/^[a-g]$/.test(v))return {...e,valor:null,utilizable:false};
  if(campo==='reglamento_retiq'&&!/\b20\d{2}\b/.test(v))return {...e,valor:null,utilizable:false};
 }
 // Para tecnologia/clase solamente etiquetas explicitas, sin afirmar RETIQ por clase A generica.
 return {...e,valor,utilizable:true};
}
function normalizarCatalogoV3(categoria,producto={}){
 const originales=obj(producto.especificaciones),nuevo={...originales,tipo_item:producto.tipo_item};
 const esquema=CAMPOS[categoria]?{...comunes,...(etiquetadas.has(categoria)?{clase_retiq:clase,reglamento_retiq:regla}:{}),...CAMPOS[categoria]}:{},entradas=entradasProducto(producto),campos={},conflictos=[],calificadores=[];
 for(const [campo,d] of Object.entries(esquema)){
  const keys=new Set([campo,...d.aliases,...d.legado].map(key));
  const esNum=!!d.unidad;
  const encontrados=entradas.filter(e=>keys.has(key(e.campo))&&!vacio(e.original)).map(e=>esNum?evidenciaNumerica(e,campo,d):evidenciaTexto(e,campo,d)).filter(Boolean);
  // Para capacidades de batidoras/molinos con dos unidades, un campo generico con la otra unidad no es conflicto.
  const candidatos=encontrados.filter(e=>e.utilizable);
  const distintos=new Map(candidatos.map(e=>[esNum?e.valor:d.booleano?e.valor:norm(e.valor),e]));
  const cal=encontrados.filter(e=>e.calificador);
  const exactosInvalidos=encontrados.filter(e=>!e.utilizable&&!e.calificador&&e.origen==='especificaciones'&&(e.campo===campo||d.legado.includes(e.campo)));
  const conflicto=distintos.size>1||(distintos.size>0&&exactosInvalidos.length>0);
  const clavesMotor=[campo,...d.legado];
  if(conflicto){for(const k of clavesMotor)delete nuevo[k];conflictos.push(campo);campos[campo]={estado:'conflicto',evidencia:encontrados};continue;}
  if(!candidatos.length){
   // Impide que un campo canonico que contiene una magnitud calificada entre por el alias de respaldo.
   for(const k of clavesMotor){if(encontrados.some(e=>e.origen==='especificaciones'&&e.campo===k&&!e.utilizable))delete nuevo[k];}
   if(cal.length)calificadores.push(campo);
   if(encontrados.length)campos[campo]={estado:cal.length?'requiere_confirmacion':'no_interpretable',evidencia:encontrados};
   continue;
  }
  // Una capacidad total y otra neta/bruta diferente no constituyen una sola magnitud comparable.
  if(cal.some(e=>e.valor!==null&&esNum&&e.valor!==candidatos[0].valor&&campo.startsWith('capacidad'))){for(const k of clavesMotor)delete nuevo[k];conflictos.push(campo);campos[campo]={estado:'conflicto',evidencia:encontrados};continue;}
  const elegido=candidatos.find(e=>e.origen==='especificaciones'&&e.campo===campo)||candidatos.find(e=>e.origen==='especificaciones')||candidatos[0];
  const canon=Object.hasOwn(originales,campo)&&(!esNum||numeroCanonico(originales[campo])!==null)&&(!d.booleano||typeof originales[campo]==='boolean'||['si','no','true','false'].includes(norm(originales[campo])));
  const legado=d.legado.find(k=>Object.hasOwn(originales,k)&&(!esNum||numeroCanonico(originales[k])!==null));
  // Conserva exactamente el formato de los snapshots ya canonicos. El motor ya admite estos respaldos.
  const usaLegado=legado&&['capacidad_l','capacidad_litros','caudal_l_min','tecnologia_motor'].includes(campo);
  if(!canon&&!usaLegado)nuevo[campo]=elegido.valor;
  campos[campo]={estado:'normalizado',valor:elegido.valor,evidencia:encontrados};
 }
 // Una clase comercial declarada es trazable, pero no se transforma en clase RETIQ.
 const declaradas=entradas.filter(e=>['eficiencia_energetica','clase_energetica'].includes(key(e.campo))&&/^[a-g]$/i.test(String(e.original).trim()));
 if(declaradas.length)campos.clase_energetica_declarada={estado:'no_acredita_retiq',evidencia:declaradas};
 return {nuevo,traza:{version:VERSION_NORMALIZACION,campos,conflictos,calificadores,...(typeof producto.url_origen==='string'&&producto.url_origen.trim()?{url_origen:producto.url_origen}:{})}};
}
function aplicarControlDatos(r,traza){
 if(r.estado==='fuera_alcance'||!traza.conflictos.length&&!traza.calificadores.length)return r;
 // Un dato ambiguo no puede ser resuelto con un calculo ni por una rama alternativa del motor.
 const etiqueta=c=>({capacidad_l:'capacidad en litros',capacidad_litros:'capacidad en litros',capacidad_kg:'capacidad en kg',consumo_kwh_mes:'consumo mensual de referencia (kWh)',potencia_w:'potencia nominal (W)',caudal_aire_m3_h:'caudal de aire (m³/h)',caudal_l_min:'caudal de agua (L/min)',tecnologia_motor:'tecnología del motor',fuente_ficha_tecnica:'fuente de la ficha técnica',reglamento_retiq:'reglamento RETIQ',clase_retiq:'clase RETIQ'})[c]||c.replace(/_/g,' ');
 const pendientes=[...new Set([...(r.pendientes||[]),...traza.conflictos.map(c=>'Datos técnicos contradictorios: '+etiqueta(c)),...traza.calificadores.map(c=>'Confirmar magnitud comparable: '+etiqueta(c))])];
 const salida={...r,estado:'pendiente_dato',pendientes,cumple_criterio_producto:null,cumple_umbral_ahorro:null};
 for(const k of ['consumo_anterior_anual','consumo_nuevo_anual','ahorro_anual_estimado','ahorro_porcentual_central','ahorro_porcentual_minimo','ahorro_porcentual_maximo','emisiones_evitadas_tco2e_anio','banda_incertidumbre'])salida[k]=null;
 delete salida.energia_adicional;
 return salida;
}
module.exports={VERSION_NORMALIZACION,CAMPOS,normalizarCatalogoV3,aplicarControlDatos};
