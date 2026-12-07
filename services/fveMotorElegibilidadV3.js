'use strict';
const parametrosV3 = require('../config/parametros_sentido_verde_v3.json');
const catalogoV3 = require('../config/taxonomia_sentido_verde_v3.json');
const VERSION = 'HORECA-V3-2026-11-19';
const CATEGORIAS = new Set(catalogoV3.map(c=>c.codigo));
const norm = x => String(x??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const pos = x => (typeof x==='number' || (typeof x==='string' && /^\d+(?:[.,]\d+)?$/.test(x.trim()))) && Number.isFinite(Number(String(x).replace(',','.'))) && Number(String(x).replace(',','.'))>0 ? Number(String(x).replace(',','.')) : null;
const red = x => x==null || !Number.isFinite(x) ? null : Number(x.toFixed(6));
const igual = (a,b) => a!=null && b!=null && Math.abs(a-b)<1e-8;
const claseA = n => norm(n.clase_retiq)==='a';
const etiqueta = n => Boolean(String(n.reglamento_retiq??'').trim());
const yes = x => x===true || ['si','true'].includes(norm(x));
const no = x => x===false || ['no','false'].includes(norm(x));
function subsector(codigo) {
  const s=String(codigo??'').trim();
  if (/^55\d{2}$/.test(s)) return 'alojamiento';
  if (/^561\d$/.test(s)) return 'restaurante_cafeteria';
  return null;
}
function horario(h) {
  if(h?.confirmado!==true || !h.dias || typeof h.dias!=='object')return null;
  const valores=Object.values(h.dias).map(t=>{
    if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(t?.inicio)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(t?.fin))return null;
    const minutos=s=>Number(s.slice(0,2))*60+Number(s.slice(3));
    const dif=minutos(t.fin)-minutos(t.inicio);
    // Equal times are ambiguous; do not assume 24 hours.
    return dif===0?null:(dif>0?dif:dif+1440)/60;
  });
  return valores.length && valores.every(v=>v!==null)?valores.reduce((a,b)=>a+b,0)/valores.length:null;
}
function evaluarActivoV3({categoria, anterior={}, nuevo={}, perfil={}, empresa={}, intervencion='reemplazo', cantidad=1, fecha=new Date(), parametros=parametrosV3}={}) {
  if(!CATEGORIAS.has(categoria)) throw new Error('Categoria V3 no implementada');
  const cfg=parametros;
  if(!(cfg?.umbral_ahorro>0&&cfg.umbral_ahorro<1)) throw new Error('Umbral V3 invalido');
  const tax=catalogoV3.find(x=>x.codigo===categoria), agua=tax.categoria==='Agua';
  const r={version_motor:'FVE-SV3-1.0.0',version_parametros:VERSION,version_taxonomia:VERSION,codigo_taxonomia:categoria,
    estado:'pendiente_dato',cumple_criterio_producto:null,cumple_umbral_ahorro:null,
    consumo_anterior_anual:null,consumo_nuevo_anual:null,ahorro_anual_estimado:null,
    ahorro_porcentual_central:null,ahorro_porcentual_minimo:null,ahorro_porcentual_maximo:null,
    emisiones_evitadas_tco2e_anio:null,unidad:agua?'m3/anio':'kWh/anio',umbral_exigido:intervencion==='reemplazo'?cfg.umbral_ahorro:null,
    banda_incertidumbre:null,supuestos:[],pendientes:[],observaciones:[],
    requiere_certificado_disposicion:intervencion==='reemplazo'&&['LUMINARIAS','NEVERAS_REFRIGERACION'].includes(categoria),
    es_ahorro_verificado:false,puede_reportarse_como_verde_confirmado:false};
  const pendiente=x=>{if(!r.pendientes.includes(x))r.pendientes.push(x);};
  let supuesto=false;
  const def=(k,v)=>{if(v==null){pendiente(k);return null;} supuesto=true;r.supuestos.push({campo:k,valor:v,origen:'referencia_V3'});return v;};
  const val=(obj,k)=>pos(obj[k]);
  const p=perfil?.metodologia==='SV_V3'?perfil.mediciones||{}:{};
  const sector=subsector(empresa.codigo_ciiu);
  if(!sector)pendiente('subsector del establecimiento');
  else if((tax.subsector==='Alojamiento'&&sector!=='alojamiento')||(tax.subsector==='Restaurantes/Cafeterías'&&sector!=='restaurante_cafeteria')){r.estado='fuera_alcance';return r;}
  if(!['reemplazo','adquisicion_nueva'].includes(intervencion)){pendiente('modalidad');return r;}
  const expansion=intervencion==='adquisicion_nueva';
  const fuenteValida = x => Boolean(String(x??'').trim())&&!/^(?:no se conoce|no sabe|desconocid[oa]|n\/?a|ningun[oa]|no disponible)$/i.test(String(x??'').trim());
  if(!fuenteValida(nuevo.fuente_ficha_tecnica))pendiente('ficha técnica del producto nuevo');
  const comparable=(a,b,descripcion)=>{if(!expansion&&!igual(a,b))pendiente('capacidad o función comparable: '+descripcion);};
  const comparar=(a,b,k)=>{if(a==null)pendiente('dato anterior: '+k);if(b==null)pendiente('dato nuevo: '+k);return [a,b];};
  const dias=()=>{const d=val(anterior,'dias_anio');if(d&&Number.isInteger(d)&&d<=366){r.supuestos.push({campo:'dias_anio',valor:d,origen:'inventario_declarado'});return d;}return def('dias_anio',cfg.dias_operacion[sector]);};
  const horas=(defaultValue,{usarHorario=false,soloHorario=false}={})=>{
    if(usarHorario||perfil?.modo==='jornada'){const h=horario(empresa.horario_operacion);if(h!=null){r.supuestos.push({campo:'horas_dia',valor:h,origen:'horario_empresa'});return h;}}
    if(!soloHorario&&perfil?.modo!=='jornada'&&p.horas_uso_dia===0){pendiente('uso real mayor que cero');return null;}
    if(!soloHorario&&perfil?.modo!=='jornada'&&pos(p.horas_uso_dia)!=null&&p.horas_uso_dia<=24){r.supuestos.push({campo:'horas_dia',valor:pos(p.horas_uso_dia),origen:'declarado_empresa'});return pos(p.horas_uso_dia);}
    return def('horas_dia',defaultValue);
  };
  const ciclos=(k,d)=>{const n=pos(p[k]);if(n!=null){r.supuestos.push({campo:k,valor:n,origen:'declarado_empresa'});return n;}if(p[k]===0){pendiente('uso real mayor que cero');return null;}return def(k,d);};
  const potencia=(h)=>{const [a,b]=comparar(val(anterior,'potencia_anterior_w'),val(nuevo,'potencia_w')??val(nuevo,'potencia'),'potencia nominal (W)'); const d=dias();return a&&b&&h&&d?[a*h*d/1000,b*h*d/1000]:[null,null];};
  const mensual=()=>comparar(val(anterior,'consumo_actual_kwh_mes'),val(nuevo,'consumo_kwh_mes'),'consumo mensual (kWh)').map(x=>x==null?null:x*12);
  const productoConClase=(indice,limite,mayor)=>{
    if(!etiqueta(nuevo)||!norm(nuevo.clase_retiq)||indice==null)return null;
    return claseA(nuevo)&&(mayor?indice>=limite:indice<limite);
  };
  let antes=null,despues=null,criterio=null,reglaComparativa=false;
  const u=cfg.uso[categoria]||{};
  switch(categoria){
    case 'NEVERAS_REFRIGERACION': {
      const t=norm(nuevo.tipo_refrigeracion), a=val(anterior,'capacidad_actual_l'), b=val(nuevo,'capacidad_l')??val(nuevo,'capacidad');
      comparable(a,b,'volumen de refrigeración');
      if(!expansion){r.supuestos.push({campo:'horas_dia',valor:u.horas_dia,origen:'referencia_V3'});if(norm(anterior.tipo_refrigeracion)!==t)pendiente('tipo de refrigeración comparable');}
      if(t==='domestica') {const x=val(nuevo,'ahorro_relativo_pct');criterio=etiqueta(nuevo)&&norm(nuevo.clase_retiq)&&x!=null?claseA(nuevo)&&x>=67:null;}
      else if(t==='comercial cerrada'){const x=val(nuevo,'ier_pct');criterio=etiqueta(nuevo)&&norm(nuevo.clase_retiq)&&x!=null?claseA(nuevo)&&x<=40:null;}
      else if(t==='comercial abierta'){reglaComparativa=true;criterio=val(nuevo,'consumo_kwh_mes')!=null?true:null;}
      if(!expansion){let old=val(anterior,'consumo_actual_kwh_mes'),n=val(nuevo,'consumo_kwh_mes');const edad=fecha.getFullYear()-Number(anterior.anio_equipo_anterior);
        if(old==null&&n!=null&&igual(a,b)&&criterio===true&&claseA(nuevo)&&Number.isInteger(edad)&&edad>=5&&Number(anterior.anio_equipo_anterior)>1900)old=def('consumo_anterior_kwh_mes',n*(edad>10?cfg.referencias.nevera_factor_mas_10:cfg.referencias.nevera_factor_5_a_10));
        [antes,despues]=comparar(old,n,'consumo mensual (kWh)').map(x=>x==null?null:x*12);}
      break;
    }
    case 'AIRES_ACONDICIONADOS': {
      const t=norm(nuevo.tecnologia),x=val(nuevo,'cspf');
      if(/\binverter\b/.test(t)&&!/(?:no|sin)\s+(?:es\s+)?inverter/.test(t))criterio=true;
      else if(/multisplit|vrf|portatil/.test(norm(nuevo.subtipo_equipo)||t)){criterio=val(nuevo,'consumo_kwh_mes')!=null||val(nuevo,'potencia_w')!=null?true:null;reglaComparativa=true;}
      else criterio=productoConClase(x,5.5,true);
      comparable(val(anterior,'capacidad_actual_btu_h'),val(nuevo,'capacidad_btu_h'),'capacidad BTU/h');
      if(!expansion){if(val(anterior,'consumo_actual_kwh_mes')&&val(nuevo,'consumo_kwh_mes'))[antes,despues]=mensual();else [antes,despues]=potencia(horas(norm(empresa.municipio)==='la dorada'?u.horas_dia_la_dorada:u.horas_dia));}break;
    }
    case 'LUMINARIAS': {
      const t=norm(anterior.tecnologia_anterior),n=norm(nuevo.tecnologia);
      criterio=n&&t?/incandesc|halogen|fluorescen/.test(t)&&/\bled\b/.test(n):null;
      if(expansion){criterio=null;pendiente('criterio LED para expansión sin equipo retirado');break;}
      let a=val(anterior,'potencia_anterior_w'), b=val(nuevo,'potencia_w');
      if(a==null){const w=cfg.referencias.luminaria_w;const ref=/incandesc/.test(t)?w.incandescente:/halogen/.test(t)?w.halogena:/fluorescen.*compact/.test(t)?w.fluorescente_compacta:/t8/.test(t)?w.tubo_t8_con_balasto:null;if(ref!=null)a=def('potencia_anterior_w',ref);}
      const h=horas(u.horas_dia,{usarHorario:true,soloHorario:true}),d=dias();comparar(a,b,'potencia (W)');if(a&&b&&h&&d){antes=a*h*d/1000;despues=b*h*d/1000;}break;
    }
    case 'HORNOS': {
      const t=norm(nuevo.tipo_horno), cap=val(nuevo,'capacidad_litros')??val(nuevo,'capacidad_l');
      if(/gas/.test(t)||/gas/.test(norm(anterior.energia_anterior))&&!expansion){criterio=false;break;}
      if(t!=='electrico'&&norm(nuevo.energia)!=='electricidad'){pendiente('fuente eléctrica del horno');break;}
      if(!expansion&&!/electri/.test(norm(anterior.energia_anterior)))pendiente('fuente eléctrica del horno anterior');
      comparable(val(anterior,'capacidad_actual_l'),cap,'volumen de cavidad');
      if(cap!=null&&cap<=120&&norm(nuevo.clase_retiq))criterio=productoConClase(val(nuevo,'indice_eficiencia_cavidad'),82,false);
      else if(cap!=null&&(cap>120||yes(nuevo.sin_etiqueta))){reglaComparativa=true;criterio=val(nuevo,'consumo_kwh_mes')!=null||val(nuevo,'consumo_kwh_hora')!=null?true:null;}
      if(!expansion){let a=val(anterior,'consumo_actual_kwh_mes'),b=val(nuevo,'consumo_kwh_mes');if(b!=null){if(a==null)a=def('consumo_anterior_kwh_mes',b*cfg.referencias.factor_equipo_nuevo);[antes,despues]=comparar(a,b,'consumo mensual').map(x=>x==null?null:x*12);}else{const n=val(nuevo,'consumo_kwh_hora');const h=horas(u.horas_dia),d=dias();if(n&&h&&d){despues=n*h*d;antes=a!=null?a*12:def('consumo_anterior_anual',despues*cfg.referencias.factor_equipo_nuevo);}else pendiente('consumo de ficha del horno nuevo');}}break;
    }
    case 'LAVADORAS': case 'SECADORAS': {
      const cap=val(nuevo,'capacidad_kg');comparable(val(anterior,'capacidad_actual_kg'),cap,'capacidad en kg');
      const b=val(nuevo,'consumo_kwh_ciclo');let a=val(anterior,'consumo_actual_kwh_ciclo');
      if(categoria==='LAVADORAS'&&cap!=null&&cap<=25){criterio=productoConClase(val(nuevo,'factor_energia'),150,true);if(!/automat/.test(norm(nuevo.tecnologia)))pendiente('lavadora automática');}
      else if(categoria==='SECADORAS'||cap!=null&&cap>25){reglaComparativa=true;criterio=b!=null?true:null;}
      if(!expansion){if(a==null&&b!=null)a=def('consumo_anterior_kwh_ciclo',b*cfg.referencias.factor_equipo_nuevo);const c=ciclos('ciclos_semana',u.ciclos_semana);comparar(a,b,'kWh/ciclo');if(a&&b&&c){antes=a*c*52;despues=b*c*52;}}break;
    }
    case 'CALENTADORES_AGUA': {
      const n=norm(nuevo.tecnologia),a=norm(anterior.tecnologia_anterior);
      const tipoNuevo=/bomba de calor|solar termico.*respaldo electrico|electrico de paso/.test(n);
      if(!n||!a&&!expansion)criterio=null;else criterio=tipoNuevo&&(expansion||/resistencia.*acumulacion/.test(a));
      if(!expansion&&norm(anterior.energia_anterior)!=='electricidad')pendiente('calentador anterior eléctrico');
      comparable(val(anterior,'capacidad_actual_l'),val(nuevo,'capacidad_l'),'capacidad de agua caliente');
      reglaComparativa=true;
      if(!expansion){const w=val(anterior,'potencia_anterior_w'),d=dias(),h=def('horas_equivalentes_dia',u.horas_equivalentes_dia);const kwh=val(nuevo,'consumo_kwh_dia');if(w&&d&&h&&kwh){antes=w*h*d/1000;despues=kwh*d;}else pendiente('consumo diario comparable de ficha del calentador nuevo');}break;
    }
    case 'TELEVISORES': {
      comparable(val(anterior,'tamano_actual_pulgadas'),val(nuevo,'tamano_pulgadas'),'tamaño de pantalla');
      const antesEtiqueta=fecha.toISOString().slice(0,10)<'2027-06-26';
      reglaComparativa=antesEtiqueta;criterio=antesEtiqueta?(val(nuevo,'potencia_w')!=null?true:null):etiqueta(nuevo)&&norm(nuevo.clase_retiq)?claseA(nuevo):null;
      if(!expansion){if(val(anterior,'consumo_actual_kwh_mes')&&val(nuevo,'consumo_kwh_mes'))[antes,despues]=mensual();else [antes,despues]=potencia(horas(sector==='alojamiento'?u.horas_dia_por_habitacion:u.horas_dia_restaurante));}break;
    }
    case 'MICROONDAS_VITRINAS': {
      const t=norm(nuevo.subtipo_equipo||nuevo.tipo_item),vitrina=/vitrina/.test(t);
      reglaComparativa=true;
      if(vitrina){criterio=yes(nuevo.termostato)&&(yes(nuevo.vidrio_doble)||yes(nuevo.aislamiento))?true:no(nuevo.termostato)||no(nuevo.vidrio_doble)&&no(nuevo.aislamiento)?false:null;}
      else if(/microondas/.test(t))criterio=val(nuevo,'potencia_w')!=null?true:null;
      if(!expansion)[antes,despues]=potencia(horas(vitrina?null:u.horas_dia_microondas,{usarHorario:vitrina,soloHorario:vitrina}));break;
    }
    case 'EXTRACTORES': case 'VENTILADORES': case 'BATIDORAS_MOLINOS': {
      const t=norm(nuevo.tecnologia_motor||nuevo.tecnologia),w=val(nuevo,'potencia_w');
      if(/^(?:motor )?(?:ec|inverter|brushless|dc sin escobillas|dc brushless|sin escobillas)$/.test(t))criterio=true;
      else if(t&&w>=750&&/trifas/.test(norm(nuevo.tipo_motor))){criterio=yes(nuevo.cumple_retiq_motor_2026)?true:no(nuevo.cumple_retiq_motor_2026)?false:null;}
      else if(t)criterio=false;
      if(categoria==='BATIDORAS_MOLINOS'){const l=val(anterior,'capacidad_actual_l'),kg=val(anterior,'capacidad_actual_kg');if(!expansion&&!igual(l,val(nuevo,'capacidad_l'))&&!igual(kg,val(nuevo,'capacidad_kg')))pendiente('capacidad comparable en litros o kg');}
      else comparable(val(anterior,'caudal_aire_actual_m3_h'),val(nuevo,'caudal_aire_m3_h'),'caudal de aire');
      if(!expansion)[antes,despues]=potencia(horas(u.horas_dia));break;
    }
    case 'SANITARIOS': {
      const ponderado=(s,l,simple)=>s!=null&&l!=null?0.25*s+0.75*l:simple;
      let a=ponderado(val(anterior,'descarga_solidos_actual_l'),val(anterior,'descarga_liquidos_actual_l'),val(anterior,'descarga_anterior_l'));
      const b=ponderado(val(nuevo,'descarga_solidos_l'),val(nuevo,'descarga_liquidos_l'),val(nuevo,'descarga_l'));
      criterio=b==null?null:b<=4.8;
      if(!expansion){if(a==null&&yes(anterior.sanitario_antiguo))a=def('descarga_anterior_l',cfg.referencias.sanitario_l_descarga);const d=dias();const c=sector==='alojamiento'?null:def('descargas_dia',u.descargas_dia_restaurante_por_aparato);if(sector==='alojamiento')pendiente('habitaciones ocupadas asociadas al sanitario');comparar(a,b,'litros por descarga');if(a&&b&&c&&d){antes=a*c*d/1000;despues=b*c*d/1000;}}break;
    }
    case 'GRIFERIA': case 'REDUCTORES_CAUDAL': {
      const t=norm(anterior.tipo_punto_agua||nuevo.tipo_punto_agua),b=val(nuevo,'caudal_l_min')??val(nuevo,'caudal_nuevo_l_min');
      let a=val(anterior,'caudal_anterior_l_min');
      const limite=categoria==='GRIFERIA'?6:/ducha/.test(t)?9:/cocina|lavamanos|lavaplatos/.test(t)?6:null;
      criterio=b!=null&&limite!=null?b<=limite:null;
      if(!expansion){if(a==null&&yes(anterior.grifo_sin_aireador))a=def('caudal_anterior_l_min',cfg.referencias.grifo_sin_aireador_l_min);const m=def('minutos_dia',/cocina|lavaplatos/.test(t)?u.minutos_dia_cocina:/lavamanos/.test(t)?u.minutos_dia_lavamanos:null);const d=dias();comparar(a,b,'caudal (L/min)');if(a&&b&&m&&d){antes=a*m*d/1000;despues=b*m*d/1000;}}break;
    }
    case 'LAVAVAJILLAS_INDUSTRIAL': {
      let a=val(anterior,'consumo_actual_l_ciclo'),b=val(nuevo,'consumo_l_ciclo');reglaComparativa=true;criterio=b!=null?true:null;
      if(!expansion){if(a==null&&b!=null)a=def('consumo_anterior_l_ciclo',b*cfg.referencias.factor_equipo_nuevo);const c=ciclos('ciclos_dia',u.ciclos_dia),d=dias();comparar(a,b,'litros por ciclo');if(a&&b&&c&&d){antes=a*c*d/1000;despues=b*c*d/1000;let e=val(anterior,'consumo_actual_kwh_ciclo'),n=val(nuevo,'consumo_kwh_ciclo');if(e==null&&n!=null)e=def('consumo_anterior_kwh_ciclo',n*cfg.referencias.factor_equipo_nuevo);if(e&&n){r.energia_adicional={consumo_anterior_anual:red(e*c*d*cantidad),consumo_nuevo_anual:red(n*c*d*cantidad),ahorro_kwh_anio:red((e-n)*c*d*cantidad),emisiones_evitadas_tco2e_anio:red((e-n)*c*d*cantidad*cfg.factor_emision_kgco2e_kwh/1000)};}}}break;
    }
  }
  r.cumple_criterio_producto=criterio;
  if(expansion&&reglaComparativa){pendiente('criterio de expansión sin equipo retirado');}
  if(criterio==null)pendiente('criterio técnico de la categoría');
  if(criterio===false&&fuenteValida(nuevo.fuente_ficha_tecnica)){r.estado='no_elegible';return r;}
  if(expansion){if(!r.pendientes.length)r.estado='elegible';return r;}
  if(!(antes>0&&despues>0))pendiente('consumos comparables para el cálculo de ahorro');
  if(!Number.isInteger(Number(cantidad))||Number(cantidad)<1)pendiente('cantidad de equipos');
  if(r.pendientes.length){delete r.energia_adicional;return r;}
  const alta=['LUMINARIAS','NEVERAS_REFRIGERACION'].includes(categoria);
  const evidenciaAnterior=fuenteValida(anterior.fuente_ficha_tecnica);
  const banda=supuesto||['SANITARIOS','GRIFERIA','REDUCTORES_CAUDAL'].includes(categoria)?cfg.incertidumbre.supuesto_o_default:alta?cfg.incertidumbre.alta:evidenciaAnterior?cfg.incertidumbre.fichas_ambos:cfg.incertidumbre.supuesto_o_default;
  const central=(antes-despues)/antes;
  const minimo=central-Math.abs(central)*banda,maximo=central+Math.abs(central)*banda;
  Object.assign(r,{consumo_anterior_anual:red(antes*cantidad),consumo_nuevo_anual:red(despues*cantidad),ahorro_anual_estimado:red((antes-despues)*cantidad),
    ahorro_porcentual_central:red(100*central),ahorro_porcentual_minimo:red(100*minimo),ahorro_porcentual_maximo:red(100*maximo),banda_incertidumbre:banda,
    cumple_umbral_ahorro:minimo+1e-12>=cfg.umbral_ahorro});
  if(!agua&&antes>despues)r.emisiones_evitadas_tco2e_anio=red((antes-despues)*cantidad*cfg.factor_emision_kgco2e_kwh/1000);
  r.estado=r.cumple_umbral_ahorro?'elegible':'no_alcanza_umbral';
  return r;
}
module.exports={evaluarActivoV3,CATEGORIAS,VERSION,subsector,horario};
