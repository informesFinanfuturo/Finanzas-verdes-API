const { chromium } = require('playwright');
const axios = require('axios');

const categorias = [
  {
    nombre: 'Grifos',
    url: 'https://comercialcaldas.com/categoria-producto/cocinas/griferia-lavaplatos/',
  },
  {
    nombre: 'Grifos',
    url: 'https://comercialcaldas.com/categoria-producto/banos/griferia-lavamanos/',
  },
  {
    nombre: 'Grifos',
    url: 'https://comercialcaldas.com/categoria-producto/banos/griferia-ducha/',
  },
  {
    nombre: 'Sanitarios',
    url: 'https://comercialcaldas.com/categoria-producto/banos/sanitarios/',
  },
];

function delay(milliseconds) {
  return new Promise(
    resolve =>
      setTimeout(
        resolve,
        milliseconds
      )
  );
}

const dominio = 'https://comercialcaldas.com';
const maxPaginas = 100;

function urlPublica(value, base = dominio) {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' ||
      !['comercialcaldas.com', 'www.comercialcaldas.com'].includes(url.hostname) ||
      url.username || url.password || url.port) {
    throw new Error('URL fuera del proveedor: ' + url.hostname);
  }
  return url;
}

function productoUrl(value, base = dominio) {
  try {
    const url = urlPublica(value, base);
    if (!/^\/producto\/[^/]+\/?$/.test(url.pathname)) return null;
    url.search = '';
    url.hash = '';
    return url.href;
  } catch (_) { return null; }
}

function errorHttp(status, url) {
  const error = new Error(`HTTP ${status} en ${url}`);
  error.status = status;
  return error;
}

async function gotoWithRetry(page, url, { retries = 3, timeout = 60000 } = {}) {
  urlPublica(url);
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      console.log(`Navegando (${attempt}/${retries}): ${url}`);
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
      if (!response) throw new Error(`Sin respuesta HTTP: ${url}`);
      if (response.status() >= 400) throw errorHttp(response.status(), url);
      urlPublica(page.url());
      await page.waitForTimeout(1000);
      return response;
    } catch (error) {
      lastError = error;
      console.warn(`Intento ${attempt} fallido: ${url}: ${error.message}`);
      if (error.status && error.status < 500 && error.status !== 408) break;
      if (attempt < retries) await delay(attempt * 5000);
    }
  }
  throw lastError;
}

function totalWoo(text) {
  const match = String(text || '').match(/(?:de|of)\s+([\d.,]+)\s+(?:resultados?|results?)/i) ||
    String(text || '').match(/(?:los|all)\s+([\d.,]+)\s+(?:resultados?|results?)/i);
  if (match) return Number(match[1].replace(/[.,]/g, ''));
  if (/un [úu]nico resultado|1 resultado|single result/i.test(text || '')) return 1;
  return null;
}

async function linksHtml(context, categoryUrl) {
  const page = await context.newPage();
  const visited = new Set();
  const links = new Set();
  let current = categoryUrl;
  let total = null;
  const basePath = urlPublica(categoryUrl).pathname.replace(/\/$/, '');
  try {
    while (current) {
      const parsed = urlPublica(current);
      const pathname = parsed.pathname.replace(/\/$/, '');
      if (pathname !== basePath && !new RegExp('^' + basePath + '/page/[0-9]+$').test(pathname)) {
        throw new Error(`Paginación fuera de la categoría: ${current}`);
      }
      if (visited.has(parsed.href) || visited.size >= maxPaginas) throw new Error(`Paginación repetida o excesiva: ${current}`);
      visited.add(parsed.href);
      await gotoWithRetry(page, current);
      const finalPath = urlPublica(page.url()).pathname.replace(/\/$/, '');
      if (finalPath !== pathname) throw new Error(`Redirección inesperada de categoría: ${page.url()}`);
      const data = await page.evaluate(() => ({
        count: document.querySelector('.woocommerce-result-count')?.textContent?.trim() || '',
        links: Array.from(document.querySelectorAll('ul.products li.product a[href], a.ast-loop-product__link[href]'), el => el.href),
        next: document.querySelector('.woocommerce-pagination a.next, a.next.page-numbers, link[rel="next"]')?.href || null,
      }));
      const pageTotal = totalWoo(data.count);
      if (!Number.isSafeInteger(pageTotal) || pageTotal < 1) throw new Error(`Sin total de productos comprobable: ${current}`);
      if (total !== null && total !== pageTotal) throw new Error(`Total de productos cambió durante la extracción: ${current}`);
      total = pageTotal;
      const before = links.size;
      for (const href of data.links) {
        const product = productoUrl(href, current);
        if (product) links.add(product);
      }
      if (links.size === before) throw new Error(`Página sin enlaces nuevos de productos: ${current}`);
      if (links.size > total) throw new Error(`Cantidad extraída supera el total publicado: ${current}`);
      current = data.next ? urlPublica(data.next, current).href : null;
      if (current) await delay(1500);
    }
    if (links.size !== total) throw new Error(`Paginación incompleta: ${links.size}/${total} en ${categoryUrl}`);
    console.log(`HTML completo: ${links.size} productos en ${categoryUrl}`);
    return [...links];
  } finally { await page.close(); }
}

async function linksStoreApi(context, categoryUrl) {
  const slug = urlPublica(categoryUrl).pathname.split('/').filter(Boolean).pop();
  const links = new Set();
  let total = null;
  let pages = null;
  for (let page = 1; page <= (pages || 1); page++) {
    const url = new URL('/wp-json/wc/store/v1/products', dominio);
    url.searchParams.set('category', slug);
    url.searchParams.set('per_page', '50');
    url.searchParams.set('page', String(page));
    const response = await context.request.get(url.href, { timeout: 30000, maxRedirects: 0, headers: { Accept: 'application/json' } });
    try {
      if (!response.ok()) throw errorHttp(response.status(), url.href);
      const headers = response.headers();
      if (!String(headers['content-type']).includes('application/json')) throw new Error('Store API no devolvió JSON');
      const data = await response.json();
      const count = Number(headers['x-wp-total']);
      const pageCount = Number(headers['x-wp-totalpages']);
      if (!Array.isArray(data) || !data.length || !Number.isSafeInteger(count) || count < 1 ||
          !Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > maxPaginas) {
        throw new Error(`Store API sin catálogo comprobable para ${slug}`);
      }
      if (total !== null && (total !== count || pages !== pageCount)) throw new Error('Store API cambió su paginación');
      total = count;
      pages = pageCount;
      for (const item of data) {
        if (!Array.isArray(item.categories) || !item.categories.some(c => c.slug === slug)) throw new Error(`Producto fuera de la categoría ${slug}`);
        const product = productoUrl(item.permalink);
        if (!product || links.has(product)) throw new Error(`Producto inválido o repetido en Store API: ${slug}`);
        links.add(product);
      }
    } finally { await response.dispose(); }
    if (page < pages) await delay(1500);
  }
  if (links.size !== total) throw new Error(`Store API incompleta: ${links.size}/${total} en ${slug}`);
  console.log(`Store API completa: ${links.size} productos en ${categoryUrl}`);
  return [...links];
}

async function getProductLinksComercialCaldas(context, categoryUrl) {
  try {
    return await linksHtml(context, categoryUrl);
  } catch (error) {
    if ([401, 403, 429].includes(error.status)) throw error;
    console.warn(`HTML no disponible (${error.message}); comprobando Store API pública.`);
    try {
      return await linksStoreApi(context, categoryUrl);
    } catch (fallback) {
      throw new Error(`Categoría ${categoryUrl}: HTML: ${error.message}; Store API: ${fallback.message}`);
    }
  }
}

async function findProductPdfUrl(
  page
) {
  return page.evaluate(() => {
    const candidates = [];

    document
      .querySelectorAll(
        'a[href*=".pdf" i], iframe[src*=".pdf" i], embed[src*=".pdf" i], object[data*=".pdf" i]'
      )
      .forEach(element => {
        const value =
          element.href ||
          element.src || element.data;

        if (value) {
          candidates.push(value);
        }
      });

    if (candidates.length === 0) {
      return null;
    }

    /*
     * Damos prioridad a enlaces que
     * parezcan fichas técnicas.
     */
    const technicalSheet =
      candidates.find(url => {
        const normalized =
          url.toLowerCase();

        return (
          normalized.includes('ficha') ||
          normalized.includes('tecnica') ||
          normalized.includes('technical')
        );
      });

    return (
      technicalSheet ||
      candidates[0]
    );
  });
}

function buildPossiblePdfUrl(
  nombre
) {
  if (!nombre) {
    return null;
  }

  let nombrePdf = nombre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/#/g, '-')
    .replace(/\//g, '.')
    .replace(/′/g, '_')
    .replace(/\*/g, 'X')
    .replace(/\((.*?)\)/g, '$1')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-');

  nombrePdf =
    encodeURIComponent(nombrePdf)
      .replace(/%20/g, '-')
      .replace(/%C3%97/g, 'x');

  return (
    'https://comercialcaldas.com/' +
    'wp-content/uploads/2024/02/' +
    `${nombrePdf}_fichatecnica.pdf`
  );
}

async function extractWebsiteContentComercialCaldas(
  context,
  url,
  categoria, includeImages = false
) {
  const page =
    await context.newPage();

  try {
    await gotoWithRetry(
      page,
      url
    );

    if (productoUrl(page.url()) !== productoUrl(url)) {
      throw new Error(`Redirección inesperada de producto: ${url}`);
    }

    const nombre =
      await page
        .$eval(
          '.product_title',
          element =>
            element.textContent.trim()
        )
        .catch(() => null);

    const precioTexto =
      await page
        .$eval(
          '.price',
          element =>
            element.textContent.trim()
        )
        .catch(() => null);

    if (!nombre || parsePrice(precioTexto) === null) {
      throw new Error(`Ficha de producto sin nombre o precio comprobable: ${url}`);
    }

    const disponible =
      await page.evaluate(() => {
        if (
          document.querySelector(
            '.stock.out-of-stock'
          )
        ) {
          return false;
        }

        if (
          document.querySelector(
            '.single_add_to_cart_button'
          )
        ) {
          return true;
        }

        if (
          document.querySelector(
            'form.cart'
          )
        ) {
          return true;
        }

        return false;
      });

    const enlace = await findProductPdfUrl(page);
    const candidatos = [...new Set([enlace, buildPossiblePdfUrl(nombre)].filter(Boolean))];
    let pdf = { estado: 'sin_url', contenido: null, url: null };
    for (const candidato of candidatos) {
      const resultado = await downloadPdfAsBase64(candidato);
      if (resultado.estado === 'descargado') { pdf = resultado; break; }
      // Do not mask a transient error with a guessed URL or bypass access restrictions.
      pdf = resultado;
      if (resultado.estado !== 'no_encontrado') break;
    }
    return {
      nombre, categoria, url, disponible, precio: parsePrice(precioTexto),
      pdfUrl: pdf.contenido ? pdf.url : null,
      pdfContenido: pdf.contenido,
      pdfEstado: pdf.estado,
      ...(includeImages ? {imagenes_origen: await require('./catalogImages').discover(page,6,url,nombre)} : {}),
    };
  } finally {
    await page.close();
  }
}

async function extractCategoryComercialCaldas(context, categoryUrl, categoryName, includeImages = false) {
  const productLinks = await getProductLinksComercialCaldas(context, categoryUrl);
  const results = [];
  for (const [index, productUrl] of productLinks.entries()) {
    console.log(`Procesando ${index + 1}/${productLinks.length}: ${productUrl}`);
    try {
      const product = await extractWebsiteContentComercialCaldas(context, productUrl, categoryName, includeImages);
      if (!product?.nombre) throw new Error('Producto sin nombre');
      results.push(product);
    } catch (error) {
      throw new Error(`Producto ${productUrl}: ${error.message}`);
    }
    await delay(1500);
  }
  return results;
}

async function extractCatalogComercialCaldas({onEvent = async () => {}, includeImages = false} = {}) {
  const browser = await chromium.launch({ headless: true });
  let context;
  const allProducts = [];
  try {
    context = await browser.newContext({ viewport: { width: 1366, height: 768 }, locale: 'es-CO' });
    for (const categoria of categorias) {
      console.log(`\n===== ${categoria.nombre}: ${categoria.url} =====`);
      const products = await extractCategoryComercialCaldas(context, categoria.url, categoria.nombre, includeImages);
      allProducts.push(...products);
      await onEvent('INFO','EXTRACCION',`Categoria ${categoria.nombre}: ${products.length} productos`,{url:categoria.url,encontrados:products.length});
      for (const p of products) if (!p.pdfContenido) await onEvent('WARN','PDF',`Ficha no recuperada: ${p.nombre}`,{url:p.url,estado:p.pdfEstado});
      await delay(3000);
    }
    const products = removeDuplicates(allProducts);
    if (!products.length) throw new Error('La fuente no devolvió productos');
    console.log(`Extracción completa Comercial Caldas: ${products.length} productos`);
    return products;
  } catch (error) {
    throw new Error(`Extracción Comercial Caldas cancelada para proteger el catálogo: ${error.message}`);
  } finally {
    try { if (context) await context.close(); } finally { await browser.close(); }
  }
}

function removeDuplicates(products) {

  const map = new Map();

  products.forEach(
    product => {

      map.set(
        product.url,
        product
      );

    }
  );

  return [
    ...map.values()
  ];

}

function parsePrice(text) {

  if (!text) {
    return null;
  }

  const match =
    text.match(
      /\d[\d.]*/
    );

  if (!match) {
    return null;
  }

  return Number(
    match[0]
      .replace(/\./g, '')
  );

}

async function downloadPdfAsBase64(pdfUrl, {esperar = delay} = {}) {
  let url;
  try { url = urlPublica(pdfUrl).href; }
  catch (_) { return {estado:'error_descarga', contenido:null, url:null}; }
  for (let intento = 1; intento <= 3; intento++) {
    try {
      const response = await axios.get(url, {
        responseType: 'arraybuffer', timeout: 30000, maxRedirects: 0,
        maxContentLength: 20 * 1024 * 1024,
        validateStatus: status => status >= 200 && status < 300,
        headers: {'User-Agent':'Mozilla/5.0', Accept:'application/pdf'},
      });
      const bytes = Buffer.from(response.data);
      if (bytes.subarray(0,5).toString('ascii') !== '%PDF-') {
        console.warn('La URL no devolvio un PDF valido:', url);
        return {estado:'error_descarga', contenido:null, url};
      }
      return {estado:'descargado', contenido:bytes.toString('base64'), url};
    } catch (error) {
      const status = error.response?.status;
      if (status === 404 || status === 410) {
        console.log('PDF no encontrado en la URL consultada:', url);
        return {estado:'no_encontrado', contenido:null, url};
      }
      const temporal = [408,500,502,503,504].includes(status) ||
        ['ETIMEDOUT','ECONNABORTED','ECONNRESET','EAI_AGAIN','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH'].includes(error.code);
      console.warn(`Descarga PDF intento ${intento}/3: ${url}; ${status || error.code || 'ERROR'}`);
      if (!temporal || intento === 3) return {estado:temporal?'error_temporal':'error_descarga', contenido:null, url};
      await esperar(intento * 3000);
    }
  }
}

function normalizarResultadosPowerAutomate(
  responseData
) {
  console.log(
    'Respuesta completa de Power Automate:',
    JSON.stringify(
      responseData,
      null,
      2
    )
  );

  let resultados =
    responseData?.Resultados ??
    responseData?.resultados ??
    responseData?.body?.Resultados ??
    responseData?.body?.resultados ??
    responseData;

  if (typeof resultados === 'string') {
    try {
      resultados =
        JSON.parse(resultados);
    } catch (error) {
      throw new Error(
        `Power Automate devolvió Resultados como texto inválido: ${error.message}`
      );
    }
  }

  if (!Array.isArray(resultados)) {
    throw new Error(
      'Power Automate no devolvió un arreglo de resultados'
    );
  }

  return resultados;
}

function normalizarResultadosPowerAutomate(
  responseData
) {
  console.log(
    'Respuesta completa de Power Automate:',
    JSON.stringify(
      responseData,
      null,
      2
    )
  );

  let resultados =
    responseData?.Resultados ??
    responseData?.resultados ??
    responseData?.body?.Resultados ??
    responseData?.body?.resultados ??
    responseData;

  if (typeof resultados === 'string') {
    try {
      resultados =
        JSON.parse(resultados);
    } catch (error) {
      throw new Error(
        `Power Automate devolvió un JSON inválido: ${error.message}`
      );
    }
  }

  if (!Array.isArray(resultados)) {
    throw new Error(
      `La respuesta de Power Automate no contiene un arreglo de resultados. Claves recibidas: ${
        responseData &&
        typeof responseData === 'object'
          ? Object.keys(responseData).join(', ')
          : 'ninguna'
      }`
    );
  }

  return resultados;
}

async function enviarFichasAPowerAutomate(
  productos
) {
  const powerAutomateUrl =
    process.env.POWER_AUTOMATE_FICHAS_URL;

  if (!powerAutomateUrl) {
    throw new Error(
      'POWER_AUTOMATE_FICHAS_URL no está configurada'
    );
  }

  const fichas = productos
    .filter(
      producto =>
        producto.pdfContenido
    )
    .map(
      producto => ({
        NombreArchivo:
          `${producto.nombre}.pdf`,

        Contenido:
          producto.pdfContenido,
      })
    );

  if (fichas.length === 0) {
    return [];
  }

  const payload = {
    Fichas: fichas,
  };

  const payloadBytes =
    Buffer.byteLength(
      JSON.stringify(payload),
      'utf8'
    );

  console.log(
    `Enviando lote con ${fichas.length} fichas`
  );

  console.log(
    'Peso del lote:',
    `${(
      payloadBytes /
      1024 /
      1024
    ).toFixed(2)} MB`
  );

  try {
    const response =
      await axios.post(
        powerAutomateUrl,
        payload,
        {
          headers: {
            'Content-Type':
              'application/json',
          },

          timeout: 120000,

          maxBodyLength: Infinity,
          maxContentLength: Infinity,
        }
      );

    console.log(
      'Estado Power Automate:',
      response.status
    );

    return normalizarResultadosPowerAutomate(
      response.data
    );
  } catch (error) {
    if (
      error.code === 'ECONNABORTED'
    ) {
      throw new Error(
        'Power Automate superó los 120 segundos procesando el lote'
      );
    }

    if (error.response) {
      throw new Error(
        `Power Automate respondió ${error.response.status}: ${
          typeof error.response.data === 'string'
            ? error.response.data
            : JSON.stringify(
                error.response.data
              )
        }`
      );
    }

    throw error;
  }
}

async function procesarFichasPorLotesAPowerAutomate(
  productos,
  batchSize = 2
) {
  if (!Array.isArray(productos)) {
    throw new TypeError(
      'productos debe ser un arreglo'
    );
  }

  if (
    !Number.isInteger(batchSize) ||
    batchSize <= 0
  ) {
    throw new TypeError(
      'batchSize debe ser un entero mayor que cero'
    );
  }

  const resultadosPorUrl =
    new Map();

  const totalLotes =
    Math.ceil(
      productos.length /
      batchSize
    );

  console.log(
    `Power Automate procesará ${productos.length} productos en ${totalLotes} lotes`
  );

  for (
    let start = 0;
    start < productos.length;
    start += batchSize
  ) {
    const lote =
      productos.slice(
        start,
        start + batchSize
      );

    const numeroLote =
      Math.floor(
        start / batchSize
      ) + 1;

    console.log(
      `\n===== Lote ${numeroLote}/${totalLotes} =====`
    );

    console.log(
      'Productos del lote:',
      lote.map(
        producto =>
          producto.nombre
      )
    );

    const resultadosLote =
      await enviarFichasAPowerAutomate(
        lote
      );

    console.log(
      `Resultados del lote ${numeroLote}:`,
      resultadosLote.length
    );

    /*
     * Sin una referencia devuelta por
     * Power Automate, la única forma segura
     * de relacionar los datos es que cada lote
     * devuelva exactamente la misma cantidad.
     */
    if (
      resultadosLote.length !==
      lote.length
    ) {
      throw new Error(
        `El lote ${numeroLote} envió ${lote.length} fichas, ` +
        `pero Power Automate devolvió ${resultadosLote.length} resultados`
      );
    }

    lote.forEach(
      (producto, index) => {
        resultadosPorUrl.set(
          producto.url,
          resultadosLote[index]
        );
      }
    );

    /*
     * Pausa corta para no iniciar inmediatamente
     * otra ejecución pesada del flujo.
     */
    if (
      numeroLote < totalLotes
    ) {
      await delay(2000);
    }
  }

  console.log(
    'Total de productos relacionados con IA:',
    resultadosPorUrl.size
  );

  return resultadosPorUrl;
}

module.exports = {
  extractCatalogComercialCaldas,
  removeDuplicates,
  procesarFichasPorLotesAPowerAutomate,
};
