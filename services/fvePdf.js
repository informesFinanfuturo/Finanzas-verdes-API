'use strict';
// PDF comercial FVE, conforme a la maqueta HTML institucional aprobada.
// Preview y emision usan el mismo generador, nunca un HTML simulado en Flutter.
const { createHash } = require('node:crypto');
const { cssAprobado, logoDataUri } = require('./fvePropuestaPlantilla');

const VERDE = '#256446';
let browserPromise = null;
let renderizacionesActivas = 0;

function texto(valor) {
  return valor == null ? '' : String(valor);
}
function html(valor) {
  return texto(valor).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function nSeguro(valor) {
  if (valor == null || (typeof valor === 'string' && !valor.trim())) return null;
  const n = Number(valor);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function formatoPesos(valor) {
  const n = nSeguro(valor);
  return n === null ? 'Por confirmar' : '$ ' + n.toLocaleString('es-CO', { maximumFractionDigits: 0 });
}
function fechaDocumento(valor) {
  if (!valor) return 'No registrada';
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return 'No registrada';
  return new Intl.DateTimeFormat('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric',
    timeZone: 'America/Bogota' }).format(d);
}
function construirHtmlPropuesta(propuesta) {
  if (!propuesta || typeof propuesta !== 'object') throw new Error('Propuesta no v\u00e1lida');
  const d = propuesta.detalle || propuesta;
  const lineas = Array.isArray(d.lineas) ? d.lineas : [];
  if (!lineas.length || lineas.length > 100) throw new Error('Propuesta sin reemplazos v\u00e1lidos');
  const proceso = nSeguro(propuesta.id_proceso || d.id_proceso);
  const version = nSeguro(propuesta.numero_version || d.numero_version);
  const diagnostico = nSeguro(d.id_diagnostico);
  const empresa = texto(d.nombre_mipyme).trim() || 'Empresa no identificada';
  const fecha = fechaDocumento(d.fecha_corte || propuesta.created_at);
  const unidades = lineas.reduce((acc, l) => acc + (nSeguro(l.cantidad) || 0), 0);
  const numero = lineas.length;
  const clas=d.clasificacion_inversion;
  const clasificada=clas?.version==='FVE-INVERSION-SV3-1.0.0';
  const nombreTipo=l=>({reemplazo:'Reemplazo',expansion:'Expansión',complementario:'Costo complementario',no_verde:'Producto no verde'})[l.tipo_linea]??'Equipo';
  const resumen = clasificada
    ? 'La propuesta detalla los productos y costos seleccionados para el establecimiento, diferenciando los equipos verdes, los complementos necesarios y los productos no verdes.'
    : numero === 1
    ? `Como parte del proceso de Finanzas Verdes se propone reemplazar el equipo registrado como <strong>${html(lineas[0].activo_nombre || 'activo del diagn\u00f3stico')}</strong>. Se presenta el producto seleccionado, su proveedor y la inversi\u00f3n.`
    : `Como parte del proceso de Finanzas Verdes se proponen intervenciones sobre <strong>${numero} equipos del diagn\u00f3stico</strong>. El documento resume los productos elegidos, sus proveedores y el valor de la inversi\u00f3n.`;

  const filas = lineas.map(l => {
    const cant = nSeguro(l.cantidad);
    const unitario = nSeguro(l.precio_unitario);
    const sub = nSeguro(l.subtotal);
    const proveedor = texto(l.proveedor_nombre).trim();
    return `<tr><td><strong>${html(clasificada?nombreTipo(l):l.activo_nombre || 'Equipo sin nombre')}</strong>
      ${clasificada&&l.tipo_linea==='reemplazo'?`<div class="small">${html(l.activo_nombre)}</div>`:''}
      ${clasificada&&l.espacio_instalacion?`<div class="small">Espacio: ${html(l.espacio_instalacion)}</div>`:''}
      ${clasificada&&l.tipo_linea==='complementario'?`<div class="small">Asociado a: ${html(lineas.find(x=>x.clave_linea===l.vinculo_verde)?.producto_nombre??'')}</div>`:''}</td>
      <td><strong>${html(l.producto_nombre || 'Producto sin nombre')}</strong>
        ${proveedor ? `<div class="small">Proveedor: ${html(proveedor)}</div>` : ''}</td>
      <td>${cant === null ? 'Por confirmar' : cant}</td>
      <td class="money"><strong>${html(formatoPesos(sub))}</strong>
        <div class="small">Unitario: ${html(formatoPesos(unitario))}</div></td></tr>`;
  }).join('\n');

  const clasificacionHtml=clasificada?`<section class="section"><h2>Clasificación de la inversión</h2>
    <table aria-label="Clasificación proyectada"><tbody>
      <tr><td>Activos verdes elegibles</td><td class="money">${html(formatoPesos(clas.activos_verdes))}</td></tr>
      <tr><td>Costos complementarios</td><td class="money">${html(formatoPesos(clas.costos_complementarios))}</td></tr>
      <tr><td>Productos no verdes</td><td class="money">${html(formatoPesos(clas.activos_no_verdes))}</td></tr>
      </tbody></table><div class="total"><span>Componente verde potencial</span><strong>${html(formatoPesos(clas.componente_verde_potencial))}</strong></div>
      <p>Clasificación proyectada de la propuesta, no cartera verde verificada. La compra se verificará con la factura del proveedor.</p></section>`:'';
  const ahorroTotal=d.resumen?.ahorro_economico_mensual;
  const hayReemplazos=clasificada&&lineas.some(l=>l.tipo_linea==='reemplazo');
  const totalDisponible=typeof ahorroTotal==='number'&&Number.isFinite(ahorroTotal);
  // FVE: una sola referencia por recurso, sin repetir la evaluación por activo.
  const referenciasAhorro=totalDisponible&&hayReemplazos?[
    ['energia','Energía','kWh'],['agua','Agua','m³']
  ].flatMap(([recurso,etiqueta,unidad])=>{
    if(!lineas.some(l=>l.tipo_linea==='reemplazo'&&l.ra07?.[recurso]))return [];
    const t=d.referencias_facturas_v3?.tarifas?.[recurso];
    if(typeof t?.valor!=='number'||!Number.isFinite(t.valor)||t.valor<=0||!/^\d{4}-(0[1-9]|1[0-2])$/.test(t.mes_referencia??''))return [];
    return [`${etiqueta}: $ ${t.valor.toLocaleString('es-CO',{maximumFractionDigits:6})}/${unidad} (${t.mes_referencia})`];
  }):[];
  const publicacionRA05=require('./fvePublicacionRA05');
  const pendientesRA05=publicacionRA05.pendientes(d.control_ra05??d.validacion_emision?.ra05);
  const ahorroHtmlNormal=hayReemplazos?`<section class="section"><h2>Ahorro económico mensual estimado</h2>
    <div class="total"><span>Reemplazos seleccionados</span><strong>${html(totalDisponible?'$ '+ahorroTotal.toLocaleString('es-CO',{maximumFractionDigits:2}):'No disponible')}</strong></div>
    <p>${totalDisponible?'Estimación, no ahorro verificado.':'No se presenta un total cuando faltan consumos o tarifas necesarios.'}${referenciasAhorro.length?` ${html(referenciasAhorro.join(' · '))}.`:''}</p></section>`:'';
  const ahorroHtml=hayReemplazos&&pendientesRA05.length?`<section class="section"><h2>Ahorro económico mensual estimado</h2>
    ${[['energia','Energía'],['agua','Agua']].map(([r,label])=>{
      const a=d.validacion_emision?.ra07?.[r];
      if(pendientesRA05.includes(r))return `<p><strong>${label}:</strong> ${html(publicacionRA05.MENSAJE)}.</p>`;
      if(a?.estado==='no_aplica')return '';
      const monto=a?.estado==='calculado'&&typeof a.ahorro_cop_mes==='number'&&Number.isFinite(a.ahorro_cop_mes)?'$ '+a.ahorro_cop_mes.toLocaleString('es-CO',{maximumFractionDigits:2}):'No disponible';
      const tecnico=publicacionRA05.metricasPublicables(d.resumen,d.control_ra05??d.validacion_emision?.ra05)[r==='energia'?'reduccion_energia':'reduccion_agua'];
      return `<p><strong>${label}:</strong> ${html(monto)} / mes${typeof tecnico==='number'?` · ${html(tecnico.toLocaleString('es-CO',{maximumFractionDigits:6}))} ${r==='energia'?'kWh':'m³'}/mes`:''}.</p>`;
    }).join('')}<p>Estimación, no ahorro verificado. No se presenta el ahorro total combinado mientras exista un recurso pendiente de validación técnica.</p></section>`:ahorroHtmlNormal;
  const observacion = texto(d.observacion).trim();
  const observacionesHtml = observacion
    ? `<section class="section observaciones"><h2>Observaciones registradas</h2><p>${html(observacion)}</p></section>` : '';

  const footerId = `Proceso N.&ordm; ${html(proceso ?? '-')}`;
  const versionTxt = `V${html(version ?? '-')}`;
  const tituloDiagnostico = texto(propuesta.diagnostico_titulo || '').trim();
  const datoDiagnostico = diagnostico === null ? 'No registrado' :
    `N.&ordm; ${diagnostico}${tituloDiagnostico ? `<div class="small">${html(tituloDiagnostico)}</div>` : ''}`;

  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light"><title>Propuesta de inversi\u00f3n - ${html(empresa)}</title>
    <style>${cssAprobado}
    @media print {
      .sheet.ra05-compacta .head { min-height: 0; }
      .sheet.ra05-compacta .accent { margin: 7px 0 12px; }
      .sheet.ra05-compacta .subtitle { margin-bottom: 12px; }
      .sheet.ra05-compacta .metadata { padding: 8px 0; margin-bottom: 13px; }
      .sheet.ra05-compacta .overview { margin-bottom: 14px; }
      .sheet.ra05-compacta .section { margin-bottom: 11px; }
      .sheet.ra05-compacta h2 { margin-bottom: 6px; }
      .sheet.ra05-compacta table { margin-top: 6px; }
      .sheet.ra05-compacta th { padding-top: 6px; padding-bottom: 6px; }
      .sheet.ra05-compacta td { padding-top: 7px; padding-bottom: 7px; }
      .sheet.ra05-compacta .small { margin-top: 3px; }
      .sheet.ra05-compacta .total { padding-top: 7px; }
    }</style></head>
    <body><main class="sheet${clasificada&&pendientesRA05.length&&numero<=2&&!observacion?' ra05-compacta':''}">
      <header class="head"><img class="logo" alt="Finanfuturo" src="${logoDataUri}">
        <div class="head-right"><strong>FINANZAS VERDES</strong>
          Propuesta comercial<br>Documento para revisi\u00f3n</div></header>
      <hr class="accent">
      <div class="eyebrow">Propuesta comercial ambiental</div>
      <h1>Propuesta de inversi\u00f3n</h1>
      <p class="subtitle">${clasificada?'Una alternativa de inversión para la renovación y crecimiento del establecimiento.':'Una alternativa concreta para la renovaci\u00f3n de equipos de la empresa.'}</p>
      <div class="metadata">
        <div><span class="meta-label">Empresa</span><div class="meta-value">${html(empresa)}</div></div>
        <div><span class="meta-label">Proceso</span><div class="meta-value">${footerId}</div></div>
        <div><span class="meta-label">Diagn\u00f3stico</span><div class="meta-value">${datoDiagnostico}</div></div>
        <div><span class="meta-label">Fecha &middot; Versi\u00f3n</span><div class="meta-value">${html(fecha)} &middot; ${versionTxt}</div></div>
      </div>
      <section class="overview"><div class="copy"><h2>Resumen</h2><p>${resumen}</p></div>
        <div class="amount"><div class="title">Inversi\u00f3n total estimada</div>
          <div class="value">${html(formatoPesos(d.total_inversion))}</div>
          <div class="desc">${numero} ${clasificada?(numero===1?'línea de inversión':'líneas de inversión'):`reemplazo${numero === 1 ? '' : 's'} propuesto${numero === 1 ? '' : 's'}`} &middot; ${unidades} unidad${unidades === 1 ? '' : 'es'}</div></div>
      </section>
      <section class="section"><h2>${clasificada?'Productos y costos propuestos':'Reemplazos propuestos'}</h2>
        <table aria-label="Detalle de la inversi\u00f3n"><thead><tr>
          <th style="width:26%">${clasificada?'Intervención':'Equipo actual'}</th><th style="width:41%">Producto seleccionado</th>
          <th style="width:10%">Cant.</th><th style="width:23%">Valor (COP)</th>
        </tr></thead><tbody>${filas}</tbody></table>
        <div class="total"><span>Total estimado de la propuesta</span>
          <strong>${html(formatoPesos(d.total_inversion))}</strong></div></section>
      ${clasificacionHtml}
      ${ahorroHtml}
      ${observacionesHtml}
      </main></body></html>`;
}

async function obtenerNavegador() {
  if (!browserPromise) {
    browserPromise = (async () => {
      // Playwright es dependencia existente del backend. No se agregan servicios externos.
      const { chromium } = require('playwright');
      const launch = { headless: true,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'] };
      if (process.env.FVE_PDF_CHROMIUM_PATH) launch.executablePath = process.env.FVE_PDF_CHROMIUM_PATH;
      const browser = await chromium.launch(launch);
      browser.on('disconnected', () => { browserPromise = null; });
      return browser;
    })().catch(e => { browserPromise = null; throw e; });
  }
  return browserPromise;
}
async function generarPdfPropuesta(propuesta) {
  if (renderizacionesActivas >= 2) {
    const err = new Error('Generador ocupado, intenta de nuevo'); err.status = 503; throw err;
  }
  renderizacionesActivas++;
  let pagina;
  try {
    const contenido = construirHtmlPropuesta(propuesta);
    const browser = await obtenerNavegador();
    pagina = await browser.newPage({ viewport: {width: 1100, height: 1500}, deviceScaleFactor: 1 });
    // Impide peticiones HTTP/HTTPS desde contenido de la empresa (SSRF, tracking).
    await pagina.route(/^https?:\/\//, route => route.abort());
    await pagina.setContent(contenido, {waitUntil: 'load', timeout: 20000});
    await pagina.evaluate(() => document.fonts.ready);
    const d = propuesta.detalle || propuesta;
    const pId = nSeguro(propuesta.id_proceso || d.id_proceso) || '-';
    const ver = nSeguro(propuesta.numero_version || d.numero_version) || '-';
    const pie = `<div style="width:100%;display:flex;justify-content:space-between;align-items:flex-end;
      padding:0 19mm;color:#7d8580;font:9px Arial,Helvetica,sans-serif;border-top:1px solid #d9deda;">
      <span><strong style="color:#4d5951">Finanfuturo &middot; Finanzas Verdes</strong><br>Propuesta comercial</span>
      <span>Proceso N.&ordm; ${pId} &middot; Versi\u00f3n ${ver}<br>
        P\u00e1gina <span class="pageNumber"></span> de <span class="totalPages"></span></span>
      </div>`;
    const buffer = await pagina.pdf({ format: 'A4', printBackground: true,
      preferCSSPageSize: true, displayHeaderFooter: true,
      headerTemplate: '<span></span>', footerTemplate: pie, timeout: 45000 });
    if (buffer.length < 100 || buffer.length > 8 * 1024 * 1024 ||
        buffer.subarray(0, 4).toString() !== '%PDF') {
      throw new Error('PDF resultante no v\u00e1lido');
    }
    // Numero de paginas via marcadores de la estructura PDF generada por Chromium.
    const pdfTxt = buffer.toString('latin1');
    const paginas = (pdfTxt.match(/\/Type\s*\/Page\b/g) || []).length;
    return { buffer, sha256: createHash('sha256').update(buffer).digest('hex'), paginas };
  } catch (error) {
    if (!error.status) error.status = 503;
    throw error;
  } finally {
    if (pagina) await pagina.close().catch(() => {});
    renderizacionesActivas--;
  }
}
module.exports = { generarPdfPropuesta, construirHtmlPropuesta, formatoPesos };
