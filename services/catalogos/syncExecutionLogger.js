'use strict';
const pool = require('../../db');
const { extractCatalogLaPipa } = require('./laPipaCrawler');
const { extractCatalogComercialCaldas, procesarFichasPorLotesAPowerAutomate } = require('./comercialCaldasCrawler');
const VERSION = 'FVE-CATALOGO-SYNC-2026-12-02';
// Session advisory lock on the SAME connection used for catalog writes. The existing
// unique active-row index is an additional protection against concurrent requests.
const LOCK = 2026120205;
const ACTIVE = `SELECT * FROM public.catalogo_sincronizacion WHERE estado IN ('pendiente','procesando') ORDER BY id_sincronizacion DESC LIMIT 1`;
const SOURCES = [
  {
    id: 5,
    nombre: 'La Pipa',
    nombreEsperado: /\bla\s*pipa\b/i,
    hosts: ['lapipa.com', 'www.lapipa.com'],
    extraer: extractCatalogLaPipa
  },
  {
    id: 6,
    nombre: 'Comercial Caldas',
    nombreEsperado: /\bcomercial\s+caldas\b/i,
    hosts: ['comercialcaldas.com', 'www.comercialcaldas.com'],
    extraer: extractCatalogComercialCaldas,
    procesar: procesarFichasPorLotesAPowerAutomate
  },
];
// The shared manual and scheduled coordinator excludes the paused provider.
const ACTIVE_SOURCES = SOURCES.filter(s => s.id !== 5);
const totals = () => ({
  encontrados: 0,
  creados: 0,
  actualizados: 0,
  sin_cambios: 0,
  desactivados: 0
});
const hasText = v => typeof v === 'string' && v.trim() !== '';
const useful = v => v !== null && v !== undefined && !(typeof v === 'string' && !v.trim()) && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length);

function specs(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const clean = Object.fromEntries(Object.entries(v).filter(([, value]) => useful(value)));
  return Object.keys(clean).length ? clean : null;
}

function validProduct(p, source) {
  if (!p || !hasText(p.nombre) || !hasText(p.categoria) || !hasText(p.url) ||
    typeof p.precio !== 'number' || !Number.isFinite(p.precio) || p.precio < 0 || typeof p.disponible !== 'boolean')
    throw Error('Producto sin datos comerciales comprobables');
  const url = new URL(p.url);
  if (url.protocol !== 'https:' || !source.hosts.includes(url.hostname) || url.username || url.password || url.port)
    throw Error('URL fuera del proveedor');
  return { ...p, especificaciones: specs(p.especificaciones), descripcion: hasText(p.descripcion) ? p.descripcion : null };
}

function dedupe(products, source) {
  if (!Array.isArray(products) || !products.length) throw Error('La fuente no devolvio productos. Catalogo protegido.');
  const result = new Map();
  for (const row of products) {
    const p = validProduct(row, source);
    result.set(p.url, p);
  }
  return [...result.values()];
}

function safeError(e) {
  // Keep technical messages, never log external response bodies, signed URLs or credentials.
  const msg = String(e?.message || 'Error no clasificado');
  if (/Power Automate/i.test(msg))
    return 'Fallo en el procesamiento de fichas tecnicas por Power Automate' + (msg.match(/respondió (\d{3})/)?.[1] ? ' (HTTP ' + msg.match(/respondió (\d{3})/)[1] + ')' : '');
  return msg.replace(/https?:\/\/[^\s]+/gi, raw => {
    try {
      const u = new URL(raw);
      return SOURCES.some(s => s.hosts.includes(u.hostname)) ? u.origin + u.pathname : '[URL externa]';
    } catch {
      return '[URL]';
    }
  }).slice(0, 600);
}

async function log(c, id, nivel, proveedor, etapa, mensaje, detalle = {}) {
  await c.query(`INSERT INTO public.catalogo_sincronizacion_log
    (id_sincronizacion,nivel,proveedor,etapa,mensaje,detalle,created_at)
    VALUES ($1,$2,$3,$4,$5,$6::jsonb,now())`, [id, nivel, proveedor || 'Sistema', etapa, String(mensaje).slice(0, 1000), JSON.stringify(detalle)]);
}

async function comprobarProveedor(c, s) {
  const r = await c.query('SELECT id_proveedor,razon_social,estado FROM public.proveedor WHERE id_proveedor=$1', [s.id]);
  if (r.rowCount !== 1 || !s.nombreEsperado.test(r.rows[0].razon_social) || r.rows[0].estado !== 'activo')
    throw Error('Identidad o estado del proveedor no confirmado: ' + s.nombre);
}

function convertirFicha(p, datos) {
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return { ...p, especificaciones: null, descripcion: null };
  const { descripcion, Descripcion, NombreArchivo, nombreArchivo, Referencia, referencia, url, ...rest } = datos;
  return { ...p, descripcion: hasText(descripcion ?? Descripcion) ? descripcion ?? Descripcion : null, especificaciones: specs(rest) };
}

async function preparar(s, ev, includeImages = false) {
  const productos = dedupe(await s.extraer({ onEvent: ev, includeImages }), s);
  let faltantes = 0, fallos = 0;
  if (!s.procesar) {
    const sinSpecs = productos.filter(p => !p.especificaciones).length;
    if (sinSpecs) await ev('WARN', 'FICHAS', `${sinSpecs} productos sin especificaciones recuperadas; se conservan las existentes`);
    return { productos, faltantes, fallos };
  }
  const conPdf = productos.filter(p => p.pdfContenido);
  faltantes = productos.length - conPdf.length;
  fallos = productos.filter(p => ['error_temporal', 'error_descarga'].includes(p.pdfEstado)).length;
  await ev('INFO', 'FICHAS', `Fichas recuperadas: ${conPdf.length} de ${productos.length}`, { con_pdf: conPdf.length, sin_pdf: faltantes, errores_descarga: fallos });
  let resultados = new Map();
  if (conPdf.length) {
    try {
      resultados = await s.procesar(conPdf, 10);
    } catch (e) {
      throw Error('Power Automate: ' + safeError(e));
    }
    if (!(resultados instanceof Map) || resultados.size !== conPdf.length || conPdf.some(p => !resultados.has(p.url)))
      throw Error('Power Automate no devolvio resultados completos');
    if (conPdf.some(p => !specs(convertirFicha(p, resultados.get(p.url)).especificaciones))) {
      await ev('WARN', 'FICHAS', 'Hay fichas sin especificaciones utilizables; se conservan las anteriores');
    }
  }
  const final = productos.map(p => convertirFicha(p, resultados.get(p.url)));
  return { productos: final, faltantes, fallos };
}

async function guardar(c, s, productos, usuario, id) {
  const cuenta = totals();
  cuenta.encontrados = productos.length;
  await c.query('BEGIN');
  try {
    await comprobarProveedor(c, s);
    for (const p of productos) {
      const previo = await c.query(`SELECT id_item,id_proveedor,estado FROM public.item_catalogo WHERE url_origen=$1 FOR UPDATE`, [p.url]);
      if (previo.rowCount && Number(previo.rows[0].id_proveedor) !== s.id) throw Error('URL ya pertenece a otro proveedor; no se modifica');
      if (previo.rowCount && previo.rows[0].estado !== 'activo') {
        cuenta.sin_cambios++;
        continue;
      }
      const r = await c.query(`INSERT INTO public.item_catalogo AS i
        (tipo_item,nombre,descripcion,especificaciones,precio_base,disponible,id_proveedor,estado,url_origen,created_at,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'activo',$8,now(),$9)
        ON CONFLICT (url_origen) DO UPDATE SET
          nombre=EXCLUDED.nombre, descripcion=COALESCE(EXCLUDED.descripcion,i.descripcion),
          especificaciones=CASE WHEN EXCLUDED.especificaciones IS NULL THEN i.especificaciones::jsonb
            WHEN i.nombre=EXCLUDED.nombre AND jsonb_typeof(i.especificaciones::jsonb)='object'
              THEN (i.especificaciones::jsonb || EXCLUDED.especificaciones::jsonb)
            ELSE EXCLUDED.especificaciones::jsonb END,
          precio_base=EXCLUDED.precio_base,disponible=EXCLUDED.disponible,
          updated_at=now(),updated_by=$9
        WHERE i.id_proveedor=EXCLUDED.id_proveedor AND i.estado='activo' AND
        (i.nombre,i.descripcion,i.especificaciones::jsonb,i.precio_base,i.disponible)
        IS DISTINCT FROM (EXCLUDED.nombre,COALESCE(EXCLUDED.descripcion,i.descripcion),(CASE WHEN EXCLUDED.especificaciones IS NULL THEN i.especificaciones::jsonb
            WHEN i.nombre=EXCLUDED.nombre AND jsonb_typeof(i.especificaciones::jsonb)='object'
              THEN (i.especificaciones::jsonb || EXCLUDED.especificaciones::jsonb)
            ELSE EXCLUDED.especificaciones::jsonb END)::jsonb,EXCLUDED.precio_base,EXCLUDED.disponible)
        RETURNING id_item`, [p.categoria, p.nombre, p.descripcion, p.especificaciones === null ? null : JSON.stringify(p.especificaciones), p.precio, p.disponible, s.id, p.url, usuario]);
      if (!r.rowCount) {
        // Concurrent insertion with the same URL by another provider must not be mistaken for unchanged.
        const check = await c.query('SELECT id_proveedor FROM public.item_catalogo WHERE url_origen=$1', [p.url]);
        if (!check.rowCount || Number(check.rows[0].id_proveedor) !== s.id) throw Error('Conflicto de proveedor en URL');
        cuenta.sin_cambios++;
      }
      else if (previo.rowCount)
        cuenta.actualizados++;
      else
        cuenta.creados++;
    }
    await log(c, id, 'INFO', s.nombre, 'CATALOGO', 'Cambios de proveedor registrados; ausentes conservados', cuenta);
    await c.query('COMMIT');
    return cuenta;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  }
}

function reporte(inicio, proveedores, estado, fin = null, totalFuentes = SOURCES.length) {
  const resumen = totals();
  for (const p of proveedores)
    for (const key of Object.keys(resumen))
      resumen[key] += p[key] || 0;
  return {
    motor: VERSION,
    inicio,
    fin,
    estado,
    resumen,
    proveedores,
    total_fuentes: totalFuentes,
    fuentes_exitosas: proveedores.filter(p => p.estado !== 'fallida').length,
    fuentes_completas: proveedores.filter(p => p.estado === 'completada').length,
    fuentes_parciales: proveedores.filter(p => p.estado === 'parcial').length,
    fuentes_fallidas: proveedores.filter(p => p.estado === 'fallida').length,
    duracion_segundos: Math.round((Date.parse(fin || new Date().toISOString()) - Date.parse(inicio)) / 1000)
  };
}

//function crearSincronizador({ db = pool, sources = ACTIVE_SOURCES, images } = {}) {
function crearSincronizador({db=pool,sources=SOURCES.filter(s=>s.id!==5)}={}){
  // Tests can inject the image service; commercial synchronization stays independent.
  const getImages = () => images ?? (db === pool ? require('./catalogImages') : null);

  async function ejecutar(c, row) {
    const id = row.id_sincronizacion, inicio = new Date(row.inicio).toISOString(), proveedores = [];
    let errorGeneral = null;
    try {
      await log(c, id, 'INFO', null, 'INICIO', 'Sincronizacion iniciada', { origen: row.origen });
      for (const s of sources) {
        const start = new Date().toISOString();
        let advertencias = 0, errores = 0;
        const ev = async (n, e, m, d = {}) => {
          if (n === 'WARN') advertencias++;
          if (n === 'ERROR') errores++;
          await log(c, id, n, s.nombre, e, m, d);
        };
        let resultado = {
          ...totals(),
          proveedor: s.nombre,
          id_proveedor: s.id,
          inicio: start,
          estado: 'fallida',
          error: null,
          desactivacion_omitida: true
        };
        try {
          await comprobarProveedor(c, s);
          await ev('INFO', 'PROVEEDOR', 'Extraccion iniciada');
          let imageService = null, includeReferences = false, includeCopies = false;
          try {
            imageService = getImages();
            includeReferences = imageService?.referenceEnabled?.(s.id) === true;
            includeCopies = !!imageService && await imageService.permitted(c, s.id);
          } catch (_) {
            await ev('INFO', 'IMAGENES', 'Consulta de autorizacion de copias no disponible; sincronizacion comercial intacta');
          }
          const includeImages = includeReferences || includeCopies;
          const p = await preparar(s, ev, includeImages);
          resultado.encontrados = p.productos.length;
          const saved = await guardar(c, s, p.productos, row.solicitado_por || 1, id);
          resultado = {
            ...resultado,
            ...saved,
            estado: (advertencias || p.faltantes || p.fallos) ? 'parcial' : 'completada',
            fichas_no_recuperadas: p.faltantes,
            errores_descarga: p.fallos
          };
          await ev('INFO', 'PROVEEDOR', 'Extraccion y guardado finalizados', { encontrados: saved.encontrados });
          // Image failures never roll back prices, availability, or technical specifications.
          if (includeReferences) {
            try {
              resultado.imagenes_referencia = await imageService.refreshReferences(c, s.id, p.productos);
              await ev('INFO', 'IMAGENES', 'URLs de referencia guardadas sin copias locales', resultado.imagenes_referencia);
            } catch (_) {
              resultado.imagenes_referencia = { estado: 'no_completada' };
              await ev('INFO', 'IMAGENES', 'Recuperacion de enlaces no completada; catalogo comercial conservado');
            }
          }
          if (includeCopies) {
            try {
              resultado.imagenes = await imageService.refreshProducts(c, s.id, p.productos);
              await ev('INFO', 'IMAGENES', 'Fotografias externas: recuperacion independiente', resultado.imagenes);
            } catch (_) {
              resultado.imagenes = { estado: 'no_completada' };
              await ev('INFO', 'IMAGENES', 'Recuperacion de imagenes no completada; catalogo comercial conservado');
            }
          }
        } catch (e) {
          errores++;
          if (resultado.estado === 'completada') resultado.estado = 'parcial';
          resultado.error = safeError(e);
          await log(c, id, 'ERROR', s.nombre, 'PROVEEDOR', resultado.error);
        }
        resultado.fin = new Date().toISOString();
        resultado.duracion_segundos = Math.round((Date.parse(resultado.fin) - Date.parse(start)) / 1000);
        resultado.advertencias_detectadas = advertencias;
        resultado.errores_detectados = errores;
        proveedores.push(resultado);
        await c.query('UPDATE public.catalogo_sincronizacion SET reporte=$2::jsonb,updated_at=now() WHERE id_sincronizacion=$1', [id, JSON.stringify(reporte(inicio, proveedores, 'procesando', null, sources.length))]);
      }
    } catch (e) {
      errorGeneral = safeError(e);
      console.error('Error de sincronizacion:', errorGeneral);
    }
    const estado = errorGeneral || !proveedores.some(p => p.estado !== 'fallida') ? 'fallida' : proveedores.every(p => p.estado === 'completada') ? 'completada' : 'completada_con_errores';
    const fin = new Date().toISOString();
    const rep = reporte(inicio, proveedores, estado, fin);
    rep.total_fuentes = sources.length;
    await c.query('BEGIN');
    try {
      await log(c, id, estado === 'fallida' ? 'ERROR' : estado === 'completada' ? 'INFO' : 'WARN', null, 'FIN', 'Sincronizacion ' + estado, rep.resumen);
      await c.query('UPDATE public.catalogo_sincronizacion SET estado=$2,fin=$3,reporte=$4::jsonb,error=$5,updated_at=now() WHERE id_sincronizacion=$1', [id, estado, fin, JSON.stringify(rep), errorGeneral]);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    }
    return rep;
  }

  async function iniciarSincronizacion({ origen, usuario = null } = {}) {
    if (!['manual', 'automatico'].includes(origen) || origen === 'manual' && (!Number.isSafeInteger(usuario) || usuario < 1))
      throw Error('Origen o usuario invalido');
    const c = await db.connect();
    let locked = false, handedOff = false, connectionError = null;
    const onError = e => {
      connectionError = e;
      console.error('Conexion de sincronizacion interrumpida:', e.code || 'ERROR');
    };
    c.on?.('error', onError);
    const liberar = async () => {
      try {
        if (locked && !connectionError) await c.query('SELECT pg_advisory_unlock($1)', [LOCK]);
      } catch (e) {
        connectionError = e;
      } finally {
        c.removeListener?.('error', onError);
        c.release(connectionError || undefined);
      }
    };
    try {
      locked = (await c.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK])).rows[0].ok === true;
      if (!locked) return { aceptada: false, sincronizacion: (await c.query(ACTIVE)).rows[0] || null };
      let active = (await c.query(ACTIVE)).rows[0];
      // Recover only interrupted executions created by this same locking protocol.
      // Never reinterpret or mark an older execution as failed merely because of its age.
      if (active?.reporte?.motor === VERSION) {
        await c.query('BEGIN');
        try {
          await log(c, active.id_sincronizacion, 'ERROR', null, 'FIN', 'Ejecucion anterior interrumpida; se conservan los cambios ya confirmados');
          const rep = { ...active.reporte, estado: 'fallida', fin: new Date().toISOString() };
          await c.query(`UPDATE public.catalogo_sincronizacion SET estado='fallida',fin=now(),error='Ejecucion interrumpida',reporte=$2::jsonb,updated_at=now() WHERE id_sincronizacion=$1`, [active.id_sincronizacion, JSON.stringify(rep)]);
          await c.query('COMMIT');
          active = null;
        } catch (e) {
          await c.query('ROLLBACK');
          throw e;
        }
      }
      if (active) return { aceptada: false, sincronizacion: active };
      const inicio = new Date().toISOString();
      let row;
      try {
        row = (await c.query(`INSERT INTO public.catalogo_sincronizacion (origen,estado,solicitado_por,inicio,reporte,updated_at) VALUES ($1,'procesando',$2,$3,$4::jsonb,now()) RETURNING *`, [origen, usuario, inicio, JSON.stringify(reporte(inicio, [], 'procesando', null, sources.length))])).rows[0];
      } catch (e) {
        if (e.code === '23505' && e.constraint === 'uq_catalogo_sync_activa')
          return { aceptada: false, sincronizacion: (await c.query(ACTIVE)).rows[0] || null };
        throw e;
      }
      handedOff = true;
      const fin = ejecutar(c, row).finally(liberar);
      // Avoid unhandled rejection while the HTTP handler sends 202.
      fin.catch(e => console.error('No se pudo finalizar la sincronizacion:', safeError(e)));
      return { aceptada: true, sincronizacion: row, fin };
    } finally {
      if (!handedOff) await liberar();
    }
  }

  return { iniciarSincronizacion };
}

module.exports = {
  ...crearSincronizador(),
  crearSincronizador,
  SOURCES,
  ACTIVE_SOURCES,
  VERSION,
  guardar,
  preparar,
  dedupe,
  specs
};