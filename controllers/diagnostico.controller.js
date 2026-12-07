const pool = require('../db');
const { askAIStructured, AIServiceError } = require('../services/iaService');
const { corregirMetricasNoVerificables } = require('../services/diagnosticoMetricasConservadoras');


async function generarYSyncDiagnosticos(req, res) {
  const {
    id_mipyme,
    empresa = null,
    activos = [],
    facturas = [],
  } = req.body;

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    if (!id_mipyme) {
      return res.status(400).json({
        error: 'id_mipyme es obligatorio',
      });
    }

    if (!req.user?.id_usuario) {
      return res.status(401).json({
        error: 'Usuario no autenticado',
      });
    }

    const mipymeExists = await client.query(
      `SELECT id_mipyme FROM mipyme WHERE id_mipyme = $1`,
      [id_mipyme]
    );

    if (mipymeExists.rows.length === 0) {
      return res.status(404).json({
        error: 'Mipyme no encontrada',
      });
    }

    // Identidad de activos verificada contra el inventario de ESTA empresa,
    // antes de enviar datos al modelo de IA.
    const { accesoMipyme } = require('../services/accesoMipyme');
    if (!await accesoMipyme(client,id_mipyme,req.user.id_usuario)) {
      await client.query('ROLLBACK');
      return res.status(403).json({error:'Sin acceso a la empresa'});
    }
    if (!Array.isArray(activos) || activos.length > 100) {
      await client.query('ROLLBACK');
      return res.status(400).json({error:'La lista de activos no es valida.'});
    }
    const idsRecibidos = activos.map(a => Number(a?.id_activo));
    if (idsRecibidos.some(n => !Number.isSafeInteger(n) || n <= 0)
       || new Set(idsRecibidos).size !== idsRecibidos.length) {
      await client.query('ROLLBACK');
      return res.status(422).json({error:'Hay activos sin identificador valido o duplicados. Actualiza el inventario antes de generar el diagnostico.'});
    }
    const verificados = await client.query(`SELECT id_activo,nombre,tipo,marca,modelo,cantidad,descripcion,datos,
      (SELECT c.datos_tecnicos FROM public.fve_activo_caracterizacion c WHERE c.id_activo=a.id_activo AND c.codigo_taxonomia='NEVERAS_REFRIGERACION') AS datos_tecnicos
      FROM public.activo a WHERE a.id_mipyme=$1
      AND estado IS DISTINCT FROM 'eliminado' ORDER BY id_activo`,[id_mipyme]);
    if (verificados.rowCount > 100) {
      await client.query('ROLLBACK');
      return res.status(422).json({error:'El inventario supera el máximo actual de 100 activos por diagnóstico.'});
    }
    if (idsRecibidos.some(id=>!verificados.rows.some(a=>Number(a.id_activo)===id))) {
      await client.query('ROLLBACK');
      return res.status(422).json({error:'Un activo no pertenece al inventario vigente de esta empresa. Actualiza la vista antes de generar el diagnostico.'});
    }
    const recibidos = new Map(activos.map(a=>[Number(a.id_activo),a]));
    const referenciasIA = new Map(verificados.rows.map(a=>[Number(a.id_activo),a.datos?.fve_estimaciones_ia || null]));
    const activosVerificados = verificados.rows.map(a=>({...recibidos.get(Number(a.id_activo)),...a,id_activo:Number(a.id_activo)}));

    // ✅ catálogo filtrado
    const catalogo = await obtenerCatalogoRelevante(client, activosVerificados);

    console.log(
      "Productos enviados IA:",
      catalogo.length
    );

    if (catalogo.length > 0) {

      console.log(
        JSON.stringify(
          catalogo[0],
          null,
          2
        )
      );

    }

    const motor = require('../services/diagnosticoEvaluacionV3');
    const fvConsumos = require('../services/fveConsumosV3');
    const idsFacturas = Array.isArray(facturas)?[...new Set(facturas.map(f=>Number(f?.id_consumo)).filter(n=>Number.isSafeInteger(n)&&n>0))]:[];
    const contextoV3 = await motor.cargarContexto(client,id_mipyme,activosVerificados.map(a=>a.id_activo),idsFacturas);
    const facturasVerificadas=contextoV3.contextoFacturas.facturas;
    const costoUnitarioEnergia=contextoV3.tarifas.energia?.valor??null;
    const costoUnitarioAgua=contextoV3.tarifas.agua?.valor??null;

    const contextoIA = {
      empresa,
      activos: activosVerificados.map(({datos_tecnicos: _internos, ...a})=>a),
      facturas:facturasVerificadas.filter(f=>!fvConsumos.esPendiente(f)),
      catalogo,
      costo_unitario_energia: costoUnitarioEnergia,
      costo_unitario_agua: costoUnitarioAgua,
    };

    const diagnosticoIA = await generarDiagnosticoConIA(contextoIA);
    const { vincularActivosIA } = require('../services/diagnosticoCoberturaV3');
    diagnosticoIA.metricas = {...diagnosticoIA.metricas,
      activos: vincularActivosIA(diagnosticoIA.metricas?.activos, activosVerificados)};
    // FVE_ALTERNATIVA_TRAZABLE_V1: conservar evidencia exacta del catalogo en metricas JSON.
    // No alterar prompts, ni interpretar sugerencias como eleccion del asesor.
    diagnosticoIA.metricas = {
      ...(diagnosticoIA.metricas || {}),
      evidencia_catalogo: Array.isArray(diagnosticoIA.evidencia_catalogo)
        ? diagnosticoIA.evidencia_catalogo : [],
    };
    // Escenarios hipoteticos por IA, separados de indicadores verificados.
    const { escenarioEstimado } = require('../services/fveEstimacionesIA');
    const refsPorActivo = new Map(activosVerificados.map(a => [Number(a.id_activo),
      referenciasIA.get(Number(a.id_activo))]));
    for (const a of (diagnosticoIA.metricas.activos || [])) {
      if (!a || !a.metricas || !Number.isSafeInteger(Number(a.id_activo))) continue;
      const ref = refsPorActivo.get(Number(a.id_activo));
      if (ref?.campos && Object.keys(ref.campos).length) {
        a.metricas.fve_referencias_tecnicas_ia = ref.campos;
      }
      const escenario = escenarioEstimado(a, ref, costoUnitarioEnergia);
      if (escenario) a.metricas.fve_escenario_estimado = escenario;
    }
    diagnosticoIA.metricas.contiene_estimaciones_ia =
      (diagnosticoIA.metricas.activos || []).some(a =>
        Boolean(a.metricas?.fve_escenario_estimado) ||
        Boolean(Object.keys(a.metricas?.fve_referencias_tecnicas_ia || {}).length));
    // FVE_METRICAS_CONSERVADORAS_GENERAR_V1: no guardar ceros ficticios.
    diagnosticoIA.metricas = corregirMetricasNoVerificables(
      diagnosticoIA.metricas || {}, { costoUnitarioEnergia, costoUnitarioAgua }
    );

    // Only the server may generate a selection or evaluation.
    for (const k of ['activos_seleccionados','alternativas_seleccionadas','resumen_seleccionado','evaluaciones_v3_historial']) delete diagnosticoIA.metricas[k];
    const { completarCobertura, VERSION_COBERTURA } = require('../services/diagnosticoCoberturaV3');
    const cobertura = completarCobertura(diagnosticoIA,activosVerificados,catalogo,contextoV3);
    diagnosticoIA.metricas.version_motor_diagnostico = motor.VERSION;
    diagnosticoIA.metricas.version_cobertura_diagnostico = VERSION_COBERTURA;
    diagnosticoIA.metricas.version_prompt_diagnostico = require('../config/prompts/catalogoPrompts').versiones.diagnostico;
    diagnosticoIA.metricas.activos = cobertura.activos;
    diagnosticoIA.metricas.alternativas_preseleccionadas = cobertura.alternativas;
    motor.aplicarMetricasV3(diagnosticoIA.metricas,cobertura.alternativas);
    const {facturas: _filas, ...referenciasFacturas}=contextoV3.contextoFacturas;
    diagnosticoIA.metricas.referencias_facturas_v3=referenciasFacturas;
    diagnosticoIA.metricas.control_ra05=motor.controlRA05(cobertura.alternativas,referenciasFacturas);
    diagnosticoIA.metricas.control_ra05_preseleccion=diagnosticoIA.metricas.control_ra05;
    diagnosticoIA.metricas.referencias_facturas_preseleccion=referenciasFacturas;
    diagnosticoIA.metricas.beneficios_ia_original = diagnosticoIA.beneficios;
    diagnosticoIA.beneficios = motor.beneficiosDeterministas(diagnosticoIA.metricas);

    // ✅ verificar si ya existe uno
    // const existente = await client.query(
    //   `
    //   SELECT id_diagnostico
    //   FROM diagnostico
    //   WHERE id_mipyme = $1
    //     AND COALESCE(estado, 'activo') != 'eliminado'
    //   LIMIT 1
    //   `,
    //   [id_mipyme]
    // );

    let result;

    result = await client.query(
        `
        INSERT INTO diagnostico (
          titulo,
          problema,
          beneficios,
          id_mipyme,
          estado,
          created_at,
          created_by,
          metricas
        )
        VALUES ($1,$2,$3,$4,'activo',NOW(),$5, $6)
        RETURNING *
        `,
        [
          diagnosticoIA.titulo,
          diagnosticoIA.problema,
          diagnosticoIA.beneficios,
          id_mipyme,
          req.user.id_usuario,
          diagnosticoIA.metricas
        ]
      );

    // if (existente.rows.length === 0) {
    //   // ✅ CREATE
    //   result = await client.query(
    //     `
    //     INSERT INTO diagnostico (
    //       titulo,
    //       problema,
    //       beneficios,
    //       id_mipyme,
    //       estado,
    //       created_at,
    //       created_by,
    //       metricas
    //     )
    //     VALUES ($1,$2,$3,$4,'activo',NOW(),$5, $6)
    //     RETURNING *
    //     `,
    //     [
    //       diagnosticoIA.titulo,
    //       diagnosticoIA.problema,
    //       diagnosticoIA.beneficios,
    //       id_mipyme,
    //       req.user.id_usuario,
    //       diagnosticoIA.metricas
    //     ]
    //   );
    // } else {
    //   // ✅ UPDATE
    //   result = await client.query(
    //     `
    //     UPDATE diagnostico
    //     SET
    //       titulo = $1,
    //       problema = $2,
    //       beneficios = $3,
    //       updated_at = NOW(),
    //       updated_by = $5,
    //       metricas = $6
    //     WHERE id_diagnostico = $4
    //     RETURNING *
    //     `,
    //     [
    //       diagnosticoIA.titulo,
    //       diagnosticoIA.problema,
    //       diagnosticoIA.beneficios,
    //       existente.rows[0].id_diagnostico,
    //       req.user.id_usuario,
    //       diagnosticoIA.metricas
    //     ]
    //   );
    // }

    await client.query('COMMIT');

    return res.status(200).json({
      message: 'Diagnóstico generado correctamente',
      diagnostico: result.rows[0],
    });

  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error generarDiagnosticos:', err);

    if (err instanceof AIServiceError) {
      return res.status(422).json({
        error: 'Error IA',
        ai_error: {
          code: err.code,
          message_user: err.messageUser,
        },
      });
    }

    return res.status(500).json({
      error: 'Error interno',
    });
  } finally {
    client.release();
  }
}


async function generarDiagnosticoConIA(contexto) {

  const response = await askAIStructured({
    modelo: "gemini-3.7-flash",
    ...require('../config/prompts/catalogoPrompts').diagnostico,
    contextData: contexto,
    imagePaths: [],
  });

  return {
    titulo: response.titulo,
    problema: response.problema ?? {},
    beneficios: response.beneficios ?? {},
    metricas: response.metricas ?? {},
    evidencia_catalogo:
      response.evidencia_catalogo ?? []
  };

  
}

function normalizeText(value) {
  return (value || '')
    .toString()
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function esTipoElectrodomestico(activo) {
  const tipo = normalizeText(activo?.tipo);
  const nombre = normalizeText(activo?.nombre);
  const descripcion = normalizeText(activo?.descripcion);

  const palabrasClave = [
    'electrodomestico',
    'electrodoméstico',
    'nevera',
    'refrigerador',
    'congelador',
    'lavadora',
    'secadora',
    'microondas',
    'televisor',
    'aire acondicionado',
    'ventilador',
    'horno',
    'cafetera',
    'licuadora',
  ];

  return palabrasClave.some(
    (kw) =>
      tipo.includes(kw) ||
      nombre.includes(kw) ||
      descripcion.includes(kw)
  );
}

function esTipoServicio(activo) {
  const tipo = normalizeText(activo?.tipo);
  return tipo.includes('servicio');
}

function validarContextoDiagnostico({
  empresa,
  activos = [],
  facturas = [],
  diagnosticos = [],
}) {
  const errores = [];
  const warnings = [];

  const hayEmpresa = empresa && Object.keys(empresa).length > 0;
  const hayActivos = Array.isArray(activos) && activos.length > 0;
  const hayFacturas = Array.isArray(facturas) && facturas.length > 0;
  const hayDiagnosticos =
    Array.isArray(diagnosticos) && diagnosticos.length > 0;

  if (!hayEmpresa && !hayActivos && !hayFacturas && !hayDiagnosticos) {
    errores.push(
      'Debes enviar al menos una fuente de contexto: empresa, activos, facturas o diagnosticos.'
    );
  }

  const activosElectrodomesticos = (activos || []).filter(
    esTipoElectrodomestico
  );

  if (!hayFacturas) warnings.push('Facturas pendientes: análisis técnico con datos disponibles.');

  const activosServicios = (activos || []).filter(esTipoServicio);

  if (
    activosServicios.length > 0 &&
    activosElectrodomesticos.length === 0 &&
    !hayFacturas
  ) {
    warnings.push(
      'Se permite continuar sin facturas porque los activos recibidos parecen corresponder a servicios.'
    );
  }

  if (hayFacturas && !hayActivos) {
    warnings.push(
      'Se recibieron facturas sin activos. El diagnóstico se basará principalmente en consumos.'
    );
  }

  return {
    ok: errores.length === 0,
    errores,
    warnings,
    resumen: {
      hayEmpresa,
      hayActivos,
      hayFacturas,
      hayDiagnosticos,
      activosElectrodomesticos: activosElectrodomesticos.length,
      activosServicios: activosServicios.length,
    },
  };
}

async function syncDiagnosticosDeMipyme(
  client,
  idMipyme,
  diagnosticosIA,
  userId
) {
  const existingResult = await client.query(
    `
    SELECT id_diagnostico, titulo, problema, beneficios
    FROM diagnostico
    WHERE id_mipyme = $1
      AND COALESCE(estado, 'activo') != 'eliminado'
    `,
    [idMipyme]
  );

  const existentes = existingResult.rows;

  const mapExistentes = {};
  for (const row of existentes) {
    mapExistentes[row.titulo.trim().toLowerCase()] = row;
  }

  const resultados = [];

  for (const diag of diagnosticosIA) {
    const titulo = diag.titulo?.trim();
    if (!titulo) continue;

    const problema = diag.problema ?? {};
    const beneficios = diag.beneficios ?? {};

    const existente = mapExistentes[titulo.toLowerCase()];

    if (!existente) {
      const created = await client.query(
        `
        INSERT INTO diagnostico (
          titulo,
          problema,
          beneficios,
          id_mipyme,
          estado,
          created_at,
          updated_at,
          created_by,
          updated_by
        )
        VALUES ($1, $2, $3, $4, 'activo', NOW(), NULL, $5, NULL)
        RETURNING *
        `,
        [titulo, problema, beneficios, idMipyme, userId]
      );

      resultados.push({
        accion: 'create',
        data: created.rows[0],
      });

      continue;
    }

    const anterior = JSON.stringify({
      problema: existente.problema,
      beneficios: existente.beneficios,
    });

    const nuevo = JSON.stringify({
      problema,
      beneficios,
    });

    if (anterior === nuevo) {
      resultados.push({
        accion: 'sin_cambios',
        data: existente,
      });
      continue;
    }

    const updated = await client.query(
      `
      UPDATE diagnostico
      SET
        problema = $1,
        beneficios = $2,
        updated_at = NOW(),
        updated_by = $4
      WHERE id_diagnostico = $3
      RETURNING *
      `,
      [problema, beneficios, existente.id_diagnostico, userId]
    );

    resultados.push({
      accion: 'update',
      data: updated.rows[0],
    });
  }

  return resultados;
}

async function construirDiagnosticosCompletos(
  idMipyme
) {

  const result = await pool.query(
    `
    SELECT *
    FROM diagnostico
    WHERE id_mipyme = $1
      AND COALESCE(estado, 'activo') != 'eliminado'
    ORDER BY created_at DESC
    `,
    [idMipyme]
  );

  const diagnosticos = result.rows;

  if (diagnosticos.length === 0) {
  return [];
}

  const costosResult =
    await pool.query(
      `
      SELECT
        tipo,
        costo_unitario,
        periodo_fin
      FROM consumo
      WHERE id_mipyme = $1
        AND costo_unitario IS NOT NULL
        AND estado IS DISTINCT FROM 'eliminado'
        AND COALESCE(consumo->>'factura_pendiente','false') <> 'true'
      ORDER BY periodo_fin DESC
      `,
      [idMipyme]
    );

  let costoUnitarioEnergia = null;
  let costoUnitarioAgua = null;

  for (const row of costosResult.rows) {

    const tipo = (
      row.tipo || ''
    )
      .toString()
      .toLowerCase()
      .normalize('NFD')
      .replace(
        /[\u0300-\u036f]/g,
        ''
      );

    if (
      costoUnitarioEnergia == null &&
      tipo.includes('energia')
    ) {
      costoUnitarioEnergia =
        Number(
          row.costo_unitario
        );
    }

    if (
      costoUnitarioAgua == null &&
      tipo.includes('agua')
    ) {
      costoUnitarioAgua =
        Number(
          row.costo_unitario
        );
    }

  }

  for (const diagnostico of diagnosticos) {

    const metricas =
      JSON.parse(
        JSON.stringify(
          diagnostico.metricas || {}
        )
      );

    // TODO:
    // todo el cálculo que ya tienes

    diagnostico.metricas = metricas;
  }

  for (const diagnostico of diagnosticos) {
    if (diagnostico.metricas?.version_motor_diagnostico === require('../services/diagnosticoEvaluacionV3').VERSION) continue;

    const metricas =
      JSON.parse(
        JSON.stringify(
          diagnostico.metricas || {}
        )
      );

        const activos =
          metricas.activos || [];

        for (const activo of activos) {

        const m =
          activo.metricas || {};

        const costoActualEnergia =
          m.consumo_energia_actual_mes == null ||
          costoUnitarioEnergia == null
            ? null
            : m.consumo_energia_actual_mes *
              costoUnitarioEnergia;

        const costoNuevoEnergia =
          m.consumo_energia_proyectado_mes == null ||
          costoUnitarioEnergia == null
            ? null
            : m.consumo_energia_proyectado_mes *
              costoUnitarioEnergia;

        const costoActualAgua =
          m.consumo_agua_actual_mes == null ||
          costoUnitarioAgua == null
            ? null
            : m.consumo_agua_actual_mes *
              costoUnitarioAgua;

        const costoNuevoAgua =
          m.consumo_agua_proyectado_mes == null ||
          costoUnitarioAgua == null
            ? null
            : m.consumo_agua_proyectado_mes *
              costoUnitarioAgua;

        m.costo_actual_mes =
          (costoActualEnergia ?? 0) +
          (costoActualAgua ?? 0);

        m.costo_proyectado_mes =
          (costoNuevoEnergia ?? 0) +
          (costoNuevoAgua ?? 0);

        m.ahorro_economico_mensual =
          m.costo_proyectado_mes == 0 ?
          0 :
            m.costo_actual_mes - m.costo_proyectado_mes;
        
          // ✅ Reducción de energía
    m.reduccion_energia =
      m.consumo_energia_actual_mes == null ||
      m.consumo_energia_proyectado_mes == null
        ? null
        : m.consumo_energia_actual_mes -
          m.consumo_energia_proyectado_mes;

    // ✅ Reducción de agua
    m.reduccion_agua =
      m.consumo_agua_actual_mes == null ||
      m.consumo_agua_proyectado_mes == null
        ? null
        : m.consumo_agua_actual_mes -
          m.consumo_agua_proyectado_mes;

    // ✅ Reducción CO2
    // Factor aproximado: 0.164 kgCO2e por kWh
    m.reduccion_carbono =
      m.reduccion_energia == null
        ? null
        : 
        m.reduccion_energia * 0.22; // FACTOR PROPORCIONADO POR SENTIDO VERDE ⚠️⚠️⚠️⚠️⚠️

    // ✅ ROI 5 años
    const ahorro5Anios =
      m.ahorro_economico_mensual == null
        ? null
        : m.ahorro_economico_mensual * 60;

    m.roi_5_anios =
      ahorro5Anios == null ||
      m.inversion_total_requerida == null ||
      m.inversion_total_requerida <= 0
        ? null
        : (
            (
              ahorro5Anios -
              m.inversion_total_requerida
            )
            /
            m.inversion_total_requerida
          ) * 100;

        activo.metricas = m;

      }

        metricas.consumo_energia_actual_mes =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.consumo_energia_actual_mes || 0),
        0
      );

    metricas.consumo_energia_proyectado_mes =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.consumo_energia_proyectado_mes || 0),
        0
      );

    metricas.consumo_agua_actual_mes =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.consumo_agua_actual_mes || 0),
        0
      );

    metricas.consumo_agua_proyectado_mes =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.consumo_agua_proyectado_mes || 0),
        0
      );

    metricas.costo_actual_mes =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.costo_actual_mes || 0),
        0
      );

    metricas.costo_proyectado_mes =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.costo_proyectado_mes || 0),
        0
      );

    metricas.ahorro_economico_mensual =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.ahorro_economico_mensual || 0),
        0
      );

      metricas.inversion_total_requerida =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.inversion_total_requerida || 0),
        0
      );

      metricas.reduccion_energia =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.reduccion_energia || 0),
        0
      );

    metricas.reduccion_agua =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.reduccion_agua || 0),
        0
      );

    metricas.reduccion_carbono =
      activos.reduce(
        (sum, a) =>
          sum +
          (a.metricas?.reduccion_carbono || 0),
        0
      );

      const ahorro5AniosGlobal =
      metricas.ahorro_economico_mensual * 60;

    metricas.roi =
      metricas.inversion_total_requerida > 0
        ? (
            (
              ahorro5AniosGlobal -
              metricas.inversion_total_requerida
            )
            /
            metricas.inversion_total_requerida
          ) * 100
        : null;

      metricas.payback =
      metricas.inversion_total_requerida > 0 &&
      metricas.ahorro_economico_mensual > 0
        ? metricas.inversion_total_requerida /
          metricas.ahorro_economico_mensual
        : null;

      

      // FVE_METRICAS_CONSERVADORAS_V1
      // La ausencia de consumos comparables no constituye ahorro de $0.
      corregirMetricasNoVerificables(metricas, {
        costoUnitarioEnergia,
        costoUnitarioAgua,
      });
      diagnostico.metricas =
        metricas;
  }

  return diagnosticos;

}

async function getMisDiagnosticos(
  req,
  res
) {

  const idUsuario =
    req.user?.id_usuario;

  try {

    if (!idUsuario) {
      return res.status(401).json({
        error:
          'Usuario no autenticado'
      });
    }

    const mipymeResult =
      await pool.query(
        `
        SELECT m.id_mipyme
        FROM mipyme_usuario mu
        INNER JOIN mipyme m
          ON m.id_mipyme = mu.id_mipyme
        WHERE mu.id_usuario = $1
        `,
        [idUsuario]
      );

    const idMipyme =
      mipymeResult.rows[0]
        ?.id_mipyme;

    if (!idMipyme) {

      return res.status(404).json({
        error:
          'No se encontró una mipyme asociada'
      });

    }

    const {paraPublicar}=require('../services/fveConsumosV3');
    const diagnosticos=(await construirDiagnosticosCompletos(idMipyme)).map(paraPublicar).filter(Boolean);
    const diagnostico=diagnosticos[0]??null;
    return res.status(200).json({diagnostico,diagnosticos,propuesta_actual:diagnosticos.find(d=>Array.isArray(d.metricas?.activos_seleccionados)&&d.metricas.activos_seleccionados.length>0)??null});

  } catch (err) {

    console.error(
      'Error getMisDiagnosticos:',
      err
    );

    return res.status(500).json({
      error:
        'Error interno'
    });

  }

}

async function obtenerCatalogoRelevante(
  client,
  activos = []
) {

  if (!activos.length) return [];
  const {alternativasCompatibles} = require('../services/diagnosticoAlternativas');
  const result = await client.query(`
    SELECT i.id_item,i.tipo_item,i.nombre,i.descripcion,i.especificaciones,
           i.precio_base,i.disponible,i.id_proveedor,i.url_origen,i.estado,
           p.estado AS estado_proveedor,p.razon_social AS nombre_proveedor
    FROM public.item_catalogo i
    JOIN public.proveedor p ON p.id_proveedor=i.id_proveedor
    WHERE i.disponible IS TRUE AND i.estado='activo' AND p.estado='activo'
    ORDER BY i.id_item
  `);
  return result.rows.filter(item => activos.some(a => alternativasCompatibles(a,[item]).length));

}

async function guardarSeleccionActivos(
  req,
  res
) {

  const {
    idDiagnostico
  } = req.params;

  const {
    activos_seleccionados
  } = req.body;

  try {

    const result =
      await pool.query(
        `
        SELECT metricas
        FROM diagnostico
        WHERE id_diagnostico = $1
        `,
        [idDiagnostico]
      );

    if(result.rows.length === 0){
      return res.status(404).json({
        error: 'Diagnóstico no encontrado'
      });
    }

    const metricas =
      result.rows[0].metricas || {};

    metricas.activos_seleccionados =
      activos_seleccionados;

    const updated =
      await pool.query(
        `
        UPDATE diagnostico
        SET
          metricas = $1,
          updated_at = NOW(),
          updated_by = $2
        WHERE id_diagnostico = $3
        RETURNING *
        `,
        [
          metricas,
          req.user.id_usuario,
          idDiagnostico
        ]
      );

    return res.json({
      diagnostico:
        updated.rows[0]
    });

  } catch(err){

    console.error(err);

    return res.status(500).json({
      error: 'Error interno'
    });
  }
}

module.exports = {
  generarYSyncDiagnosticos,
  getMisDiagnosticos,
  construirDiagnosticosCompletos,
  guardarSeleccionActivos,
};
