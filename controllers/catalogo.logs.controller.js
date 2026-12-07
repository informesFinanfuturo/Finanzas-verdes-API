'use strict';
const pool = require('../db');

const SQL = `SELECT s.id_sincronizacion, l.id_sincronizacion AS log_sync_id,
  l.nivel, l.proveedor, l.etapa, l.mensaje, l.detalle, l.created_at
  FROM public.catalogo_sincronizacion s
  LEFT JOIN public.catalogo_sincronizacion_log l ON l.id_sincronizacion = s.id_sincronizacion
  WHERE s.id_sincronizacion = $1
  ORDER BY l.created_at ASC`;

async function getSyncLogs(req, res) {
  const raw = String(req.params.id ?? '');
  const id = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({ error: 'ID de sincronizacion invalido' });
  }
  try {
    const result = await pool.query(SQL, [id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Sincronizacion no encontrada' });
    const logs = result.rows.filter(row => row.log_sync_id !== null).map(row => ({
      nivel: row.nivel, proveedor: row.proveedor, etapa: row.etapa,
      mensaje: row.mensaje, detalle: row.detalle, created_at: row.created_at,
    }));
    return res.json({ logs });
  } catch (error) {
    console.error('Consulta de registro tecnico:', error.code || 'ERROR');
    return res.status(500).json({ error: 'No fue posible consultar el registro tecnico' });
  }
}

module.exports = { getSyncLogs, SQL };
