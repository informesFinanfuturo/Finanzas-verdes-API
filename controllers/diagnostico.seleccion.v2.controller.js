'use strict';
const pool = require('../db');
const { accesoMipyme } = require('../services/accesoMipyme');
const v = require('../services/fveSeleccionValidaciones');

function crearGuardado({ db=pool, acceso=accesoMipyme }={}) {
  return async function guardarSeleccionActivosV2(req,res) {
    const idDiagnostico = v.id(req.params.idDiagnostico);
    const usuario = v.id(req.user?.id_usuario);
    if (!usuario) return res.status(401).json({error:'Usuario no autenticado'});
    if (!idDiagnostico) return res.status(400).json({error:'Diagnostico invalido'});
    let ids, alternativas, resumen;
    try {
      ids = v.validarIds(req.body?.activos_seleccionados);
      alternativas = v.validarAlternativas(req.body?.alternativas_seleccionadas, ids);
      resumen = v.validarResumen(req.body?.resumen_seleccionado);
    } catch (e) { return res.status(400).json({error:e.message}); }
    let client;
    try {
      client = await db.connect();
      await client.query('BEGIN');
      const r = await client.query(`SELECT id_mipyme, metricas, estado FROM public.diagnostico
        WHERE id_diagnostico=$1 FOR UPDATE`,[idDiagnostico]);
      if (!r.rowCount || r.rows[0].estado === 'eliminado') {
        await client.query('ROLLBACK'); return res.status(404).json({error:'Diagnostico no encontrado'});
      }
      const d = r.rows[0];
      if (!await acceso(client,d.id_mipyme,usuario)) {
        await client.query('ROLLBACK'); return res.status(403).json({error:'Sin acceso a este diagnostico'});
      }
      const permitidos = new Set(v.lista(d.metricas?.activos).map(a=>v.id(a?.id_activo)));
      if (ids.some(a=>!permitidos.has(a))) {
        await client.query('ROLLBACK'); return res.status(422).json({error:'La seleccion incluye activos fuera de este diagnostico'});
      }
      const activos = await client.query(`SELECT id_activo,nombre,tipo,datos,(SELECT c.datos_tecnicos FROM public.fve_activo_caracterizacion c WHERE c.id_activo=activo.id_activo AND c.codigo_taxonomia='NEVERAS_REFRIGERACION') AS datos_tecnicos FROM public.activo
        WHERE id_mipyme=$1 AND id_activo=ANY($2::int[]) AND estado IS DISTINCT FROM 'eliminado'`, [d.id_mipyme,ids]);
      if (activos.rowCount !== ids.length) {
        await client.query('ROLLBACK'); return res.status(422).json({error:'Un activo no pertenece a la empresa o ya no esta disponible'});
      }
      const items = await client.query(`SELECT i.id_item,i.nombre,i.tipo_item,i.disponible,i.estado,i.precio_base,i.especificaciones,i.id_proveedor,i.descripcion,i.url_origen,
        p.estado AS estado_proveedor,p.razon_social AS nombre_proveedor FROM public.item_catalogo i
        JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor
        WHERE i.id_item=ANY($1::int[])`,[alternativas.map(x=>x.id_item)]);
      const productos = new Map(items.rows.map(x=>[Number(x.id_item),x]));
      const porActivo = new Map(activos.rows.map(x=>[Number(x.id_activo),x]));
      for (const a of alternativas) {
        const item = productos.get(a.id_item);
        if (!item || !item.disponible || item.estado!=='activo' || item.estado_proveedor!=='activo' ||
          !v.verificarCompatibilidad(porActivo.get(a.id_activo),item)) {
          await client.query('ROLLBACK'); return res.status(422).json({error:'La alternativa no esta disponible o no es compatible con el activo '+a.id_activo});
        }
      }
      let historialV3 = null, beneficiosV3 = null, controlRA05 = null, referenciasFacturas = null;
      if (d.metricas?.version_motor_diagnostico === 'HORECA-V3-2026-11-19') {
        const motor = require('../services/diagnosticoEvaluacionV3');
        // Explicit save recalculates a selected scenario; previous snapshots remain intact.
        const contexto = await motor.cargarContexto(client,d.id_mipyme,ids,d.metricas.referencias_facturas_v3?.ids_facturas??null);
        alternativas = alternativas.map(a=>{
          const item=productos.get(a.id_item);
          return {...a,nombre:item.nombre,tipo_item:item.tipo_item,precio_base:item.precio_base,
            proveedor:{id_proveedor:item.id_proveedor,nombre:item.nombre_proveedor},
            cantidad_activo:contexto.activos.get(a.id_activo)?.cantidad,
            ...motor.evaluarProducto(contexto,a.id_activo,item)};
        });
        if (d.metricas.version_cobertura_diagnostico) {
          if(alternativas.some(a=>a.evaluacion_v3?.estado!=='elegible')) {
            await client.query('ROLLBACK');
            return res.status(422).json({error:'La propuesta solo puede incluir tecnologías elegibles. Revisa los equipos pendientes o que no cumplen.'});
          }
          beneficiosV3=motor.beneficiosDeterministas({...d.metricas,alternativas_seleccionadas:alternativas});
        }
        resumen = motor.resumenV3(alternativas);
        const {facturas: _filas,...referencias}=contexto.contextoFacturas;
        referenciasFacturas=referencias;
        controlRA05=motor.controlRA05(alternativas,referenciasFacturas);
        const anterior = Array.isArray(d.metricas.evaluaciones_v3_historial)?d.metricas.evaluaciones_v3_historial:[];
        historialV3 = [...anterior,{fecha:new Date().toISOString(),usuario,evaluaciones:alternativas.map(a=>a.snapshot_v3),control_ra05:controlRA05,referencias_facturas_v3:referenciasFacturas}];
      }
      const guardar = await client.query(`UPDATE public.diagnostico SET
        metricas=(COALESCE(metricas::jsonb,'{}'::jsonb) || jsonb_build_object(
          'activos_seleccionados',$2::jsonb,'alternativas_seleccionadas',$3::jsonb,
          'resumen_seleccionado',$4::jsonb) || CASE WHEN $6::jsonb IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('evaluaciones_v3_historial',$6::jsonb) END || CASE WHEN $8::jsonb IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('control_ra05',$8::jsonb,'referencias_facturas_v3',$9::jsonb) END)::json,
        beneficios=COALESCE($7::json,beneficios),updated_at=now(),updated_by=$5
        WHERE id_diagnostico=$1 RETURNING *`,[
          idDiagnostico,JSON.stringify(ids),JSON.stringify(alternativas),JSON.stringify(resumen),usuario,historialV3===null?null:JSON.stringify(historialV3),beneficiosV3===null?null:JSON.stringify(beneficiosV3),controlRA05===null?null:JSON.stringify(controlRA05),referenciasFacturas===null?null:JSON.stringify(referenciasFacturas)]);
      await client.query('COMMIT');
      return res.json({diagnostico:guardar.rows[0],message:'Seleccion guardada correctamente'});
    } catch(e) {
      if(client) { try {await client.query('ROLLBACK');} catch (_){} }
      console.error('Guardar seleccion diagnostico FVE:',e);
      return res.status(500).json({error:'No se pudo guardar la seleccion'});
    } finally {if(client) client.release();}
  };
}
module.exports = {crearGuardado,guardarSeleccionActivosV2:crearGuardado()};
