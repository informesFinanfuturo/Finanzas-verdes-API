-- DEMO only. Atomic DO; the installer runs it in an explicit transaction.
-- Preserve the exact original bridge rows and separate unresolved legacy links.
-- Scope: the two observed links, calendar 47 and 52; no prospect/calendar edits.
DO $fv_prospecto_fk$
DECLARE
  v_link oid := to_regclass('public.prospecto_calendario');
  v_new oid := to_regclass('public.prospecto');
  v_old oid := to_regclass('public.prospecto_cliente');
  v_child_att smallint;
  v_new_att smallint;
  v_old_att smallint;
  v_fk pg_catalog.pg_constraint%ROWTYPE;
  v_count integer;
  v_links bigint;
  v_bad bigint;
  v_archive oid := to_regclass('public.prospecto_calendario_historico');
  v_event jsonb;
  v_update text;
  v_delete text;
  v_match text;
  v_deferral text;
  v_preflight boolean := coalesce(current_setting('fv.prospecto_fk_preflight', true), '') = 'on';
BEGIN
  IF current_database() <> 'finanzas_verdes_demo'
     OR coalesce(host(inet_server_addr()), '') NOT IN ('127.0.0.1', '::1', '::ffff:127.0.0.1') THEN
    RAISE EXCEPTION 'Entorno no autorizado: solo PostgreSQL local finanzas_verdes_demo';
  END IF;
  IF v_link IS NULL OR v_new IS NULL OR to_regclass('public.calendario') IS NULL THEN
    RAISE EXCEPTION 'Faltan las tablas actuales prospecto, prospecto_calendario o calendario';
  END IF;
  -- Block concurrent changes, while allowing pg_dump to read during backup.
  LOCK TABLE public.prospecto_calendario IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE public.prospecto IN SHARE ROW EXCLUSIVE MODE;
  SELECT attnum INTO v_child_att FROM pg_catalog.pg_attribute
    WHERE attrelid = v_link AND attname = 'id_prospecto' AND attnum > 0 AND NOT attisdropped;
  SELECT attnum INTO v_new_att FROM pg_catalog.pg_attribute
    WHERE attrelid = v_new AND attname = 'id_prospecto' AND attnum > 0 AND NOT attisdropped;
  IF v_child_att IS NULL OR v_new_att IS NULL THEN
    RAISE EXCEPTION 'No se reconoce la columna id_prospecto en el esquema actual';
  END IF;
  SELECT count(*) INTO v_count FROM pg_catalog.pg_constraint
    WHERE conrelid = v_link AND contype = 'f' AND v_child_att = ANY(conkey);
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'Se esperaba exactamente una FK sobre prospecto_calendario.id_prospecto; encontradas: %', v_count;
  END IF;
  SELECT * INTO v_fk FROM pg_catalog.pg_constraint
    WHERE conrelid = v_link AND conname = 'fk_prospecto_calendario_prospecto' AND contype = 'f';
  IF NOT FOUND OR v_fk.conkey IS DISTINCT FROM ARRAY[v_child_att] OR NOT v_fk.convalidated THEN
    RAISE EXCEPTION 'La FK existente no coincide con la estructura esperada o no esta validada';
  END IF;
  IF v_fk.confrelid = v_new THEN
    IF v_fk.confkey IS DISTINCT FROM ARRAY[v_new_att] THEN
      RAISE EXCEPTION 'La FK apunta a prospecto pero no a su id_prospecto';
    END IF;
    IF v_archive IS NULL THEN
      RAISE EXCEPTION 'FK ya corregida sin archivo de conciliacion; revisar antes de continuar';
    END IF;
    IF (SELECT count(*) FROM public.prospecto_calendario_historico
        WHERE (id_calendario=47 AND id_prospecto_historico=1 AND resolucion='pendiente_conciliacion' AND id_prospecto_actual IS NULL)
           OR (id_calendario=52 AND id_prospecto_historico=1 AND resolucion='verificado_evento_actual' AND id_prospecto_actual=1)) <> 2 THEN
      RAISE EXCEPTION 'No se reconoce el archivo historico de esta migracion';
    END IF;
    RAISE NOTICE 'FK ya corregida y archivo de conciliacion verificado';
    RETURN;
  END IF;
  IF v_old IS NULL OR v_fk.confrelid IS DISTINCT FROM v_old THEN
    RAISE EXCEPTION 'Destino de FK inesperado: no se modificara la base';
  END IF;
  LOCK TABLE public.prospecto_cliente IN SHARE ROW EXCLUSIVE MODE;
  SELECT attnum INTO v_old_att FROM pg_catalog.pg_attribute
    WHERE attrelid = v_old AND attname = 'id_prospecto' AND attnum > 0 AND NOT attisdropped;
  IF v_old_att IS NULL OR v_fk.confkey IS DISTINCT FROM ARRAY[v_old_att] THEN
    RAISE EXCEPTION 'La FK anterior no apunta a prospecto_cliente.id_prospecto';
  END IF;
  IF v_archive IS NOT NULL THEN
    RAISE EXCEPTION 'Ya existe prospecto_calendario_historico con FK anterior; revisar antes de continuar';
  END IF;
  LOCK TABLE public.calendario, public.prospecto_evento, public.usuario_calendario IN SHARE ROW EXCLUSIVE MODE;
  -- A bridge delete must not invoke unknown business triggers or cascade to other tables.
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE contype='f' AND confrelid=v_link)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid=v_link AND NOT tgisinternal)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_rewrite WHERE ev_class=v_link)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_inherits WHERE inhrelid=v_link OR inhparent=v_link)
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid=v_link AND (relkind <> 'r' OR relrowsecurity)) THEN
    RAISE EXCEPTION 'Dependencias, reglas, herencia o seguridad de filas no previstas en la tabla de enlaces';
  END IF;
  SELECT count(*) INTO v_links FROM public.prospecto_calendario;
  IF v_links <> 2 OR
     (SELECT count(*) FROM public.prospecto_calendario WHERE id_prospecto=1 AND id_calendario=47) <> 1 OR
     (SELECT count(*) FROM public.prospecto_calendario WHERE id_prospecto=1 AND id_calendario=52) <> 1 THEN
    RAISE EXCEPTION 'Los enlaces no coinciden con el diagnostico autorizado: se esperaban exclusivamente (1,47) y (1,52)';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.prospecto_cliente h CROSS JOIN public.prospecto p
    WHERE h.id_prospecto=1 AND p.id_prospecto=1 AND h.estado='convertido' AND p.estado='convertido'
      AND nullif(btrim(h.documento::text),'') IS NOT NULL AND nullif(btrim(p.documento::text),'') IS NOT NULL
      AND btrim(h.documento::text) IS DISTINCT FROM btrim(p.documento::text)
      AND (SELECT count(*) FROM public.prospecto_cliente h2 WHERE btrim(h2.documento::text)=btrim(h.documento::text))=1
      AND NOT EXISTS (SELECT 1 FROM public.prospecto p2 WHERE btrim(p2.documento::text)=btrim(h.documento::text))
      AND (SELECT count(*) FROM public.prospecto p3 WHERE btrim(p3.documento::text)=btrim(p.documento::text))=1
  ) THEN
    RAISE EXCEPTION 'La colision de identidad ya no coincide con el diagnostico; no se reasignaran citas';
  END IF;
  IF (SELECT count(*) FROM public.calendario WHERE id_calendario IN (47,52) AND estado='activo') <> 2 THEN
    RAISE EXCEPTION 'Las citas 47 y 52 ya no coinciden con el estado observado';
  END IF;
  IF EXISTS (SELECT 1 FROM public.prospecto_evento WHERE detalle->>'id_calendario'='47') THEN
    RAISE EXCEPTION 'La cita 47 tiene nueva evidencia; revisar antes de archivarla';
  END IF;
  IF (SELECT count(*) FROM public.prospecto_evento WHERE detalle->>'id_calendario'='52') <> 1 THEN
    RAISE EXCEPTION 'La evidencia de la cita 52 no es unica';
  END IF;
  SELECT to_jsonb(e) INTO v_event
  FROM public.prospecto_evento e JOIN public.calendario c ON c.id_calendario=52
  JOIN public.prospecto p ON p.id_prospecto=e.id_prospecto
  WHERE e.id_prospecto=1 AND e.tipo_evento='agendamiento'
    AND e.detalle->>'id_calendario'='52' AND e.detalle->>'estado_nuevo'='agendado'
    AND e.id_usuario=c.created_by
    AND EXISTS (SELECT 1 FROM public.usuario_calendario uc WHERE uc.id_calendario=52 AND uc.id_usuario=e.id_usuario);
  IF v_event IS NULL THEN
    RAISE EXCEPTION 'No se confirma la evidencia de agendamiento de la cita 52 y su asesor';
  END IF;
  -- Retain the original FK's semantics. Unknown options stop installation.
  v_update := CASE v_fk.confupdtype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END;
  v_delete := CASE v_fk.confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END;
  v_match := CASE v_fk.confmatchtype WHEN 's' THEN 'SIMPLE' WHEN 'f' THEN 'FULL' END;
  v_deferral := CASE WHEN NOT v_fk.condeferrable THEN 'NOT DEFERRABLE' WHEN v_fk.condeferred THEN 'DEFERRABLE INITIALLY DEFERRED' ELSE 'DEFERRABLE INITIALLY IMMEDIATE' END;
  IF v_update IS NULL OR v_delete IS NULL OR v_match IS NULL THEN
    RAISE EXCEPTION 'Opciones de FK no reconocidas; no se modificara la restriccion';
  END IF;
  IF v_preflight THEN
    RAISE NOTICE 'Prevalidacion: 52 con evidencia de agendamiento actual; 47 pendiente de conciliacion. Dos enlaces originales se conservaran.';
    RETURN;
  END IF;
  -- Immutable source snapshots. No FK from this evidence table to current prospects:
  -- the legacy ID is explicitly in the legacy namespace, not a current prospect ID.
  CREATE TABLE public.prospecto_calendario_historico (
    id_calendario bigint NOT NULL,
    id_prospecto_historico bigint NOT NULL,
    registro_original jsonb NOT NULL,
    resolucion text NOT NULL CHECK (resolucion IN ('pendiente_conciliacion','verificado_evento_actual')),
    id_prospecto_actual bigint,
    evidencia_evento jsonb,
    archivado_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (id_calendario,id_prospecto_historico),
    CHECK ((resolucion='pendiente_conciliacion' AND id_prospecto_actual IS NULL AND evidencia_evento IS NULL)
        OR (resolucion='verificado_evento_actual' AND id_prospecto_actual IS NOT NULL AND evidencia_evento IS NOT NULL))
  );
  COMMENT ON TABLE public.prospecto_calendario_historico IS
    'Evidencia de conciliacion 20261204: filas originales de prospecto_calendario bajo FK a prospecto_cliente; no es una relacion operativa.';
  INSERT INTO public.prospecto_calendario_historico
    (id_calendario,id_prospecto_historico,registro_original,resolucion,id_prospecto_actual,evidencia_evento)
  SELECT pc.id_calendario,pc.id_prospecto,to_jsonb(pc),
    CASE WHEN pc.id_calendario=52 THEN 'verificado_evento_actual' ELSE 'pendiente_conciliacion' END,
    CASE WHEN pc.id_calendario=52 THEN 1::bigint ELSE NULL END,
    CASE WHEN pc.id_calendario=52 THEN v_event ELSE NULL END
  FROM public.prospecto_calendario pc;
  IF (SELECT count(*) FROM public.prospecto_calendario_historico) <> 2 OR EXISTS (
    SELECT 1 FROM public.prospecto_calendario pc
    LEFT JOIN public.prospecto_calendario_historico h ON h.id_calendario=pc.id_calendario AND h.id_prospecto_historico=pc.id_prospecto
    WHERE h.registro_original IS DISTINCT FROM to_jsonb(pc)
  ) THEN
    RAISE EXCEPTION 'El archivo historico no conserva exactamente ambos enlaces originales';
  END IF;
  -- Only remove the unresolved operational association, after exact snapshot preservation.
  -- The calendar row, its participants, the legacy prospect and all events remain intact.
  DELETE FROM public.prospecto_calendario WHERE id_calendario=47 AND id_prospecto=1;
  GET DIAGNOSTICS v_bad = ROW_COUNT;
  IF v_bad <> 1 THEN RAISE EXCEPTION 'Cantidad inesperada de enlaces separados'; END IF;
  ALTER TABLE public.prospecto_calendario DROP CONSTRAINT fk_prospecto_calendario_prospecto;
  EXECUTE format(
    'ALTER TABLE public.prospecto_calendario ADD CONSTRAINT fk_prospecto_calendario_prospecto FOREIGN KEY (id_prospecto) REFERENCES public.prospecto(id_prospecto) MATCH %s ON UPDATE %s ON DELETE %s %s',
    v_match, v_update, v_delete, v_deferral
  );
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = v_link AND conname = 'fk_prospecto_calendario_prospecto'
      AND contype = 'f' AND conkey = ARRAY[v_child_att] AND confrelid = v_new
      AND confkey = ARRAY[v_new_att] AND convalidated
      AND confupdtype = v_fk.confupdtype AND confdeltype = v_fk.confdeltype
      AND confmatchtype = v_fk.confmatchtype AND condeferrable = v_fk.condeferrable
      AND condeferred = v_fk.condeferred
  ) THEN
    RAISE EXCEPTION 'La comprobacion final de la FK no coincide con lo esperado';
  END IF;
  IF (SELECT count(*) FROM public.prospecto_calendario) <> 1 OR
     NOT EXISTS (SELECT 1 FROM public.prospecto_calendario WHERE id_calendario=52 AND id_prospecto=1) OR
     EXISTS (SELECT 1 FROM public.prospecto_calendario WHERE id_calendario=47) OR
     (SELECT count(*) FROM public.prospecto_calendario_historico) <> 2 OR
     (SELECT count(*) FROM public.calendario WHERE id_calendario IN (47,52) AND estado='activo') <> 2 THEN
    RAISE EXCEPTION 'La comprobacion final de conciliacion fallo; se revierte la transaccion';
  END IF;
  RAISE NOTICE 'FK corregida: 2 enlaces originales archivados, 1 operativo verificado (52), 1 pendiente de conciliacion (47). Ambas citas conservadas.';
END;
$fv_prospecto_fk$;
