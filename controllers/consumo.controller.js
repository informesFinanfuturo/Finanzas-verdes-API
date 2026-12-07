const jwt = require('jsonwebtoken');
const pool = require('../db');
const {revisionValida,validarRevision,revisionInvalida,conflictoRevision}=require('../services/revisionRegistro');
const path = require('path');
const fs = require('fs');
const { askAIWithImages, askAIStructured } = require('../services/iaService');
const { normalizarImporteCOP } = require('../services/fveImporteCOP');
const fv = require('../services/fveConsumosV3');

async function createConsumo(req, res) {
  const {
    tipo,
    proveedor,
    periodo_inicio,
    periodo_fin,
    valor,

    // ✅ NUEVOS CAMPOS
    consumo_actual,
    consumo_promedio,
    consumo_anteriores,

    unidad,
    observaciones,
    estado,
    id_mipyme,
    created_by
  } = req.body;

  try {
    // ✅ 1. Validación mínima
    if (!tipo) {
      return res.status(400).json({
        error: 'tipo es obligatorio',
      });
    }

    const consumo = fv.prepararConsumo(req.body);
    const costoUnitario = fv.validarNumero(req.body.costo_unitario, 'Tarifa unitaria');
    if (fv.esPendiente({consumo}) && !fv.recurso(tipo)) return res.status(400).json({error:'La factura pendiente aplica a energía o agua.'});
    if (fv.esPendiente({consumo}) && (valor!=null || periodo_inicio || periodo_fin || costoUnitario!=null || consumo.actual!=null || consumo.promedio!=null || consumo.anteriores?.length)) {
      return res.status(400).json({error:'Registre el valor declarado por separado de los datos facturados.'});
    }

    // ✅ 3. Insert
    const result = await pool.query(
      `
      INSERT INTO consumo (
        tipo,
        proveedor,
        periodo_inicio,
        periodo_fin,
        valor,
        consumo,
        unidad,
        observaciones,
        estado,
        id_mipyme,
        created_at,
        updated_at,
        created_by,
        updated_by,
        costo_unitario
      )
      VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
        NOW(),
        NULL,
        $11,
        NULL,
        $12
      )
      RETURNING *, xmin::text AS revision_registro
      `,
      [
        tipo,
        proveedor ?? null,
        periodo_inicio ?? null,
        periodo_fin ?? null,
        valor ?? null,
        consumo ?? null, // ✅ JSON completo
        unidad ?? null,
        observaciones ?? null,
        estado ?? 'activo',
        id_mipyme ?? null,
        created_by ?? null,
        costoUnitario
      ]
    );

    return res.status(201).json({
      message: 'Consumo creado correctamente',
      id_consumo: result.rows[0].id_consumo,
      consumo: result.rows[0],
    });

  } catch (err) {
    if(err.status===400)return res.status(400).json({error:err.message});
    console.error('Error al crear consumo:', err);

    return res.status(500).json({
      error: 'Error interno al crear consumo',
    });
  }
}

async function updateConsumo(req, res) {
  const idConsumo = Number(req.params.id);

  const updated_by = req.user?.id_usuario;

  const {
    tipo,
    proveedor,
    periodo_inicio,
    periodo_fin,
    valor,
    consumo_actual,
    consumo_promedio,
    consumo_anteriores,
    unidad,
    observaciones,
    estado,
  } = req.body;

  const solicitada = req.body?.revision_registro;
  if (solicitada !== undefined && !revisionValida(solicitada)) return revisionInvalida(res);

  try {
    if (Number.isNaN(idConsumo)) {
      return res.status(400).json({
        error: 'El id del consumo debe ser numérico',
      });
    }

    if (!updated_by) {
      return res.status(401).json({
        error: 'Usuario no autenticado',
      });
    }

    const exists = await pool.query(
      `SELECT c.*, c.xmin::text AS revision_registro, EXISTS(SELECT 1 FROM consumo_archivo ca WHERE ca.id_consumo=c.id_consumo) AS tiene_evidencia FROM consumo c WHERE c.id_consumo = $1 AND c.estado IS DISTINCT FROM 'eliminado'`,
      [idConsumo]
    );

    if (exists.rows.length === 0) {
      return res.status(404).json({
        error: 'Consumo no encontrado',
      });
    }

    const revisionActual = exists.rows[0].revision_registro;
    if (!validarRevision(revisionActual, solicitada)) return conflictoRevision(res);

    const fields = [];
    const values = [];
    let index = 1;

    // ✅ NORMALIZADOR (CLAVE 🔥)
    const normalize = (value) => {
      if (typeof value === 'string' && value.trim() === '') {
        return null;
      }
      return value;
    };

    const add = (field, value) => {
      fields.push(`${field} = $${index}`);
      values.push(normalize(value));
      index++;
    };

    // ✅ CAMPOS SIMPLES
    if (tipo !== undefined) add('tipo', tipo);
    if (proveedor !== undefined) add('proveedor', proveedor);
    if (valor !== undefined) add('valor', valor);
    if (periodo_inicio !== undefined) add('periodo_inicio', periodo_inicio);
    if (periodo_fin !== undefined) add('periodo_fin', periodo_fin);
    if (unidad !== undefined) add('unidad', unidad);
    if (observaciones !== undefined) add('observaciones', observaciones);
    if (estado !== undefined) add('estado', estado);

    const previo=exists.rows[0];
    if (Object.hasOwn(req.body,'costo_unitario')) add('costo_unitario',fv.validarNumero(req.body.costo_unitario,'Tarifa unitaria'));
    if (['consumo_actual','consumo_promedio','consumo_anteriores','meses_anteriores','porcentaje_pago','factura_pendiente','valor_mensual_declarado'].some(k=>Object.hasOwn(req.body,k))) {
      const consumoObj=fv.prepararConsumo(req.body,previo.consumo);
      if(fv.esPendiente(previo)&&tipo!==undefined&&fv.recurso(tipo)!==fv.recurso(previo.tipo))return res.status(400).json({error:'No se puede cambiar el servicio de una factura pendiente.'});
      if(fv.esPendiente({consumo:consumoObj})&&!fv.recurso(tipo??previo.tipo))return res.status(400).json({error:'Servicio inválido para factura pendiente.'});
      if(fv.esPendiente({consumo:consumoObj})&&!fv.esPendiente(previo)&&(previo.tiene_evidencia||previo.periodo_fin||previo.valor!=null||previo.consumo?.actual!=null||previo.consumo?.promedio!=null||previo.consumo?.anteriores?.length))return res.status(400).json({error:'No se puede convertir una factura registrada en una declaración.'});
      if(fv.esPendiente(previo)&&!fv.esPendiente({consumo:consumoObj})&&!previo.tiene_evidencia)return res.status(400).json({error:'Adjunte la factura antes de quitar el estado pendiente.'});
      add('consumo',consumoObj);
    }

    // ✅ auditoría
    fields.push('updated_at = NOW()');
    add('updated_by', updated_by);

    if (fields.length === 1) {
      return res.status(400).json({
        error: 'No hay campos para actualizar',
      });
    }

    const result = await pool.query(
      `
      UPDATE consumo
      SET ${fields.join(', ')}
      WHERE id_consumo = $${index} AND xmin::text = $${index+1}
        AND estado IS DISTINCT FROM 'eliminado'
      RETURNING *, xmin::text AS revision_registro
      `,
      [...values, idConsumo, revisionActual]
    );

    if (result.rows.length !== 1) return conflictoRevision(res);

    return res.status(200).json({
      message: 'Consumo actualizado correctamente',
      consumo: result.rows[0],
    });

  } catch (err) {
    if (err?.code === '40001') return conflictoRevision(res);
    if(err.status===400)return res.status(400).json({error:err.message});
    console.error('Error al actualizar consumo:', err);

    return res.status(500).json({
      error: 'Error interno al actualizar consumo',
    });
  }
}

async function getConsumoById(req, res) {
  const idConsumo = Number(req.params.id);

  try {
    // ✅ 1. Validar ID
    if (Number.isNaN(idConsumo)) {
      return res.status(400).json({
        error: 'El id del consumo debe ser numérico',
      });
    }

    // ✅ 2. Consultar
    const result = await pool.query(
      `
      SELECT 
        c.id_consumo,
        c.xmin::text AS revision_registro,
        c.tipo,
        c.proveedor,

        c.periodo_inicio,
        c.periodo_fin,

        c.valor,
        c.costo_unitario,
        c.estado,
        c.consumo,
        c.unidad,
        c.observaciones,
        c.observacion_ia,
        c.created_at,
        c.updated_at,
        c.created_by,
        c.updated_by,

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

      FROM consumo c
      LEFT JOIN consumo_archivo ca
        ON ca.id_consumo = c.id_consumo
      LEFT JOIN archivo ar
        ON ar.id_archivo = ca.id_archivo

      WHERE 
        c.id_consumo = $1
        AND COALESCE(c.estado, 'activo') != 'eliminado' -- ✅ importante

      GROUP BY c.id_consumo, c.xmin::text
      `,
      [idConsumo]
    );

    // ✅ 3. Validar existencia
    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'Consumo no encontrado',
      });
    }

    return res.status(200).json({
      consumo: result.rows[0],
    });

  } catch (err) {
    console.error('Error al obtener consumo:', err);

    return res.status(500).json({
      error: 'Error interno al obtener consumo',
    });
  }
}

async function uploadImagenConsumo(req, res) {
  const {
    id_consumo,
    created_by
  } = req.body;

  try {
    // 1️⃣ Validaciones
    if (!req.file) {
      return res.status(400).json({
        error: 'La imagen es obligatoria',
      });
    }

    if (!id_consumo || !created_by) {
      return res.status(400).json({
        error: 'id_consumo y created_by son obligatorios',
      });
    }

    // 2️⃣ Verificar consumo
    const consumoExists = await pool.query(
      'SELECT id_consumo FROM consumo WHERE id_consumo = $1',
      [id_consumo]
    );

    if (consumoExists.rows.length === 0) {
      return res.status(404).json({
        error: 'consumo no encontrado',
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
      VALUES ($1,$2,$3,$4,$5,'consumo',NOW(),NULL,$6,NULL)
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

    // 5️⃣ Relacionar con consumo
    await pool.query(
      `
      INSERT INTO consumo_archivo (
        id_archivo,
        id_consumo
      )
      VALUES ($1,$2)
      `,
      [
        archivo.id_archivo,
        id_consumo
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

async function uploadDocumentoConsumo(req, res) {

  const {
    id_consumo,
    created_by
  } = req.body;

  try {

    if (!req.file) {
      return res.status(400).json({
        error: 'El documento es obligatorio',
      });
    }

    if (!id_consumo || !created_by) {
      return res.status(400).json({
        error: 'id_consumo y created_by son obligatorios',
      });
    }

    const consumoExists =
      await pool.query(
        `
        SELECT id_consumo
        FROM consumo
        WHERE id_consumo = $1
        `,
        [id_consumo]
      );

    if (
      consumoExists.rows.length === 0
    ) {
      return res.status(404).json({
        error: 'Consumo no encontrado',
      });
    }

    const file = req.file;

    const extension =
      path
        .extname(
          file.originalname
        )
        .replace('.', '')
        .toLowerCase();

    const extensionesPermitidas = [
      'pdf',
      'doc',
      'docx',
      'xls',
      'xlsx',
      'csv'
    ];

    if (
      !extensionesPermitidas.includes(
        extension
      )
    ) {

      return res.status(400).json({
        error:
          'Tipo de documento no permitido',
      });

    }

    const archivoResult =
      await pool.query(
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
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          'documento_consumo',
          NOW(),
          NULL,
          $6,
          NULL
        )
        RETURNING
          id_archivo,
          nombre_original,
          nombre_fisico,
          extension,
          mime,
          ubicacion
        `,
        [
          file.originalname,
          file.filename,
          extension,
          file.mimetype,
          `uploads/${file.filename}`,
          created_by
        ]
      );

    const archivo =
      archivoResult.rows[0];

    await pool.query(
      `
      INSERT INTO consumo_archivo (
        id_archivo,
        id_consumo
      )
      VALUES ($1,$2)
      `,
      [
        archivo.id_archivo,
        id_consumo
      ]
    );

    return res.status(201).json({

      message:
        'Documento subido correctamente',

      archivo,

    });

  } catch (err) {

    console.error(
      'Error al subir documento:',
      err
    );

    return res.status(500).json({
      error:
        'Error interno al subir documento',
    });

  }

}

async function deleteArchivoConsumo(req, res) {

  const { id_archivo } = req.params;

  try {

    if (!id_archivo) {
      return res.status(400).json({
        error: 'id_archivo es obligatorio',
      });
    }

    const archivoResult =
      await pool.query(
        `
        SELECT *
        FROM archivo
        WHERE id_archivo = $1
        `,
        [id_archivo]
      );

    if (
      archivoResult.rows.length === 0
    ) {
      return res.status(404).json({
        error:
          'Archivo no encontrado',
      });
    }

    const archivo =
      archivoResult.rows[0];

    const filePath =
      path.join(
        __dirname,
        '..',
        archivo.ubicacion
      );

    await pool.query(
      `
      DELETE FROM consumo_archivo
      WHERE id_archivo = $1
      `,
      [id_archivo]
    );

    await pool.query(
      `
      DELETE FROM archivo
      WHERE id_archivo = $1
      `,
      [id_archivo]
    );

    if (
      fs.existsSync(filePath)
    ) {
      fs.unlinkSync(filePath);
    }

    return res.status(200).json({
      message:
        'Archivo eliminado correctamente',
    });

  } catch (err) {

    console.error(
      'Error al eliminar archivo:',
      err
    );

    return res.status(500).json({
      error:
        'Error interno al eliminar archivo',
    });

  }

}

async function analizarConsumo(req, res) {
  const idConsumo = Number(req.params.id);
  const solicitada = req.body?.revision_registro;
  if (solicitada !== undefined && !revisionValida(solicitada)) return revisionInvalida(res);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // ✅ 1. Validar ID
    if (Number.isNaN(idConsumo)) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: 'El id del consumo debe ser numérico',
      });
    }

    // ✅ 2. Obtener consumo completo
    const consumoResult = await client.query(
      `
      SELECT 
        c.id_consumo,
        c.xmin::text AS revision_registro,
        c.tipo,
        c.proveedor,
        c.periodo_inicio,
        c.periodo_fin,
        c.valor,
        c.costo_unitario,
        c.consumo,
        c.unidad,
        c.observaciones,
        c.estado,
        c.id_mipyme,
        c.created_at,
        c.updated_at,
        c.created_by,
        c.updated_by,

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

      FROM consumo c
      LEFT JOIN consumo_archivo ca
        ON ca.id_consumo = c.id_consumo
      LEFT JOIN archivo ar
        ON ar.id_archivo = ca.id_archivo

      WHERE 
        c.id_consumo = $1
        AND COALESCE(c.estado, 'activo') != 'eliminado'

      GROUP BY c.id_consumo, c.xmin::text
      `,
      [idConsumo]
    );

    if (consumoResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: 'Consumo no encontrado',
      });
    }

    const consumoActual = consumoResult.rows[0];
    const revisionActual = consumoActual.revision_registro;
    if (!validarRevision(revisionActual, solicitada)) {
      await client.query('ROLLBACK');
      return conflictoRevision(res);
    }

    // ✅ 3. Preparar imágenes para IA
    const archivos =
  consumoActual.imagenes || [];

const imagePaths = archivos
  .filter(img =>
    [
      'jpg',
      'jpeg',
      'png',
      'webp'
    ].includes(
      (img.extension || '')
        .toLowerCase()
    )
  )
  .map(img =>
    path.join(
      __dirname,
      '..',
      img.ubicacion
    )
  );

const documentPaths = archivos
  .filter(img =>
    [
      'pdf',
      'doc',
      'docx',
      'xls',
      'xlsx',
      'csv'
    ].includes(
      (img.extension || '')
        .toLowerCase()
    )
  )
  .map(img =>
    path.join(
      __dirname,
      '..',
      img.ubicacion
    )
  );

    // La IA documental no debe ejecutarse si no recibio ninguna factura.
    if (imagePaths.length === 0 && documentPaths.length === 0) {
      await client.query('ROLLBACK');
      return res.status(422).json({
        error: 'La factura no tiene un adjunto compatible para analizar',
        ai_error: {
          code: 'FVE_IA_FACTURA_SIN_ADJUNTOS',
          message_user: 'Adjunta la factura en PDF o como imagen JPG, PNG o WEBP antes de analizarla.',
        },
      });
    }

    // ✅ 4. IA genérica + configurable por endpoint
    const catalogoPrompts = require('../config/prompts/catalogoPrompts');
    const datosIA = await askAIStructured({
      modelo: "gemini-3.1-flash-lite",
      ...catalogoPrompts.lecturaFactura,
    contextData: {
        tipo: consumoActual.tipo,
        proveedor: consumoActual.proveedor,
        periodo_inicio: consumoActual.periodo_inicio,
        periodo_fin: consumoActual.periodo_fin,
        valor: consumoActual.valor,
        consumo: {
          actual: consumoActual.consumo,
          promedio: null,
          anteriores: [],
        },
        unidad: consumoActual.unidad,
        observaciones: consumoActual.observaciones,
      },
      imagePaths,
      documentPaths
    });

    // ✅ 5. Normalizadores
    const normalizeNumber = fv.numero;
    const normalizeConsumoObject = (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const body={};
      if (fv.numero(value.actual)!==null) body.consumo_actual=fv.numero(value.actual);
      if (fv.numero(value.promedio)!==null) body.consumo_promedio=fv.numero(value.promedio);
      if (Array.isArray(value.anteriores)&&value.anteriores.length) {
        const validos=value.anteriores.map(fv.numero);
        if(validos.every(n=>n!==null)) {
          body.consumo_anteriores=validos;
          // Keep the exact consumption/date association. Never infer missing dates.
          if(Array.isArray(value.meses_anteriores)&&value.meses_anteriores.length===validos.length){
            const meses=value.meses_anteriores.map(m=>typeof m==='string'&&/^\d{4}-(0[1-9]|1[0-2])$/.test(m)&&!m.startsWith('0000')?m:null);
            const conocidos=meses.map((mes,i)=>({mes,consumo:validos[i]})).filter(p=>p.mes!==null);
            // Sort explicit month/consumption pairs together. Unknown dates keep their
            // original positions and values; duplicate dates remain ambiguous.
            if(new Set(conocidos.map(p=>p.mes)).size===conocidos.length){
              conocidos.sort((a,b)=>a.mes<b.mes?-1:a.mes>b.mes?1:0);
              let j=0;
              const ordenados=meses.map((mes,i)=>mes===null?{mes:null,consumo:validos[i]}:conocidos[j++]);
              body.meses_anteriores=ordenados.map(p=>p.mes);
              body.consumo_anteriores=ordenados.map(p=>p.consumo);
            }
          }
        }
      }
      return fv.prepararConsumo(body,consumoActual.consumo);
    };

    const normalizeString = (value) => {
      if (value === null || value === undefined) return null;
      const trimmed = String(value).trim();
      return trimmed === '' ? null : trimmed;
    };

    const tipoExtraido=normalizeString(datosIA.tipo);
    if(fv.esPendiente(consumoActual)&&tipoExtraido&&fv.recurso(tipoExtraido)!==fv.recurso(consumoActual.tipo)){
      await client.query('ROLLBACK');
      return res.status(422).json({error:'El documento corresponde a otro servicio',ai_error:{message_user:'La factura adjunta no corresponde al servicio pendiente.'}});
    }

    // Formateo COP posterior al resultado IA. No modifica prompts de Gemini.
    const montoNormalizado = normalizarImporteCOP(datosIA.valor);
    if (datosIA.valor !== null && datosIA.valor !== undefined &&
        datosIA.valor !== '' && montoNormalizado === null) {
      await client.query('ROLLBACK');
      return res.status(422).json({
        error: 'El monto de la factura no tiene un formato confiable',
        ai_error: {
          code: 'FVE_COP_IMPORTE_INVALIDO',
          message_user: 'La IA devolvio un valor monetario ambiguo. Revisa el importe de la factura y registra el valor manualmente; no se modifico el consumo.',
        },
      });
    }

    // ✅ 6. Mezclar IA + valores actuales
    const consumoNormalizado = normalizeConsumoObject(datosIA.consumo) ?? consumoActual.consumo;
    const finalData = {
        tipo:
            fv.esPendiente(consumoActual) ? consumoActual.tipo : (tipoExtraido ?? consumoActual.tipo ?? null),
        proveedor:
            normalizeString(datosIA.proveedor) ?? consumoActual.proveedor ?? null,

        periodo_inicio:
            normalizeString(datosIA.periodo_inicio) ??
            consumoActual.periodo_inicio ??
            null,

        periodo_fin:
            normalizeString(datosIA.periodo_fin) ??
            consumoActual.periodo_fin ??
            null,

        valor: montoNormalizado ?? consumoActual.valor ?? null,

        consumo: {
            ...(consumoNormalizado && typeof consumoNormalizado === 'object' && !Array.isArray(consumoNormalizado) ? consumoNormalizado : {}),
            version_prompt_lectura_factura: catalogoPrompts.versiones.lecturaFactura,
        },

        unidad: normalizeString(datosIA.unidad) ?? consumoActual.unidad ?? null,

        observacion_ia:
            normalizeString(datosIA.observacion_ia) ??
            null,
        
        costo_unitario:
            normalizeNumber(datosIA.costo_unitario) ??
            consumoActual.costo_unitario ??
            null,
      };

    // ✅ 7. Actualizar consumo
    const updateResult = await client.query(
      `
      UPDATE consumo
      SET
        tipo = $1,
        proveedor = $2,
        periodo_inicio = $3,
        periodo_fin = $4,
        valor = $5,
        consumo = $6,
        unidad = $7,
        observacion_ia = $8,
        costo_unitario = $9,
        updated_at = NOW()
      WHERE id_consumo = $10 AND xmin::text = $11
        AND estado IS DISTINCT FROM 'eliminado'
      RETURNING *, xmin::text AS revision_registro
      `,
      [
        finalData.tipo,
        finalData.proveedor,
        finalData.periodo_inicio,
        finalData.periodo_fin,
        finalData.valor,
        finalData.consumo,
        finalData.unidad,
        finalData.observacion_ia,
        finalData.costo_unitario,
        idConsumo, revisionActual,
      ]
    );

    if (updateResult.rows.length !== 1) {
      await client.query('ROLLBACK');
      return conflictoRevision(res);
    }
    await client.query('COMMIT');

    return res.status(200).json({
      message: 'Consumo analizado y actualizado correctamente',
      consumo: updateResult.rows[0],
      analisis: finalData,
      imagenes_enviadas: imagePaths.length,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (err?.code === '40001') return conflictoRevision(res);
    console.error('Error analizando consumo:', err);

    if (String(err?.code || '').startsWith('FVE_IA_DOCUMENT_')) {
      return res.status(422).json({
        error: 'No se pudo leer el documento adjunto',
        ai_error: {
          code: err.code,
          message_user: err.messageUser || 'El PDF no pudo procesarse. Revisa el archivo adjunto.',
        },
      });
    }

    return res.status(500).json({
      error: err.message || 'Error interno al analizar consumo',
    });
  } finally {
    client.release();
  }
}

async function deleteConsumo(req, res) {
  const idConsumo = Number(req.params.id);

  // ✅ USAR TOKEN
  const updated_by = req.user?.id_usuario;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    if (Number.isNaN(idConsumo)) {
      return res.status(400).json({
        error: 'El id del consumo debe ser numérico',
      });
    }

    // ✅ VALIDAR usuario
    if (!updated_by) {
      return res.status(401).json({
        error: 'Usuario no autenticado',
      });
    }

    const consumoResult = await client.query(
      `SELECT id_consumo FROM consumo WHERE id_consumo = $1`,
      [idConsumo]
    );

    if (consumoResult.rows.length === 0) {
      return res.status(404).json({
        error: 'Consumo no encontrado',
      });
    }

    // ✅ resto igual...

    const updated = await client.query(
      `
      UPDATE consumo
      SET estado = 'eliminado',
          updated_at = NOW(),
          updated_by = $1
      WHERE id_consumo = $2
      RETURNING *
      `,
      [updated_by, idConsumo]
    );

    await client.query('COMMIT');

    return res.status(200).json({
      message: 'Consumo eliminado correctamente',
      consumo: updated.rows[0],
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error eliminando consumo:', err);

    return res.status(500).json({
      error: 'Error interno al eliminar consumo',
    });
  } finally {
    client.release();
  }
}


module.exports = {
  createConsumo,
  updateConsumo,
  getConsumoById,
  uploadImagenConsumo,
  uploadDocumentoConsumo,
  deleteArchivoConsumo,
  analizarConsumo,
  deleteConsumo,
};
