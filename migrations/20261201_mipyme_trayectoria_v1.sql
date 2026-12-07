-- Version FVE-TRAYECTORIA-EMPRESA-1.0.0. Ejecutar con el instalador, en su transaccion.
-- No se rellenan valores historicos ni se modifica la metodologia ambiental.
DO $fve$
DECLARE
  c record;
  r record;
  marcador constant text := 'FVE-TRAYECTORIA-EMPRESA-1.0.0: captura declarada; NULL significa no registrada';
BEGIN
  IF current_database() <> 'finanzas_verdes_demo' THEN
    RAISE EXCEPTION 'Migracion autorizada exclusivamente para DEMO';
  END IF;
  IF to_regclass('public.mipyme') IS NULL OR to_regclass('public.audit_log') IS NULL OR to_regclass('public.mipyme_usuario') IS NULL THEN
    RAISE EXCEPTION 'Faltan tablas de empresa, vinculacion o auditoria';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('mipyme','id_mipyme','int4'),('mipyme_usuario','id_mipyme','int4'),('mipyme_usuario','id_usuario','int4'),
    ('audit_log','id_audit','int8'),('audit_log','id_usuario_actor','int4'),('audit_log','id_entidad','int4'),
    ('audit_log','datos_anteriores','jsonb'),('audit_log','datos_nuevos','jsonb')) AS x(tabla,columna,tipo)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=r.tabla AND column_name=r.columna AND udt_name=r.tipo) THEN
      RAISE EXCEPTION 'Esquema incompatible: %.%', r.tabla,r.columna;
    END IF;
  END LOOP;
  SELECT a.attnum, a.atttypid, a.attnotnull, a.atthasdef, col_description(a.attrelid,a.attnum) AS comentario INTO c
  FROM pg_attribute a WHERE a.attrelid='public.mipyme'::regclass AND a.attname='trayectoria_empresarial' AND NOT a.attisdropped;
  IF FOUND THEN
    IF c.atttypid <> 'jsonb'::regtype OR c.attnotnull OR c.atthasdef OR c.comentario IS DISTINCT FROM marcador OR NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid='public.mipyme'::regclass AND conname='mipyme_trayectoria_empresarial_v1_check' AND contype='c' AND convalidated AND conkey=ARRAY[c.attnum]::smallint[]
    ) THEN RAISE EXCEPTION 'La columna de trayectoria ya existe con estructura o version no reconocida'; END IF;
    RETURN;
  END IF;
  ALTER TABLE public.mipyme ADD COLUMN trayectoria_empresarial jsonb;
  ALTER TABLE public.mipyme ADD CONSTRAINT mipyme_trayectoria_empresarial_v1_check CHECK (
    trayectoria_empresarial IS NULL OR COALESCE((
      jsonb_typeof(trayectoria_empresarial) = 'object' AND trayectoria_empresarial->'version' = '1'::jsonb
      AND jsonb_typeof(trayectoria_empresarial->'revision') = 'number' AND trayectoria_empresarial->>'revision' ~ '^[1-9][0-9]*$'
      AND jsonb_typeof(trayectoria_empresarial->'id_empresario') = 'number' AND trayectoria_empresarial->>'id_empresario' ~ '^[1-9][0-9]*$'
      AND jsonb_typeof(trayectoria_empresarial->'experiencia') = 'object' AND trayectoria_empresarial->'experiencia'->>'modo' IN ('fecha','anio','aproximado','no_sabe')
      AND jsonb_typeof(trayectoria_empresarial->'negocio') = 'object' AND trayectoria_empresarial->'negocio'->>'modo' IN ('fecha','anio','aproximado','no_sabe')
      AND jsonb_typeof(trayectoria_empresarial->'ubicacion') = 'object' AND trayectoria_empresarial->'ubicacion'->>'modo' IN ('fecha','anio','aproximado','no_sabe','no_aplica')
      AND jsonb_typeof(trayectoria_empresarial->'establecimiento') = 'object' AND trayectoria_empresarial->'establecimiento'->>'modo' IN ('fecha','anio','aproximado','no_sabe','no_aplica')
      AND trayectoria_empresarial->>'preexistente' IN ('si','no','no_sabe','no_aplica')
      AND CASE WHEN trayectoria_empresarial->'ubicacion'->>'modo' = 'no_aplica'
        THEN trayectoria_empresarial->>'preexistente'='no_aplica' AND trayectoria_empresarial->'establecimiento'->>'modo'='no_aplica'
        ELSE trayectoria_empresarial->>'preexistente' <> 'no_aplica' AND trayectoria_empresarial->'establecimiento'->>'modo'<>'no_aplica'
        END
      AND CASE WHEN trayectoria_empresarial->>'preexistente'='no_sabe' THEN trayectoria_empresarial->'establecimiento'->>'modo'='no_sabe' ELSE true END
      AND CASE WHEN trayectoria_empresarial->>'preexistente'='no' THEN ((trayectoria_empresarial->'ubicacion') - 'origen') = ((trayectoria_empresarial->'establecimiento') - 'origen') AND trayectoria_empresarial->'establecimiento'->>'origen'='derivado_de_ubicacion' ELSE true END
    ),false)
  );
  COMMENT ON COLUMN public.mipyme.trayectoria_empresarial IS 'FVE-TRAYECTORIA-EMPRESA-1.0.0: captura declarada; NULL significa no registrada';
END $fve$;
