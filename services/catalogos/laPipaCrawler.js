const { chromium } = require('playwright');

const PRODUCT_ATTEMPTS = 3;
const PRODUCT_DATA_TIMEOUT = 15000;
const allowedHosts = new Set(['lapipa.com', 'www.lapipa.com']);
const publicSlug = /^[a-z0-9][a-z0-9._-]{0,250}$/i;

function productId(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'https:' || !allowedHosts.has(u.hostname) || u.username || u.password || u.port) {
    throw new Error('Enlace de producto fuera de La Pipa');
  }
  const id = u.searchParams.get('id');
  if (u.pathname.replace(/\/$/, '') === '/single-product/product') {
    if (!id || !publicSlug.test(id) || u.searchParams.getAll('id').length !== 1) {
      throw new Error('Enlace de producto sin identificador publico comprobable');
    }
    return id;
  }
  // Preserve compatibility with other links returned by the existing product-card selector.
  const last = u.pathname.split('/').filter(Boolean).pop();
  return last && publicSlug.test(last) ? last : 'identificador-no-disponible';
}

// Exclude only the explicitly identified non-TV product families in this category.
// A television mentioning a stand or projector in its slug is not excluded.
function exclusionTelevisores(categoria, id) {
  if (categoria !== 'Televisores') return null;
  if (/^soportes?(?:-|$)/i.test(id)) return 'soporte_tv';
  if (/^proyector(?:es)?(?:-|$)/i.test(id)) return 'proyector';
  return null;
}

function missingCommercialData(nombre, precioTexto) {
  const missing = [];
  if (typeof nombre !== 'string' || !nombre.trim()) missing.push('nombre');
  const price = parsePrice(precioTexto);
  if (!Number.isFinite(price) || price < 0) missing.push('precio');
  return missing;
}

async function readCommercialData(page) {
  const read = async () => ({
    nombre: await page.$eval('.product-details-area h2', el => el.innerText.trim()).catch(() => null),
    precioTexto: await page.$eval('.current-price', el => el.innerText.trim()).catch(() => null),
  });
  let data = await read();
  if (missingCommercialData(data.nombre, data.precioTexto).length) {
    // The details container alone does not guarantee that the SPA has populated the price/name.
    let waitError;
    try {
      const handle = await page.waitForFunction(() => {
        const name = document.querySelector('.product-details-area h2')?.innerText?.trim();
        const price = document.querySelector('.current-price')?.innerText?.trim();
        return !!name && !!price && /\d/.test(price);
      }, null, { timeout: PRODUCT_DATA_TIMEOUT });
      await handle.dispose();
    } catch (error) { waitError = error; }
    data = await read();
    const missing = missingCommercialData(data.nombre, data.precioTexto);
    if (missing.length) throw new Error('Datos comerciales no comprobables: ' + missing.join(' y '));
    if (waitError && waitError.name !== 'TimeoutError') throw waitError;
  }
  return data;
}

function failureReason(error) {
  const message = String(error?.message || '');
  const known = message.match(/^HTTP (\d{3}|sin respuesta) en (producto|categoria)$/);
  if (known) return message;
  if (/^Datos comerciales no comprobables: (nombre|precio|nombre y precio)$/.test(message)) return message;
  if (error?.name === 'TimeoutError') return 'Tiempo de espera agotado al cargar la ficha';
  return 'Error de navegacion o lectura de la ficha';
}

async function waitRetry(attempt) {
  await new Promise(resolve => setTimeout(resolve, attempt * 750));
}


const categorias = [
    {
    nombre: "Neveras",
    url: "https://lapipa.com/productos?categoria=ELECTRODOM%C3%89STICOS&subcategoria=TODO%20PARA%20REFRIGERAR%20Y%20CONGELAR&linea=NEVERAS"
    },
    {
    nombre: "Televisores",
    url: "https://lapipa.com/productos?categoria=TECNOLOGIA&subcategoria=TELEVISORES"
    },
    {
    nombre: "Ventiladores",
    url: "https://lapipa.com/productos?categoria=ELECTRODOM%C3%89STICOS&subcategoria=CLIMATIZACI%C3%93N&linea=VENTILADORES"
    },
];

async function extractWebsiteContent(
  url,
  categoria, includeImages = false
) {

  const browser = await chromium.launch({
    headless: true,
  });

  try {

    const page = await browser.newPage();

    const response = await page.goto(url, {
      waitUntil: "networkidle",
      timeout: 60000,
    });

    if (!response || !response.ok()) throw new Error(`HTTP ${response?.status() ?? "sin respuesta"} en producto`);
    await page.waitForSelector(
      ".product-details-area"
    );

    const { nombre, precioTexto } = await readCommercialData(page);

    // =========================
    // Agotado
    // =========================

    const agotado = await page
      .$eval(
        ".alert-warning",
        el =>
          el.innerText
            .toLowerCase()
            .includes("agotado")
      )
      .catch(() => false);

    // =========================
    // Precio anterior
    // =========================

    const precioAnteriorTexto =
      await page
        .$eval(
          ".old-price",
          el => el.innerText.trim()
        )
        .catch(() => null);

    // =========================
    // Descripción
    // =========================

    const descripcion = await page
      .$eval(
        ".product-description-wrapper",
        el => el.innerText.trim()
      )
      .catch(() => "");

    // =========================
    // Especificaciones
    // =========================

    const textosMso = await page
      .$$eval(
        ".product-description-wrapper .MsoNormal",
        elements =>
          elements.map(el =>
            el.innerText.trim()
          )
      )
      .catch(() => []);

    const especificaciones =
      buildSpecifications(
        textosMso
      );

    // =========================
    // Resultado
    // =========================

    return {

      nombre,

      categoria,

      url,

      disponible: !agotado,

      precio: parsePrice(
        precioTexto
      ),

      precio_anterior:
        parsePrice(
          precioAnteriorTexto
        ),

      descripcion,

      especificaciones,
      ...(includeImages ? {imagenes_origen: await require('./catalogImages').discover(page,5,url,nombre)} : {}),

    };

  } finally {

    await browser.close();

  }

}

async function getProductLinks(categoryUrl) {

  const browser = await chromium.launch({
    headless: true,
  });

  try {

    const page = await browser.newPage();

    const response = await page.goto(categoryUrl, {
      waitUntil: 'networkidle',
      timeout: 60000,
    });

    if (!response || !response.ok()) throw new Error(`HTTP ${response?.status() ?? "sin respuesta"} en categoria`);
    const productLinks = await page.$$eval(

      'article.list-product a.thumbnail',

      links =>
        links.map(link =>
          link.href.split('#')[0]
        )

    );

    return [...new Set(productLinks)];

  } finally {

    await browser.close();

  }

}

async function extractCategory(
  categoryUrl,
  categoria,
  onEvent, includeImages = false
) {
  const productLinks =
    await getProductLinks(categoryUrl);

  console.log(
    `Productos encontrados: ${productLinks.length}`
  );

  if (!productLinks.length) throw new Error(`Categoria ${categoria} sin productos comprobables`);
  const results = [];
  let omittedWithoutPrice = 0;
  let excludedByCategory = 0;

  // Do not silently skip malformed cards: coverage would be incomplete.
  const links = productLinks.map(url => ({ url, id: productId(url) }));
  for (const { url, id } of links) {
    const motivoExclusion = exclusionTelevisores(categoria, id);
    if (motivoExclusion) {
      excludedByCategory++;
      const message = `Producto ${id} (${categoria}): excluido del listado por tipo de producto (${motivoExclusion}).`;
      console.log(message);
      await onEvent('INFO', 'EXTRACCION', message, {
        producto_id: id, categoria, motivo: motivoExclusion, excluido: true,
      });
      continue;
    }
    let lastError, product, recoveredAt;
    for (let attempt = 1; attempt <= PRODUCT_ATTEMPTS; attempt++) {
      try {
        console.log(`Procesando (${attempt}/${PRODUCT_ATTEMPTS}): ${url}`);
        product = await extractWebsiteContent(url, categoria, includeImages);
        if (!product.nombre || !Number.isFinite(product.precio) || product.precio < 0) {
          const missing = [];
          if (!product.nombre) missing.push('nombre');
          if (!Number.isFinite(product.precio) || product.precio < 0) missing.push('precio');
          throw new Error('Datos comerciales no comprobables: ' + missing.join(' y '));
        }
        recoveredAt = attempt;
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        const reason = failureReason(error);
        // A definitive HTTP 404/410 is not a transient error.
        if (attempt === PRODUCT_ATTEMPTS || /^HTTP (404|410) en producto$/.test(reason)) break;
        console.log(`Reintento ${attempt + 1}/${PRODUCT_ATTEMPTS}, producto ${id}: ${reason}`);
        await onEvent('INFO', 'EXTRACCION', `Producto ${id}: ${reason}. Se reintentara`, { producto_id: id, intento: attempt });
        await waitRetry(attempt);
      }
    }
    if (lastError) {
      const reason = failureReason(lastError);
      // A named product without a verifiable price must never reach the catalog writer.
      // The existing sync engine marks WARN as partial and preserves all absent rows.
      if (reason === 'Datos comerciales no comprobables: precio') {
        omittedWithoutPrice++;
        const message = `Producto ${id} (${categoria}): precio no comprobable tras ${PRODUCT_ATTEMPTS} intentos. Se omite; datos previos conservados.`;
        console.warn(message);
        await onEvent('WARN', 'EXTRACCION', message, {producto_id: id, categoria, motivo: 'precio_no_comprobable', omitido: true, intentos: PRODUCT_ATTEMPTS});
        continue;
      }
      throw new Error(`Producto ${id} (${categoria}): ${reason}. Extraccion cancelada para proteger el catalogo.`);
    }
    if (recoveredAt > 1) {
      await onEvent('INFO', 'EXTRACCION', `Producto ${id}: datos recuperados en intento ${recoveredAt}`, { producto_id: id, intento: recoveredAt });
    }
    results.push(product);
  }

  if (!results.length) throw new Error(`Categoria ${categoria} sin productos comprobables (${omittedWithoutPrice} omitidos sin precio; ${excludedByCategory} excluidos por categoria). Extraccion cancelada para proteger el catalogo.`);
  if (omittedWithoutPrice || excludedByCategory) console.log(`Categoria ${categoria}: ${results.length} validos; ${omittedWithoutPrice} omitidos sin precio; ${excludedByCategory} excluidos por categoria`);
  return results;
}

async function extractCatalogLaPipa({onEvent = async () => {}, includeImages = false} = {}) {

  const allProducts = [];

  for (const categoria of categorias) {

    console.log(
      `\n===== ${categoria.nombre} =====`
    );

    const products =
      await extractCategory(
        categoria.url,
        categoria.nombre,
        onEvent, includeImages
      );

    console.log(
      `Encontrados: ${products.length}`
    );

    allProducts.push(...products);
    await onEvent("INFO", "EXTRACCION", `Categoria ${categoria.nombre}: ${products.length} productos`, {url: categoria.url, encontrados:products.length});

  }

  return allProducts;
}

function removeDuplicates(products) {

  const map = new Map();

  products.forEach(product => {

    map.set(
      product.url,
      product
    );

  });

  return [...map.values()];
}

function buildSpecifications(items) {

  const specs = {};

  let readingSpecs = false;
  let specIndex = 1;

  for (const item of items) {

    const text = item.trim();

    if (!text) continue;

    const normalized = text
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");

    if (
      normalized === "caracteristicas" ||
      normalized === "especificaciones"
    ) {

      readingSpecs = true;
      continue;

    }

    if (!readingSpecs) {
      continue;
    }

    if (text.includes(":")) {

      const [key, ...valueParts] =
        text.split(":");

      specs[key.trim()] =
        valueParts.join(":").trim();

    } else {

      specs[
        `especificacion_${specIndex}`
      ] = text;

      specIndex++;

    }

  }

  return specs;

}

function parsePrice(text) {

  if (!text) {
    return null;
  }

  const match = text.match(
    /\d[\d.]*/
  );

  if (!match) {
    return null;
  }

  return Number(
    match[0]
      .replace(/\./g, "")
  );

}

module.exports = {
  extractCatalogLaPipa,
  removeDuplicates,
};
