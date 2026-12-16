// controllers/roles.controller.js
const pool = require('../db');
const {revisionValida,validarRevision,revisionInvalida,conflictoRevision}=require('../services/revisionRegistro');
const jwt = require('jsonwebtoken');
const path = require('path');
const fs = require('fs');
const { askAIStructured, AIServiceError } = require('../services/iaService');
const { clasificarActivo, camposExistentes, tipoOficial } = require('../services/fveClasificacionActivo');
const { normalizarSugerenciasIA } = require('../services/fveSugerenciasIA');
const { accesoMipyme } = require('../services/accesoMipyme');
const { validarPerfilUso } = require('../services/fveHorariosUso');
const { error } = require('console');

// POST /api/roles
async function createActivo(req, res) {
  const {
    nombre,
    tipo,
    marca,       
    modelo,      
    descripcion,
    datos,
    estado_activo,
    id_mipyme,
  } = req.body;

  const created_by = req.user?.id_usuario;

  if(!created_by) {
    return res.status(401).json(
      {
        error: 'Usuario no autenticado'
      }
    )
  }

  try {

    // ✅ VALIDACIONES
    if (!nombre || !tipo|| !id_mipyme) {
      return res.status(400).json({
        error: 'nombre, tipo y id_mipyme son obligatorios',
      });
    }

    const provisional = nombre === 'Pendiente de identificar' && tipo === 'Pendiente de identificar';
    const categoriaOficial = provisional ? 'Pendiente de identificar' : tipoOficial(tipo,nombre);
    if (!categoriaOficial) return res.status(422).json({error:'Selecciona una categoría del piloto de Sentido Verde.'});
    const idMipyme = Number(id_mipyme);

    if (!Number.isSafeInteger(idMipyme) || idMipyme <= 0) {
      return res.status(400).json({
        error: 'El identificador de la MIPYME debe ser un entero positivo',
      });
    }

    let datosGuardados = datos;
    if (datos && typeof datos === 'object' && !Array.isArray(datos) &&
        Object.prototype.hasOwnProperty.call(datos, 'fve_perfil_uso')) {
      let perfil;
      try {
        perfil = validarPerfilUso(datos.fve_perfil_uso, tipo);
      } catch (e) {
        return res.status(400).json({error: e.message});
      }
      const retag = p => ({...p,tipo_activo:categoriaOficial,...(p.uso_real?{uso_real:{...p.uso_real,tipo_activo:categoriaOficial}}:{})});
      datosGuardados = {...datos, fve_perfil_uso: retag(perfil)};
    }

    // ✅ verificar mipyme
    const exists = await pool.query(
      'SELECT id_mipyme FROM mipyme WHERE id_mipyme = $1',
      [idMipyme]
    );

    if (exists.rows.length === 0) {
      return res.status(404).json({
        error: 'Mipyme no encontrada',
      });
    }

    const accessMipyme = await accesoMipyme(pool, idMipyme, created_by);

    if(!accessMipyme) {
      return res.status(403).json({
        error: "Mipyme sin acceso",
      })
    }

    // ✅ INSERT (con nuevas columnas)
    const result = await pool.query(
      `
      INSERT INTO activo (
        nombre,
        tipo,
        marca,
        modelo,
        descripcion,
        datos,
        estado,
        id_mipyme,
        created_at,
        updated_at,
        created_by,
        updated_by
      )
      VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,
        NOW(),
        NULL,
        $9,
        NULL
      )
      RETURNING *, xmin::text AS revision_registro
      `,
      [
        nombre,
        categoriaOficial,
        marca,                  // ✅ obligatorio
        modelo ?? null,         // ✅ opcional
        descripcion ?? null,
        datosGuardados ?? null,
        estado_activo ?? 'activo',
        idMipyme,
        created_by
      ]
    );

    return res.status(201).json({
      message: 'Activo creado correctamente',
      activo: result.rows[0],
    });

  } catch (err) {
    console.error('Error al crear activo:', err);

    return res.status(500).json({
      error: 'Error interno al crear activo',
    });
  }
}

async function getActivoById(req, res) {
  const idActivo = Number(req.params.id);

  try {
    // ✅ validar ID
    if (Number.isNaN(idActivo)) {
      return res.status(400).json({
        error: 'El id del activo debe ser numérico',
      });
    }

    // ✅ consulta directa
    const result = await pool.query(
      `
      SELECT
        a.id_activo,
        a.xmin::text AS revision_registro,
        a.nombre,
        a.tipo,
        a.descripcion,
        a.marca,
        a.modelo,
        a.datos,
        a.estado,
        a.observacion_ia,
        a.id_mipyme,
        a.cantidad,
        a.created_at,
        a.updated_at,
        a.created_by,
        a.updated_by,

        COALESCE(
          json_agg(
            json_build_object(
              'id_archivo', ar.id_archivo,
              'nombre_original', ar.nombre_original,
              'nombre_fisico', ar.nombre_fisico,
              'extension', ar.extension,
              'mime', ar.mime,
              'ubicacion', ar.ubicacion
            )
          ) FILTER (WHERE ar.id_archivo IS NOT NULL),
          '[]'
        ) AS imagenes

      FROM activo a
      LEFT JOIN archivo_activo aa
        ON aa.id_activo = a.id_activo
      LEFT JOIN archivo ar
        ON ar.id_archivo = aa.id_archivo

      WHERE a.id_activo = $1
      GROUP BY a.id_activo, a.xmin::text 
      `,
      [idActivo]
    );


    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'Activo no encontrado',
      });
    }

    return res.status(200).json({
      activo: result.rows[0],
    });

  } catch (err) {
    console.error('Error al obtener activo:', err);

    return res.status(500).json({
      error: 'Error interno al obtener activo',
    });
  }
}

async function updateActivo(req, res) {
  const idActivo = Number(req.params.id);

  const {
    nombre,
    tipo,
    descripcion,
    marca,
    modelo,
    estado_activo,
    updated_by,
    cantidad,
    perfil_uso
  } = req.body;

  const solicitada = req.body?.revision_registro;
  if (solicitada !== undefined && !revisionValida(solicitada)) return revisionInvalida(res);

  try {

    if (Number.isNaN(idActivo)) {
      return res.status(400).json({
        error: 'El id del activo debe ser numérico',
      });
    }
    
    if (Number.isNaN(cantidad)) {
      return res.status(400).json({
        error: 'La cantidad del activo debe ser numérica',
      });
    }

    if (!updated_by) {
      return res.status(400).json({
        error: 'updated_by es obligatorio',
      });
    }

    const exists = await pool.query(
      `
      SELECT id_activo, tipo, nombre, xmin::text AS revision_registro
      FROM activo
      WHERE id_activo = $1 AND estado IS DISTINCT FROM 'eliminado'
      `,
      [idActivo]
    );

    if (exists.rows.length === 0) {
      return res.status(404).json({
        error: 'Activo no encontrado',
      });
    }

    const revisionActual = exists.rows[0].revision_registro;
    if (!validarRevision(revisionActual, solicitada)) return conflictoRevision(res);

    const clean = (value) => {

      if (value === undefined) {
        return undefined;
      }

      if (
        value === null ||
        (
          typeof value === 'string' &&
          value.trim() === ''
        )
      ) {
        return null;
      }

      return typeof value === 'string'
          ? value.trim()
          : value;
    };

    const fields = [];
    const values = [];
    let index = 1;

    const add = (field, value) => {
      fields.push(`${field} = $${index}`);
      values.push(value);
      index++;
    };

    // ✅ CAMPOS EDITABLES

    if (nombre !== undefined) {
      add('nombre', clean(nombre));
    }

    if (tipo !== undefined) {
      if (tipo !== exists.rows[0].tipo && tipoOficial(tipo,nombre ?? exists.rows[0].nombre)!==tipo) return res.status(422).json({error:'Selecciona una categoría oficial del piloto.'});
      add('tipo', clean(tipo));
    }

    if (descripcion !== undefined) {
      add('descripcion', clean(descripcion));
    }

    if (marca !== undefined) {
      add('marca', clean(marca));
    }

    if (modelo !== undefined) {
      add('modelo', clean(modelo));
    }
    
    if (cantidad !== undefined) {
      add('cantidad', clean(cantidad));
    }

    if (estado_activo !== undefined) {
      add('estado', clean(estado_activo));
    }

    // Cambia solo el perfil de uso; conserva IA, evidencia y datos técnicos existentes.
    if (perfil_uso !== undefined) {
      let perfilNormalizado;
      try {
        perfilNormalizado = validarPerfilUso(perfil_uso, tipo || exists.rows[0].tipo);
      } catch (e) {
        return res.status(400).json({error: e.message});
      }
      fields.push(`datos = jsonb_set(
        CASE WHEN datos::jsonb ? 'fve_perfil_uso' AND datos::jsonb->'fve_perfil_uso' IS DISTINCT FROM $${index}::jsonb
          THEN jsonb_set(COALESCE(datos::jsonb, '{}'::jsonb), '{fve_historial_perfil_uso}',
            (CASE WHEN jsonb_typeof(datos::jsonb->'fve_historial_perfil_uso') = 'array' THEN datos::jsonb->'fve_historial_perfil_uso' ELSE '[]'::jsonb END)
            || jsonb_build_array(jsonb_build_object('perfil', datos::jsonb->'fve_perfil_uso', 'fecha', now())), true)
          ELSE COALESCE(datos::jsonb, '{}'::jsonb) END,
        '{fve_perfil_uso}', $${index}::jsonb, true)::json`);
      values.push(JSON.stringify(perfilNormalizado));
      index++;
    }

    // Si cambia el tipo, descartar el perfil anterior sin tocar otras claves de datos.
    if (tipo !== undefined && perfil_uso === undefined) {
      fields.push(`datos = CASE WHEN tipo IS DISTINCT FROM $${index} AND datos::jsonb ? 'fve_perfil_uso' THEN
        (jsonb_set(COALESCE(datos::jsonb, '{}'::jsonb), '{fve_historial_perfil_uso}',
          (CASE WHEN jsonb_typeof(datos::jsonb->'fve_historial_perfil_uso') = 'array' THEN datos::jsonb->'fve_historial_perfil_uso' ELSE '[]'::jsonb END)
          || jsonb_build_array(jsonb_build_object('perfil', datos::jsonb->'fve_perfil_uso', 'fecha', now())), true) - 'fve_perfil_uso')::json ELSE datos END`);
      values.push(tipo);
      index++;
    }

    // ✅ validar que venga al menos un cambio
    if (fields.length == 0) {
      return res.status(400).json({
        error: 'No hay campos para actualizar',
      });
    }

    // ✅ auditoría
    fields.push('updated_at = NOW()');
    add('updated_by', updated_by);

    const result = await pool.query(
      `
      UPDATE activo
      SET ${fields.join(', ')}
      WHERE id_activo = $${index} AND xmin::text = $${index+1}
        AND estado IS DISTINCT FROM 'eliminado'
      RETURNING *, xmin::text AS revision_registro
      `,
      [
        ...values,
        idActivo, revisionActual,
      ]
    );

    if (result.rows.length !== 1) return conflictoRevision(res);

    return res.status(200).json({
      message: 'Activo actualizado correctamente',
      activo: result.rows[0],
    });

  } catch (err) {
    if (err?.code === '40001') return conflictoRevision(res);

    console.error(
      'Error al actualizar activo:',
      err
    );

    return res.status(500).json({
      error: 'Error interno al actualizar activo',
    });
  }
}

async function uploadImagenActivo(req, res) {
  const {
    id_activo,
    created_by
  } = req.body;

  try {
    // 1️⃣ Validaciones
    if (!req.file) {
      return res.status(400).json({
        error: 'La imagen es obligatoria',
      });
    }

    if (!id_activo || !created_by) {
      return res.status(400).json({
        error: 'id_activo y created_by son obligatorios',
      });
    }

    // 2️⃣ Verificar activo
    const activoExists = await pool.query(
      'SELECT id_activo FROM activo WHERE id_activo = $1',
      [id_activo]
    );

    if (activoExists.rows.length === 0) {
      return res.status(404).json({
        error: 'Activo no encontrado',
      });
    }

    // ✅ IMPORTANTE: multer ya guardó el archivo
    const file = req.file;

    // 3️⃣ Procesar datos del archivo
    const extension = path.extname(file.originalname).replace('.', '');

    // 4️⃣ Insertar en tabla archivo
    const archivoResult = await pool.query(
      `
      INSERT INTO archivo (
        nombre_original,
        nombre_fisico,
        extension,
        mime,
        ubicacion,
        estado,
        created_at,
        updated_at,
        created_by,
        updated_by
      )
      VALUES ($1,$2,$3,$4,$5,'activo',NOW(),NULL,$6,NULL)
      RETURNING
        id_archivo,
        nombre_original,
        nombre_fisico,
        ubicacion
      `,
      [
        file.originalname,           // ✅ nombre original
        file.filename,               // ✅ generado por multer
        extension,
        file.mimetype,               // ✅ tipo MIME
        `uploads/${file.filename}`, // ✅ ruta
        created_by
      ]
    );

    const archivo = archivoResult.rows[0];

    // 5️⃣ Relacionar con activo
    await pool.query(
      `
      INSERT INTO archivo_activo (
        id_archivo,
        id_activo
      )
      VALUES ($1,$2)
      `,
      [
        archivo.id_archivo,
        id_activo
      ]
    );

    // 6️⃣ Respuesta
    return res.status(201).json({
      message: 'Imagen subida correctamente',
      archivo
    });

  } catch (err) {
    console.error('Error al subir imagen:', err);

    return res.status(500).json({
      error: 'Error interno al subir imagen',
    });
  }
}

async function deleteImagenActivo(req, res) {
  const { id_archivo } = req.params;

  try {
    // 1️⃣ Validar
    if (!id_archivo) {
      return res.status(400).json({
        error: 'id_archivo es obligatorio',
      });
    }

    // 2️⃣ Obtener archivo
    const archivoResult = await pool.query(
      'SELECT * FROM archivo WHERE id_archivo = $1',
      [id_archivo]
    );

    if (archivoResult.rows.length === 0) {
      return res.status(404).json({
        error: 'Archivo no encontrado',
      });
    }

    const archivo = archivoResult.rows[0];

    // ✅ Ruta física
    const filePath = path.join(__dirname, '..', archivo.ubicacion);

    // 3️⃣ Eliminar relaciones
    await pool.query(
      'DELETE FROM archivo_activo WHERE id_archivo = $1',
      [id_archivo]
    );

    // 4️⃣ Eliminar registro archivo
    await pool.query(
      'DELETE FROM archivo WHERE id_archivo = $1',
      [id_archivo]
    );

    // 5️⃣ Eliminar archivo físico (si existe)
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }

    // 6️⃣ Respuesta
    return res.status(200).json({
      message: 'Imagen eliminada correctamente',
    });

  } catch (err) {
    console.error('Error al eliminar imagen:', err);

    return res.status(500).json({
      error: 'Error interno al eliminar imagen',
    });
  }
}

function hasValue(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

function normalizeString(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

function normalizeInt(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Math.round(value);

  const cleaned = String(value)
    .replace(/[^\d,.-]/g, '')
    .replace(/\.(?=.*\.)/g, '')
    .replace(',', '.');

  const parsed = Number(cleaned);
  return Number.isNaN(parsed) ? null : Math.round(parsed);
}

function normalizeNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;

  const cleaned = String(value)
    .replace(/[^\d,.-]/g, '')
    .replace(/\.(?=.*\.)/g, '')
    .replace(',', '.');

  const parsed = Number(cleaned);
  return Number.isNaN(parsed) ? null : parsed;
}

function normalizeDatosIA(datos = {}) {
  if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return {};

  const normalized = {};

  for (const [key, value] of Object.entries(datos)) {
    if (value === null || value === undefined || value === '') {
      normalized[key] = null;
      continue;
    }

    if (typeof value === 'string') {
      const trimmed = value.trim();

      // números tipo "45.000", "120", "20%"
      if (/^-?[\d.,% ]+$/.test(trimmed)) {
        if (trimmed.includes('%')) {
          normalized[key] = normalizeNumber(trimmed.replace('%', ''));
        } else {
          normalized[key] = normalizeNumber(trimmed);
        }
      } else {
        normalized[key] = trimmed;
      }
      continue;
    }

    if (typeof value === 'number') {
      normalized[key] = value;
      continue;
    }

    if (Array.isArray(value)) {
      normalized[key] = value;
      continue;
    }

    if (typeof value === 'object') {
      normalized[key] = normalizeDatosIA(value);
      continue;
    }

    normalized[key] = value;
  }

  return normalized;
}

function mergePreferExisting(existing, incoming) {
  if (!hasValue(existing)) return incoming;
  if (!hasValue(incoming)) return existing;

  if (
    typeof existing === 'object' &&
    typeof incoming === 'object' &&
    !Array.isArray(existing) &&
    !Array.isArray(incoming)
  ) {
    const result = { ...existing };

    for (const key of Object.keys(incoming)) {
      result[key] = mergePreferExisting(existing[key], incoming[key]);
    }

    return result;
  }

  // Si existing ya tiene valor, se respeta
  return existing;
}

async function analizarActivo(req, res) {
  const idActivo = Number(req.params.id);
  const solicitada = req.body?.revision_registro;
  if (solicitada !== undefined && !revisionValida(solicitada)) return revisionInvalida(res);
  const client = await pool.connect();

  // ✅ Helpers locales (autocontenidos)
  const hasValue = (value) => {
    if (value === null || value === undefined) return false;
    if (typeof value === 'string') return value.trim() !== '';
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value).length > 0;
    return true;
  };

  const normalizeString = (value) => {
    if (value === null || value === undefined) return null;
    const trimmed = String(value).trim();
    return trimmed === '' ? null : trimmed;
  };

  const normalizeNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;

    if (typeof value === 'number') return value;

    const cleaned = String(value)
      .replace(/[^\d,.-]/g, '')
      .replace(/\.(?=.*\.)/g, '')
      .replace(',', '.');

    const parsed = Number(cleaned);
    return Number.isNaN(parsed) ? null : parsed;
  };

  const normalizeDatosIA = (datos = {}) => {
    if (!datos || typeof datos !== 'object' || Array.isArray(datos)) return {};

    const normalized = {};

    for (const [key, value] of Object.entries(datos)) {
      if (value === null || value === undefined || value === '') {
        normalized[key] = null;
        continue;
      }

      if (typeof value === 'string') {
        const trimmed = value.trim();

        // intenta normalizar a número si parece número/porcentaje/moneda
        if (/^-?[\d.,% ]+$/.test(trimmed)) {
          const raw = trimmed.replace('%', '');
          const num = normalizeNumber(raw);
          normalized[key] = num;
        } else {
          normalized[key] = trimmed;
        }
        continue;
      }

      if (typeof value === 'number') {
        normalized[key] = value;
        continue;
      }

      if (Array.isArray(value)) {
        normalized[key] = value;
        continue;
      }

      if (typeof value === 'object') {
        normalized[key] = normalizeDatosIA(value);
        continue;
      }

      normalized[key] = value;
    }

    return normalized;
  };

  // Merge conservador: si existing ya tiene valor, se conserva
  const mergePreferExisting = (existing, incoming) => {
    if (!hasValue(existing)) return incoming;
    if (!hasValue(incoming)) return existing;

    if (
      typeof existing === 'object' &&
      typeof incoming === 'object' &&
      !Array.isArray(existing) &&
      !Array.isArray(incoming)
    ) {
      const result = { ...existing };

      for (const key of Object.keys(incoming)) {
        result[key] = mergePreferExisting(existing[key], incoming[key]);
      }

      return result;
    }

    return existing;
  };

  // ✅ Elimina claves que pertenecen a columnas del activo y deja solo dinámicos
  const sanitizeDatosDinamicos = (raw = {}) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

    const reserved = new Set([
      'nombre',
      'tipo',
      'marca',
      'modelo',
      'descripcion',
      'datos',
      'activo',
    ]);

    // top-level dinámico
    const topLevel = {};
    for (const [key, value] of Object.entries(raw)) {
      if (!reserved.has(String(key).toLowerCase())) {
        topLevel[key] = value;
      }
    }

    // si venía metido un objeto datos, lo aplanamos como fallback
    let nestedDatos = {};
    if (raw.datos && typeof raw.datos === 'object' && !Array.isArray(raw.datos)) {
      for (const [key, value] of Object.entries(raw.datos)) {
        if (!reserved.has(String(key).toLowerCase())) {
          nestedDatos[key] = value;
        }
      }
    }

    // Prioridad a top-level si ya tiene valor; si no, usa nestedDatos
    return mergePreferExisting(topLevel, nestedDatos);
  };

  try {
    await client.query('BEGIN');

    // ✅ 1. Validar ID
    if (Number.isNaN(idActivo)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'El id del activo debe ser numérico',
      });
    }

    // ✅ 2. Obtener activo completo
    const activoResult = await client.query(
      `
      SELECT
        a.id_activo,
        a.xmin::text AS revision_registro,
        a.nombre,
        a.tipo,
        a.marca,
        a.modelo,
        a.descripcion,
        a.datos,
        a.estado,
        a.id_mipyme, 
        a.cantidad,
        a.created_at,
        a.updated_at,
        a.created_by,
        a.updated_by,

        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id_archivo', ar.id_archivo,
              'nombre_original', ar.nombre_original,
              'nombre_fisico', ar.nombre_fisico,
              'extension', ar.extension,
              'mime', ar.mime,
              'ubicacion', ar.ubicacion
            )
          ) FILTER (WHERE ar.id_archivo IS NOT NULL),
          '[]'::jsonb
        ) AS imagenes

      FROM activo a
      LEFT JOIN archivo_activo aa
        ON aa.id_activo = a.id_activo
      LEFT JOIN archivo ar
        ON ar.id_archivo = aa.id_archivo
 
      WHERE 
        a.id_activo = $1
        AND COALESCE(a.estado, 'activo') != 'eliminado'

      GROUP BY a.id_activo, a.xmin::text
      `,
      [idActivo]
    );

    if (activoResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: 'Activo no encontrado',
      });
    }

    const activo = activoResult.rows[0];
    const revisionActual = activo.revision_registro;
    if (!validarRevision(revisionActual, solicitada)) {
      await client.query('ROLLBACK');
      return conflictoRevision(res);
    }
    const camposFveIA = camposExistentes(clasificarActivo(activo.tipo, activo.nombre));

    // ✅ 3. Obtener facturas de la misma mipyme (no eliminadas)
    const facturasResult = await client.query(
      `
      SELECT
        c.id_consumo,
        c.tipo,
        c.proveedor,
        c.periodo_inicio,
        c.periodo_fin,
        c.costo_unitario,
        c.valor,
        c.consumo,
        c.unidad,
        c.observaciones,
        c.estado,
        c.created_at,
        c.updated_at
      FROM consumo c
      WHERE 
        c.id_mipyme = $1
        AND COALESCE(c.estado, 'activo') != 'eliminado'
      ORDER BY c.created_at DESC
      `,
      [activo.id_mipyme]
    );

    const facturas = facturasResult.rows;

    // ✅ 4. Preparar imágenes para IA
    // La clonacion de PostgreSQL conserva metadatos, no archivos de uploads.
    const rutasImagenesRegistradas = (activo.imagenes || [])
      .map((img) => img?.ubicacion)
      .filter(Boolean)
      .map((ubicacion) => path.join(__dirname, '..', ubicacion));
    const imagePaths = rutasImagenesRegistradas.filter((ruta) => {
      try { return fs.statSync(ruta).isFile(); } catch (_) { return false; }
    });
    const imagenesNoDisponibles = rutasImagenesRegistradas.length - imagePaths.length;

    if (rutasImagenesRegistradas.length > 0 && imagePaths.length === 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({
        error: 'Las imagenes asociadas no estan disponibles en el servidor local',
        ai_error: {
          code: 'ACTIVO_IMAGENES_AUSENTES',
          message_user: 'Las fotografias figuran en el registro del activo, pero los archivos no estan disponibles en este servidor. Recupera las fotos originales en api/uploads o actualiza los adjuntos antes de analizar con IA.',
          cantidad_no_disponible: imagenesNoDisponibles,
        },
      });
    }

    if (!String(process.env.GEMINI_API_KEY || '').trim()) {
      await client.query('ROLLBACK');
      return res.status(422).json({
        error: 'Gemini no esta configurado en la API local',
        ai_error: {
          code: 'GEMINI_KEY_MISSING',
          message_user: 'Falta configurar GEMINI_API_KEY en el archivo api/.env del servidor local. Reinicia la API despues de agregarla.',
        },
      });
    }

    // ✅ 5. Validación mínima de contexto
    const hasContext =
      hasValue(activo.nombre) ||
      hasValue(activo.tipo) ||
      hasValue(activo.marca) ||
      hasValue(activo.modelo) ||
      hasValue(activo.descripcion) ||
      imagePaths.length > 0 ||
      facturas.length > 0;

    if (!hasContext) {
      await client.query('ROLLBACK');
      return res.status(422).json({
        error: 'No hay suficiente información para analizar el activo',
        ai_error: {
          code: 'INSUFFICIENT_CONTEXT',
          message_user:
            'Debes registrar al menos nombre, tipo, marca, modelo, descripción, una imagen del activo o facturas asociadas a la mipyme.',
        },
      });
    }

    // ✅ 6. Llamada a IA
    const datosIA = await askAIStructured({
      ...require('../config/prompts/catalogoPrompts').identificacionActivo(camposFveIA),
    contextData: {
        campos_tecnicos_fve_equipo_actual: camposFveIA,
        activo : {
          "nombre": activo.nombre,
          "tipo": activo.tipo,
          "marca": activo.marca,
          "modelo": activo.modelo,
          "cantidad": activo.cantidad,
          "descripcion": activo.descripcion,
        },
        facturas_mipyme: facturas,
      },
 
      imagePaths,
    });


    const iaNombre = normalizeString(datosIA?.nombre);
    const iaTipo = normalizeString(datosIA?.tipo);
    const iaMarca = normalizeString(datosIA?.marca);
    const iaModelo = normalizeString(datosIA?.modelo);
    const iaDescripcion = normalizeString(datosIA?.descripcion);
    const iaObservacion= normalizeString(datosIA?.observacion_ia);

    // ✅ 8. Limpiar datos existentes + datos IA
    const datosExistentesLimpios = sanitizeDatosDinamicos(activo.datos || {});
    const iaDatosLimpios = sanitizeDatosDinamicos(
      normalizeDatosIA(datosIA?.datos || {})
    );

    // ✅ 9. Conservar lo ya registrado y solo completar faltantes
    const nombrePendiente = activo.nombre === 'Pendiente de identificar';
    const tipoPendiente = activo.tipo === 'Pendiente de identificar';
    const finalNombre = nombrePendiente && iaNombre ? iaNombre : activo.nombre;
    // No se acepta una categoría inventada por la IA: solo catálogo oficial.
    const normalizarCategoriaIA = valor => String(valor || '').normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const categoriaExplicita = iaTipo ? tipoOficial(iaTipo, iaNombre || '') : null;
    const etiqueta = normalizarCategoriaIA(iaTipo || iaNombre);
    const nombresOficiales = [
      ['Neveras y refrigeración', /^(nevera|refrigerador|congelador|refrigeracion)\b/],
      ['Aires acondicionados', /^aire acondicionado\b/],
      ['Luminarias', /^(luminaria|bombilla|lampara|tubo led)\b/],
      ['Hornos eléctricos', /^horno electrico\b/],
      ['Lavadoras', /^lavadora\b/],
      ['Secadoras', /^secadora\b/],
      ['Calentadores de agua', /^calentador de agua\b/],
      ['Televisores', /^(televisor|television)\b/],
      ['Microondas y vitrinas calientes', /^(microondas|vitrina caliente)\b/],
      ['Extractores', /^extractor\b/],
      ['Ventiladores', /^ventilador\b/],
      ['Batidoras y molinos', /^(batidora|molino)\b/],
      ['Sanitarios', /^(sanitario|inodoro)\b/],
      ['Grifería', /^(griferia|grifo|llave de agua)\b/],
      ['Reductores de caudal', /^(reductor de caudal|aireador)\b/],
      ['Lavavajillas industrial', /^lavavajillas\b/],
    ];
    const categoriaDetectada = categoriaExplicita ||
      nombresOficiales.find(([nombre, patron]) => patron.test(etiqueta))?.[0] || null;
    const finalTipo = tipoPendiente && categoriaDetectada
      ? categoriaDetectada : activo.tipo;

    const finalMarca =
      hasValue(iaMarca)
        ? iaMarca
        : activo.marca;

    const finalModelo =
      hasValue(iaModelo)
        ? iaModelo
        : activo.modelo;

    const finalDescripcion = hasValue(activo.descripcion)
      ? activo.descripcion
      : iaDescripcion;
    const finalObservacion = hasValue(iaObservacion)
      ? iaObservacion
      : null;

    // Propuestas de IA separadas de los valores aprobados por el asesor.
    // FVE_DATOS_TECNICOS_SEGUNDA_PASADA_V1: si el activo llego como "Pendiente de identificar", los campos
    // tecnicos se calcularon sin categoria (lista vacia). Con la categoria ya
    // detectada se consulta de nuevo a la IA solo por los datos tecnicos.
    let datosTecnicosIA = datosIA?.datos_tecnicos_finanzas_verdes;
    let camposSugerencias = camposFveIA;
    let analisisTecnicoIA = null;
    if (tipoPendiente && categoriaDetectada && (!Array.isArray(camposFveIA) || camposFveIA.length === 0)) {
      const camposCategoria = camposExistentes(clasificarActivo(categoriaDetectada, finalNombre));
      if (Array.isArray(camposCategoria) && camposCategoria.length > 0) {
        try {
          analisisTecnicoIA = await askAIStructured({
            ...require('../config/prompts/catalogoPrompts').identificacionActivo(camposCategoria),
            contextData: {
              campos_tecnicos_fve_equipo_actual: camposCategoria,
              activo: {
                nombre: finalNombre,
                tipo: categoriaDetectada,
                marca: finalMarca,
                modelo: finalModelo,
                cantidad: activo.cantidad,
                descripcion: finalDescripcion,
              },
              facturas_mipyme: facturas,
            },
            imagePaths,
          });
          datosTecnicosIA = analisisTecnicoIA?.datos_tecnicos_finanzas_verdes;
          camposSugerencias = camposCategoria;
        } catch (errTecnico) {
          // La identificacion ya obtenida se conserva aunque falle esta consulta.
          console.warn('[FVE-IA-TECNICOS]', JSON.stringify({
            id_activo: idActivo, etapa: 'SEGUNDA_PASADA_FALLIDA',
            motivo: errTecnico?.code || errTecnico?.message || 'desconocido',
          }));
        }
      }
    }
    const sugerenciasVerdesIA = normalizarSugerenciasIA(
      datosTecnicosIA, camposSugerencias
    );
    const anteriorIA = datosExistentesLimpios.fve_sugerencias_ia;
    const historialIA = Array.isArray(datosExistentesLimpios.fve_historial_sugerencias_ia) ? datosExistentesLimpios.fve_historial_sugerencias_ia : [];
    const finalDatos = {
      ...datosExistentesLimpios,
      ...iaDatosLimpios,
      fve_sugerencias_ia: sugerenciasVerdesIA,
      ...(anteriorIA && Object.keys(anteriorIA).length && JSON.stringify(anteriorIA)!==JSON.stringify(sugerenciasVerdesIA) ?
        {fve_historial_sugerencias_ia:[...historialIA,{fecha:new Date().toISOString(),sugerencias:anteriorIA}]} :
        {fve_historial_sugerencias_ia:historialIA}),
    };

    // ✅ 10. Guardar columnas + datos dinámicos
    const updateResult = await client.query(
      `
      UPDATE activo
      SET
        nombre = $1,
        tipo = $2,
        marca = $3,
        modelo = $4,
        descripcion = $5,
        datos = $6,
        observacion_ia = $7, -- ✅ NUEVO
        updated_at = NOW()
      WHERE id_activo = $8 AND xmin::text = $9
        AND estado IS DISTINCT FROM 'eliminado'
      RETURNING *, xmin::text AS revision_registro
      `,
      [
        finalNombre,
        finalTipo,
        finalMarca,
        finalModelo,
        finalDescripcion,
        finalDatos,
        finalObservacion, // ✅ NUEVO
        idActivo, revisionActual,
      ]
    );

    if (updateResult.rows.length !== 1) {
      await client.query('ROLLBACK');
      return conflictoRevision(res);
    }
    await client.query('COMMIT');

    return res.status(200).json({
      message: 'Activo analizado y actualizado correctamente',
      activo: {
        ...updateResult.rows[0],
        imagenes: activo.imagenes ?? [],
      },
      facturas_en_contexto: facturas.length,
      imagenes_enviadas: imagePaths.length,
      imagenes_no_disponibles: imagenesNoDisponibles,
      analisis_ia: datosIA,
      analisis_ia_tecnico: analisisTecnicoIA,
      datos_finales_guardados: {
        nombre: finalNombre,
        tipo: finalTipo,
        marca: finalMarca,
        modelo: finalModelo,
        descripcion: finalDescripcion,
        datos: finalDatos,
      },
    });

  } catch (err) {
    await client.query('ROLLBACK');
    if (err?.code === '40001') return conflictoRevision(res);
    console.error('Error analizando activo:', err);

    // FVE_JSON_ACTIVO_LECTURA_V1: respuesta breve para el frontend sin exponer el JSON completo.
    if (err && err.code === 'AI_JSON_INVALIDO') {
      console.warn('[FVE-IA-JSON]', JSON.stringify({
        etapa: 'ANALISIS_ACTIVO_RECHAZADO', id_activo: idActivo,
        motivo: 'JSON_INVALIDO', accion: 'TRANSACCION_REVERTIDA',
      }));
      return res.status(422).json({
        error: 'No se pudo completar el análisis de la fotografía',
        ai_error: {
          code: 'AI_JSON_INVALIDO',
          message_user: 'La IA respondió con un formato que no se pudo interpretar. No se guardaron cambios de este análisis. Intenta nuevamente.',
        },
      });
    }

    if (typeof AIServiceError === 'function' && err instanceof AIServiceError) {
      return res.status(422).json({
        error: 'La IA no pudo procesar correctamente el activo',
        ai_error: {
          code: err.code,
          message_user: err.messageUser,
          extra: err.extra ?? {},
        },
      });
    }

    return res.status(500).json({
      error: err.message || 'Error interno al analizar activo',
    });
  } finally {
    client.release();
  }
}

async function deleteActivo(req, res) {
  const idActivo = Number(req.params.id);
  const updatedBy = req.user?.id_usuario || req.body?.updated_by || null;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // ✅ validar id
    if (Number.isNaN(idActivo)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'El id del activo debe ser numérico',
      });
    }

    // ✅ validar usuario
    if (!updatedBy) {
      await client.query('ROLLBACK');
      return res.status(401).json({
        error: 'Usuario no autenticado',
      });
    }

    // ✅ verificar activo
    const activoResult = await client.query(
      `
      SELECT id_activo, estado
      FROM activo
      WHERE id_activo = $1
      `,
      [idActivo]
    );

    if (activoResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: 'Activo no encontrado',
      });
    }

    if (String(activoResult.rows[0].estado || '').toLowerCase() === 'eliminado') {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'El activo ya está eliminado',
      });
    }

    // ✅ obtener imágenes físicas antes de borrar relaciones/registros
    const imagenesResult = await client.query(
      `
      SELECT
        ar.id_archivo,
        ar.ubicacion
      FROM archivo_activo aa
      INNER JOIN archivo ar
        ON ar.id_archivo = aa.id_archivo
      WHERE aa.id_activo = $1
      `,
      [idActivo]
    );

    const imagenes = imagenesResult.rows;

    // ✅ borrar relaciones activo ↔ archivo
    await client.query(
      `
      DELETE FROM archivo_activo
      WHERE id_activo = $1
      `,
      [idActivo]
    );

    // ✅ borrar registros de archivo (solo los que pertenecían a este activo)
    if (imagenes.length > 0) {
      const idsArchivo = imagenes.map((img) => img.id_archivo);

      await client.query(
        `
        DELETE FROM archivo
        WHERE id_archivo = ANY($1::int[])
        `,
        [idsArchivo]
      );
    }

    // ✅ marcar activo como eliminado
    const deleteResult = await client.query(
      `
      UPDATE activo
      SET
        estado = 'eliminado',
        updated_at = NOW(),
        updated_by = $2
      WHERE id_activo = $1
      RETURNING *
      `,
      [idActivo, updatedBy]
    );

    // ✅ eliminar archivos físicos del disco
    for (const img of imagenes) {
      if (!img.ubicacion) continue;

      const filePath = path.join(__dirname, '..', img.ubicacion);

      try {
        // force:true evita error si el archivo ya no existe
        await fs.promises.rm(filePath, { force: true });
      } catch (fileErr) {
        console.error(`No se pudo eliminar el archivo físico: ${filePath}`, fileErr);
        // no hacemos throw para no romper toda la operación por un archivo huérfano
      }
    }

    await client.query('COMMIT');

    return res.status(200).json({
      message: 'Activo eliminado correctamente',
      activo: deleteResult.rows[0],
      imagenes_eliminadas: imagenes.length,
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error al eliminar activo:', err);

    return res.status(500).json({
      error: err.message || 'Error interno al eliminar activo',
    });

  } finally {
    client.release();
  }
}

module.exports = {
  createActivo,
  getActivoById,
  updateActivo,
  uploadImagenActivo,
  deleteImagenActivo,
  analizarActivo,
  deleteActivo,
};
