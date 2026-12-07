const jwt = require('jsonwebtoken');
const pool = require('../db');
const path = require('path');
const fs = require('fs');
const {revisionValida,validarRevision,revisionInvalida,conflictoRevision}=require('../services/revisionRegistro');

async function createPlanTrabajo(req, res) {
  const {
    nombre_plan_trabajo,
    descripcion,
    fecha_fin,
    id_mipyme,
    estado,
    created_by,
    tareas = [], // ✅ lista de maps
  } = req.body;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // ✅ 1. Validaciones base
    if (!nombre_plan_trabajo || !id_mipyme || !created_by) {
      return res.status(400).json({
        error: 'nombre_plan_trabajo, id_mipyme y created_by son obligatorios',
      });
    }

    if (!Array.isArray(tareas)) {
      return res.status(400).json({
        error: 'tareas debe ser una lista',
      });
    }

    // ✅ 2. Verificar que exista la mipyme
    const mipymeExists = await client.query(
      `SELECT id_mipyme FROM mipyme WHERE id_mipyme = $1`,
      [id_mipyme]
    );

    if (mipymeExists.rows.length === 0) {
      return res.status(404).json({
        error: 'Mipyme no encontrada',
      });
    }

    // ✅ 3. Crear plan_trabajo
    const planResult = await client.query(
      `
      INSERT INTO plan_trabajo (
        nombre_plan_trabajo,
        descripcion,
        fecha_fin,
        id_mipyme,
        estado,
        created_at,
        updated_at,
        created_by,
        updated_by
      )
      VALUES ($1, $2, $3, $4, $5, NOW(), NULL, $6, NULL)
      RETURNING *
      `,
      [
        nombre_plan_trabajo.trim(),
        descripcion ?? null,
        fecha_fin ?? null,
        id_mipyme,
        estado ?? 'pendiente',
        created_by
      ]
    );

    const plan = planResult.rows[0];
    const tareasCreadas = [];

    // ✅ 4. Crear tareas
    for (const tarea of tareas) {
      if (!tarea.nombre_tarea) {
        throw new Error('Cada tarea debe tener nombre_tarea');
      }

      const tareaResult = await client.query(
        `
        INSERT INTO tarea (
          nombre_tarea,
          descripcion,
          fecha_fin,
          estado,
          id_plan_trabajo,
          created_at,
          updated_at,
          created_by
        )
        VALUES (
          $1,
          $2,
          $3,
          $4,
          $5,
          NOW(),
          NULL,
          $6
        )
        RETURNING *
        `,
        [
          tarea.nombre_tarea.trim(),
          tarea.descripcion ?? null,
          tarea.fecha_fin ?? null,
          tarea.estado ?? 'pendiente',
          plan.id_plan_trabajo,
          created_by
        ]
      );

      tareasCreadas.push(tareaResult.rows[0]);
    }

    await client.query('COMMIT');

    return res.status(201).json({
      message: 'Plan de trabajo y tareas creados correctamente',
      plan_trabajo: plan,
      tareas: tareasCreadas,
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error al crear plan de trabajo con tareas:', err);

    return res.status(500).json({
      error: err.message || 'Error interno al crear plan de trabajo',
    });
  } finally {
    client.release();
  }
}

async function getPlanesTrabajo(req, res) {
  const idMipyme = Number(req.params.id);

  try {
    if (Number.isNaN(idMipyme)) {
      return res.status(400).json({
        error: 'El id_mipyme debe ser numérico',
      });
    }

    const result = await pool.query(
      `
      SELECT
        pt.id_plan_trabajo,
        pt.xmin::text AS revision_registro,
        pt.nombre_plan_trabajo,
        pt.fecha_fin,
        pt.descripcion,
        pt.estado,
        pt.created_at,

        -- TAREAS
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id_tarea', t.id_tarea,
              'nombre_tarea', t.nombre_tarea,
              'descripcion', t.descripcion,
              'fecha_fin', t.fecha_fin,
              'estado', t.estado
            )
          ) FILTER (WHERE t.id_tarea IS NOT NULL),
          '[]'
        ) AS tareas,

        -- MÉTRICAS
        COUNT(t.id_tarea) AS total_tareas,

        COUNT(*) FILTER (WHERE t.estado = 'completada') AS tareas_completadas,

        CASE 
          WHEN COUNT(t.id_tarea) = 0 THEN 0
          ELSE ROUND(
            (COUNT(*) FILTER (WHERE t.estado = 'completada')::decimal
            / COUNT(t.id_tarea)::decimal) * 100
          )
        END AS porcentaje_completado

      FROM plan_trabajo pt

      LEFT JOIN tarea t
        ON t.id_plan_trabajo = pt.id_plan_trabajo

      WHERE pt.id_mipyme = $1

      GROUP BY pt.id_plan_trabajo, pt.xmin::text
      ORDER BY pt.created_at DESC
      `,
      [idMipyme]
    );

    return res.status(200).json({
      planes_trabajo: result.rows,
    });

  } catch (err) {
    console.error('Error al obtener planes de trabajo:', err);

    return res.status(500).json({
      error: 'Error interno al obtener planes de trabajo',
    });
  }
}

// Plan and task writers acquire the parent row first, in the same order.
// A task toggle advances the parent revision in the same transaction.
async function lockPlan(client, id) {
  const {rows:[plan]} = await client.query(`SELECT id_plan_trabajo,id_mipyme,xmin::text AS revision_registro
    FROM plan_trabajo WHERE id_plan_trabajo=$1 FOR UPDATE`, [id]);
  return plan;
}
async function abortPlan(client, response) {
  await client.query('ROLLBACK');
  return response();
}
function planConflict(err) { return ['55P03','40001','40P01'].includes(err?.code); }
async function updatePlanTrabajo(req, res) {
  const id = Number(req.params.id);
  const {nombre_plan_trabajo,descripcion,fecha_fin,estado,updated_by,tareas,revision_registro} = req.body;
  if (!Number.isSafeInteger(id) || id<=0 || !updated_by || !Array.isArray(tareas)) {
    return res.status(400).json({error:'Datos del plan de trabajo inválidos.'});
  }
  if (revision_registro!==undefined && !revisionValida(revision_registro)) return revisionInvalida(res);
  const ids=new Set();
  for (const t of tareas) {
    if (!t || typeof t.nombre_tarea!=='string' || !t.nombre_tarea.trim()) return res.status(400).json({error:'Cada tarea debe tener nombre_tarea'});
    if (t.id_tarea!=null) {
      const n=Number(t.id_tarea);
      if (!Number.isSafeInteger(n)||n<=0||ids.has(n)) return res.status(400).json({error:'Identificador de tarea inválido o repetido.'});
      ids.add(n);
    }
  }
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    const plan=await lockPlan(client,id);
    if (!plan) return await abortPlan(client,()=>res.status(404).json({error:'Plan de trabajo no encontrado'}));
    if (!validarRevision(plan.revision_registro,revision_registro)) return await abortPlan(client,()=>conflictoRevision(res));
    const {rows:actuales}=await client.query(`SELECT id_tarea FROM tarea WHERE id_plan_trabajo=$1 FOR UPDATE`,[id]);
    const actualesIds=new Set(actuales.map(t=>Number(t.id_tarea)));
    if ([...ids].some(n=>!actualesIds.has(n))) return await abortPlan(client,()=>conflictoRevision(res));
    const retirar=[...actualesIds].filter(n=>!ids.has(n));
    // Older clients cannot prove which omitted tasks they intended to remove.
    if (retirar.length && revision_registro===undefined) return await abortPlan(client,()=>conflictoRevision(res));
    const {rows:[actualizado]}=await client.query(`UPDATE plan_trabajo SET
      nombre_plan_trabajo=COALESCE($1,nombre_plan_trabajo),descripcion=$2,fecha_fin=$3,
      estado=COALESCE($4,estado),updated_at=NOW(),updated_by=$5
      WHERE id_plan_trabajo=$6 AND xmin::text=$7 RETURNING *,xmin::text AS revision_registro`,
      [nombre_plan_trabajo??null,descripcion??null,fecha_fin??null,estado??null,updated_by,id,plan.revision_registro]);
    if (!actualizado) return await abortPlan(client,()=>conflictoRevision(res));
    const creadas=[],actualizadas=[],eliminadas=[];
    for (const t of tareas) {
      if (t.id_tarea!=null) {
        const {rows:[row]}=await client.query(`UPDATE tarea SET nombre_tarea=$1,descripcion=$2,fecha_fin=$3,estado=$4,updated_at=NOW()
          WHERE id_tarea=$5 AND id_plan_trabajo=$6 RETURNING *`,
          [t.nombre_tarea.trim(),t.descripcion??null,t.fecha_fin??null,t.estado??'pendiente',Number(t.id_tarea),id]);
        if (!row) throw Error('Tarea no disponible durante la edición');
        actualizadas.push(row);
      } else {
        const {rows:[row]}=await client.query(`INSERT INTO tarea (nombre_tarea,descripcion,fecha_fin,estado,id_plan_trabajo,created_at,updated_at,created_by)
          VALUES ($1,$2,$3,$4,$5,NOW(),NULL,$6) RETURNING *`,
          [t.nombre_tarea.trim(),t.descripcion??null,t.fecha_fin??null,t.estado??'pendiente',id,updated_by]);
        creadas.push(row);
      }
    }
    if (retirar.length) {
      const {rows}=await client.query(`DELETE FROM tarea WHERE id_plan_trabajo=$1 AND id_tarea=ANY($2::int[]) RETURNING *`,[id,retirar]);
      eliminadas.push(...rows);
    }
    await client.query('COMMIT');
    return res.status(200).json({message:'Plan de trabajo actualizado correctamente',plan_trabajo:actualizado,
      tareas_creadas:creadas,tareas_actualizadas:actualizadas,tareas_eliminadas:eliminadas});
  } catch(err) {
    await client.query('ROLLBACK').catch(()=>{});
    if (planConflict(err)) return conflictoRevision(res);
    console.error('Error al actualizar plan de trabajo:',err?.code||err?.name);
    return res.status(500).json({error:'Error interno al actualizar plan de trabajo'});
  } finally { client.release(); }
}

async function toggleEstadoTarea(req,res) {
  const id=Number(req.params.idTarea);
  const {updated_by,revision_registro}=req.body;
  if (!Number.isSafeInteger(id)||id<=0||!updated_by) return res.status(400).json({error:'Datos de la tarea inválidos.'});
  if (revision_registro!==undefined&&!revisionValida(revision_registro)) return revisionInvalida(res);
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    const {rows:[ref]}=await client.query(`SELECT id_plan_trabajo FROM tarea WHERE id_tarea=$1`,[id]);
    if (!ref) return await abortPlan(client,()=>res.status(404).json({error:'Tarea no encontrada'}));
    const plan=await lockPlan(client,ref.id_plan_trabajo);
    if (!plan) return await abortPlan(client,()=>res.status(404).json({error:'Plan de trabajo no encontrado'}));
    if (!validarRevision(plan.revision_registro,revision_registro)) return await abortPlan(client,()=>conflictoRevision(res));
    const {rows:[tarea]}=await client.query(`SELECT id_tarea,estado FROM tarea WHERE id_tarea=$1 AND id_plan_trabajo=$2 FOR UPDATE`,[id,ref.id_plan_trabajo]);
    if (!tarea) return await abortPlan(client,()=>conflictoRevision(res));
    const nuevoEstado=tarea.estado==='completada'?'pendiente':'completada';
    const {rows:[updated]}=await client.query(`UPDATE tarea SET estado=$1,updated_at=NOW(),updated_by=$2
      WHERE id_tarea=$3 AND id_plan_trabajo=$4 RETURNING id_tarea`,[nuevoEstado,updated_by,id,ref.id_plan_trabajo]);
    if (!updated) return await abortPlan(client,()=>conflictoRevision(res));
    const {rows:[parent]}=await client.query(`UPDATE plan_trabajo SET updated_at=NOW(),updated_by=$1
      WHERE id_plan_trabajo=$2 AND xmin::text=$3 RETURNING xmin::text AS revision_registro`,[updated_by,ref.id_plan_trabajo,plan.revision_registro]);
    if (!parent) return await abortPlan(client,()=>conflictoRevision(res));
    const {rows:[full]}=await client.query(`
      SELECT
        pt.id_plan_trabajo,
        pt.xmin::text AS revision_registro,
        pt.nombre_plan_trabajo,
        pt.fecha_fin,
        pt.descripcion,
        pt.estado,
        pt.created_at,

        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id_tarea', t.id_tarea,
              'nombre_tarea', t.nombre_tarea,
              'fecha_fin', t.fecha_fin,
              'descripcion', t.descripcion,
              'estado', t.estado
            )
          ) FILTER (WHERE t.id_tarea IS NOT NULL),
          '[]'
        ) AS tareas,

        COUNT(t.id_tarea) AS total_tareas,

        COUNT(*) FILTER (WHERE t.estado = 'completada') AS tareas_completadas,

        CASE 
          WHEN COUNT(t.id_tarea) = 0 THEN 0
          ELSE ROUND(
            (COUNT(*) FILTER (WHERE t.estado = 'completada')::decimal
            / COUNT(t.id_tarea)::decimal) * 100
          )
        END AS porcentaje_completado

      FROM plan_trabajo pt
      LEFT JOIN tarea t
        ON t.id_plan_trabajo = pt.id_plan_trabajo

      WHERE pt.id_plan_trabajo = $1

      GROUP BY pt.id_plan_trabajo, pt.xmin::text
      `,[ref.id_plan_trabajo]);
    if (!full) throw Error('Plan no disponible después de la actualización');
    await client.query('COMMIT');
    return res.status(200).json({message:`Tarea marcada como ${nuevoEstado}`,plan_trabajo:full});
  } catch(err) {
    await client.query('ROLLBACK').catch(()=>{});
    if (planConflict(err)) return conflictoRevision(res);
    console.error('Error toggleEstadoTarea:',err?.code||err?.name);
    return res.status(500).json({error:'Error interno al cambiar estado de tarea'});
  } finally { client.release(); }
}

async function getMisPlanesTrabajo(req, res) {
  const idUsuario = req.user?.id_usuario;

  try {
    // ✅ validar usuario
    if (!idUsuario) {
      return res.status(401).json({
        error: 'Usuario no autenticado',
      });
    }

    // ✅ obtener las mipymes del usuario
    const mipymeResult = await pool.query(
      `
      SELECT id_mipyme
      FROM mipyme_usuario
      WHERE id_usuario = $1
      `,
      [idUsuario]
    );

    if (mipymeResult.rows.length === 0) {
      return res.status(404).json({
        error: 'El usuario no tiene mipymes asociadas',
      });
    }

    const idsMipyme = mipymeResult.rows.map(m => m.id_mipyme);

    // ✅ obtener planes con EXACTAMENTE la misma estructura
    const result = await pool.query(
      `
      SELECT
        pt.id_plan_trabajo,
        pt.xmin::text AS revision_registro,
        pt.nombre_plan_trabajo,
        pt.fecha_fin,
        pt.descripcion,
        pt.estado,
        pt.created_at,

        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'id_tarea', t.id_tarea,
              'nombre_tarea', t.nombre_tarea,
              'descripcion', t.descripcion,
              'fecha_fin', t.fecha_fin,
              'estado', t.estado
            )
          ) FILTER (WHERE t.id_tarea IS NOT NULL),
          '[]'
        ) AS tareas,

        COUNT(t.id_tarea) AS total_tareas,

        COUNT(*) FILTER (WHERE t.estado = 'completada') AS tareas_completadas,

        CASE 
          WHEN COUNT(t.id_tarea) = 0 THEN 0
          ELSE ROUND(
            (COUNT(*) FILTER (WHERE t.estado = 'completada')::decimal
            / COUNT(t.id_tarea)::decimal) * 100
          )
        END AS porcentaje_completado

      FROM plan_trabajo pt

      LEFT JOIN tarea t
        ON t.id_plan_trabajo = pt.id_plan_trabajo

      WHERE pt.id_mipyme = ANY($1)

      GROUP BY pt.id_plan_trabajo, pt.xmin::text
      ORDER BY pt.created_at DESC
      `,
      [idsMipyme]
    );

    return res.status(200).json({
      planes_trabajo: result.rows,
    });

  } catch (err) {
    console.error('Error getMisPlanesTrabajo:', err);

    return res.status(500).json({
      error: 'Error interno al obtener planes de trabajo',
    });
  }
}


module.exports = {
  createPlanTrabajo,
  getPlanesTrabajo,
  updatePlanTrabajo,
  toggleEstadoTarea,
  getMisPlanesTrabajo,
};
