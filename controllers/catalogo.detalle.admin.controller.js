'use strict';

const path = require('node:path');
const pool = require('../db');

const DETALLE_SQL = `SELECT i.id_item, i.tipo_item, i.nombre, i.descripcion,
  i.especificaciones, i.precio_base, i.disponible, i.id_proveedor,
  i.estado, i.created_at, i.updated_at, i.url_origen,
  p.razon_social AS nombre_proveedor,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id_archivo', ar.id_archivo, 'nombre_original', ar.nombre_original,
    'nombre_fisico', ar.nombre_fisico) ORDER BY ar.id_archivo)
    FROM public.item_catalogo_archivo ia
    JOIN public.archivo ar ON ar.id_archivo = ia.id_archivo
    WHERE ia.id_item_catalogo = i.id_item AND ar.estado = 'activo'), '[]'::jsonb) AS imagenes
  FROM public.item_catalogo i
  LEFT JOIN public.proveedor p ON p.id_proveedor = i.id_proveedor
  WHERE i.id_item = $1`;

const IMAGEN_SQL = `SELECT ar.nombre_fisico
  FROM public.item_catalogo_archivo ia
  JOIN public.item_catalogo i ON i.id_item = ia.id_item_catalogo
  JOIN public.archivo ar ON ar.id_archivo = ia.id_archivo
  WHERE i.id_item = $1 AND ar.id_archivo = $2 AND ar.estado = 'activo'
  LIMIT 1`;

const imagenSegura = /^[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp|gif)$(?![\s\S])/i;
function idValido(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}

// Las rutas que invocan estos handlers usan auth y requireAdministrator.
async function getDetalleProductoAdmin(req, res) {
  const id = idValido(req.params.id);
  if (!id) return res.status(400).json({ error: 'Producto invalido' });
  try {
    const r = await pool.query(DETALLE_SQL, [id]);
    if (!r.rowCount) return res.status(404).json({ error: 'Producto no encontrado' });
    const { imagenes, ...item } = r.rows[0];
    const unicas = new Map();
    for (const a of Array.isArray(imagenes) ? imagenes : []) {
      if (!a || !idValido(a.id_archivo) || !imagenSegura.test(String(a.nombre_fisico ?? ''))) continue;
      // No exponer rutas de disco, ubicaciones ni nombres fisicos al cliente.
      unicas.set(a.id_archivo, { id_archivo: a.id_archivo, nombre_original: a.nombre_original });
    }
    res.set('Cache-Control', 'private, no-store');
    return res.json({ item: { ...item, imagenes: [...unicas.values()] } });
  } catch (error) {
    console.error('Detalle administrativo del producto:', error.code || 'consulta fallida');
    return res.status(500).json({ error: 'No fue posible consultar el producto' });
  }
}

async function getImagenProductoAdmin(req, res, next) {
  const id = idValido(req.params.id), archivo = idValido(req.params.idArchivo);
  if (!id || !archivo) return res.sendStatus(400);
  try {
    const r = await pool.query(IMAGEN_SQL, [id, archivo]);
    const nombre = r.rows[0]?.nombre_fisico;
    if (!r.rowCount || !imagenSegura.test(String(nombre ?? ''))) return res.sendStatus(404);
    return res.sendFile(nombre, {
      root: path.join(__dirname, '..', 'uploads'),
      dotfiles: 'deny',
      headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
    }, (error) => {
      if (!error) return;
      if (res.headersSent) return next(error);
      return res.sendStatus(error.status === 404 || error.code === 'ENOENT' ? 404 : 500);
    });
  } catch (error) {
    console.error('Imagen administrativa del producto:', error.code || 'consulta fallida');
    return res.sendStatus(500);
  }
}

module.exports = { getDetalleProductoAdmin, getImagenProductoAdmin, DETALLE_SQL, IMAGEN_SQL };
