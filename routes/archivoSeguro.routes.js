'use strict';
const router = require('express').Router();
const path = require('path');
const pool = require('../db');
const { accesoMipyme } = require('../services/accesoMipyme');

const tiposDocumento = Object.freeze({
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv'
});

router.get('/:nombre', async (req, res) => {
  const nombre = String(req.params.nombre || '');

  const esImagen = /^[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp|gif)$(?![\s\S])/i.test(nombre);
  const extension = path.extname(nombre).slice(1).toLowerCase();
  const esDocumento = /^[A-Za-z0-9_-]+\.(?:pdf|doc|docx|xls|xlsx|csv)$(?![\s\S])/i.test(nombre);

  if (!esImagen && !esDocumento) {
    return res.sendStatus(404);
  }

  const actor = Number(req.user?.id_usuario);
  if (!Number.isSafeInteger(actor) || actor < 1) return res.sendStatus(401);

  try {
    const encontrado = await pool.query(
      'SELECT id_archivo FROM public.archivo WHERE nombre_fisico = $1 LIMIT 2',
      [nombre]
    );

    if (!encontrado.rowCount) return res.sendStatus(404);
    if (encontrado.rowCount !== 1) return res.sendStatus(403);

    const idArchivo = encontrado.rows[0].id_archivo;

    // Los documentos de facturas no heredan el acceso publico al catalogo.
    const empresas = await pool.query(esDocumento ? `
      SELECT DISTINCT c.id_mipyme
      FROM public.consumo_archivo ca
      JOIN public.consumo c ON c.id_consumo = ca.id_consumo
      WHERE ca.id_archivo = $1
    ` : `
      SELECT DISTINCT id_mipyme FROM (
        SELECT a.id_mipyme
        FROM public.archivo_activo aa
        JOIN public.activo a ON a.id_activo = aa.id_activo
        WHERE aa.id_archivo = $1

        UNION

        SELECT c.id_mipyme
        FROM public.consumo_archivo ca
        JOIN public.consumo c ON c.id_consumo = ca.id_consumo
        WHERE ca.id_archivo = $1
      ) AS relaciones
    `, [idArchivo]);

    let autorizado = false;

    for (const fila of empresas.rows) {
      const empresa = Number(fila.id_mipyme);

      if (await accesoMipyme(pool, empresa, actor)) {
        autorizado = true;
        break;
      }

      const propio = await pool.query(`
        SELECT EXISTS (
          SELECT 1 FROM public.mipyme_usuario
          WHERE id_mipyme = $1 AND id_usuario = $2
        ) AS permitido
      `, [empresa, actor]);

      if (propio.rows[0]?.permitido) {
        autorizado = true;
        break;
      }
    }

    // Una imagen privada no hereda permisos del catalogo, aunque este vinculada a ambos.
    if (!autorizado && esImagen && empresas.rows.length === 0) {
      const producto = await pool.query(`
        SELECT EXISTS (
          SELECT 1
          FROM public.item_catalogo_archivo ia
          JOIN public.item_catalogo i
            ON i.id_item = ia.id_item_catalogo
          JOIN public.proveedor p
            ON p.id_proveedor = i.id_proveedor
          WHERE ia.id_archivo = $1
            AND (
              (i.disponible IS TRUE AND i.estado = 'activo' AND p.estado = 'activo')
              OR (p.id_usuario = $2 AND p.estado = 'activo')
              OR $3::boolean
            )
        ) AS permitido
      `, [idArchivo, actor, ['administrador', 'super administrador'].includes(
        String(req.user.nombre_rol || '').trim().toLowerCase())]);

      autorizado = producto.rows[0]?.permitido === true;
    }

    if (!autorizado) return res.sendStatus(403);

    return res.sendFile(nombre, {
      root: path.join(__dirname, '..', 'uploads'),
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(esDocumento ? {
          'Content-Type': tiposDocumento[extension],
          'Content-Disposition': `attachment; filename="${nombre}"`
        } : {})
      }
    });
  } catch (error) {
    console.error('Archivo autenticado:', error);
    return res.sendStatus(500);
  }
});

module.exports = router;
