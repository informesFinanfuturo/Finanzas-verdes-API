-- Finanzas Verdes: cuestionario HORECA V3. Exclusivamente DEMO.
\encoding UTF8
BEGIN;
SET LOCAL lock_timeout = '10s';
DO $$ BEGIN
  IF current_database() <> 'finanzas_verdes_demo' THEN
    RAISE EXCEPTION 'Migracion autorizada solamente en finanzas_verdes_demo';
  END IF;
  IF convert_to('Sí', 'UTF8') <> decode('53c3ad', 'hex') OR
     convert_to('Guía', 'UTF8') <> decode('4775c3ad61', 'hex') THEN
    RAISE EXCEPTION 'Codificacion incorrecta: se requiere interpretar el SQL como UTF8';
  END IF;
  IF to_regclass('public.fve_formulario_ambiental') IS NULL OR
     to_regclass('public.fve_pregunta_ambiental') IS NULL OR
     to_regclass('public.fve_visita_ambiental') IS NULL THEN
    RAISE EXCEPTION 'Faltan las tablas ambientales existentes; no se ha migrado';
  END IF;
END $$;
LOCK TABLE public.fve_formulario_ambiental IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.fve_pregunta_ambiental IN ACCESS EXCLUSIVE MODE;
-- Conservar la expresion original de cada CHECK numerico para todas las versiones anteriores.
-- Solo se amplian los CHECK de numero/bloque de una sola columna, nunca otros permisos o controles.
DO $$
DECLARE
  r record;
  restriccion_nueva text;
  regla_v3 text;
  tabla regclass := 'public.fve_pregunta_ambiental'::regclass;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid=tabla AND contype='c'
      AND conname IN ('fve_pregunta_ambiental_numero_check', 'fve_pregunta_ambiental_numero_check_v3')
  ) THEN
    RAISE EXCEPTION 'No se encontro la restriccion numerica esperada del cuestionario';
  END IF;
  FOR r IN
    SELECT c.conname, a.attname, pg_get_expr(c.conbin,c.conrelid) AS expresion
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND c.conkey=ARRAY[a.attnum]
    WHERE c.conrelid=tabla AND c.contype='c'
      AND a.attname IN ('numero','bloque')
      AND right(c.conname::text,3) <> '_v3'
    ORDER BY c.conname
  LOOP
    restriccion_nueva := r.conname || '_v3';
    IF length(restriccion_nueva)>63 OR EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid=tabla AND conname=restriccion_nueva
    ) THEN
      RAISE EXCEPTION 'Conflicto al versionar la restriccion %', r.conname;
    END IF;
    IF r.attname='numero' THEN
      regla_v3 := 'numero IS NOT NULL AND numero BETWEEN 1 AND 23';
    ELSE
      regla_v3 := 'bloque IS NOT NULL AND bloque IN (1,3,4,5,6)';
    END IF;
    EXECUTE format('ALTER TABLE public.fve_pregunta_ambiental ADD CONSTRAINT %I CHECK (CASE WHEN codigo_formulario = %L THEN (%s) ELSE (%s) END)',
      restriccion_nueva, 'HORECA-V3', regla_v3, r.expresion);
    EXECUTE format('ALTER TABLE public.fve_pregunta_ambiental DROP CONSTRAINT %I', r.conname);
    RAISE NOTICE 'Restriccion versionada: %', r.conname;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=tabla AND contype='c' AND conname='fve_pregunta_ambiental_numero_check_v3') THEN
    RAISE EXCEPTION 'La restriccion de numero no tiene la estructura prevista';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=tabla AND conname='fve_pregunta_ambiental_v3_estructura_check') THEN
    ALTER TABLE public.fve_pregunta_ambiental ADD CONSTRAINT fve_pregunta_ambiental_v3_estructura_check CHECK (
      CASE WHEN codigo_formulario='HORECA-V3' THEN
        numero IS NOT NULL AND bloque IS NOT NULL AND opcional IS NOT NULL AND (
          (numero BETWEEN 1 AND 5 AND bloque=1 AND NOT opcional) OR
          (numero BETWEEN 6 AND 10 AND bloque=3 AND NOT opcional) OR
          (numero BETWEEN 11 AND 15 AND bloque=4 AND NOT opcional) OR
          (numero BETWEEN 16 AND 20 AND bloque=5 AND NOT opcional) OR
          (numero BETWEEN 21 AND 23 AND bloque=6 AND opcional)
        )
      ELSE true END
    );
  END IF;
END $$;
CREATE TEMP TABLE fve_ambiental_v3_esperado (numero integer PRIMARY KEY, bloque integer NOT NULL, texto text NOT NULL, tipo text NOT NULL, opciones jsonb NOT NULL, opcional boolean NOT NULL) ON COMMIT DROP;
INSERT INTO fve_ambiental_v3_esperado VALUES
 (1, 1, 'Tiene a la mano la última factura de energía y la de agua.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (2, 1, 'Sabe cuál de sus equipos es el que más energía gasta.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (3, 1, 'No hay fugas visibles en llaves, sanitarios ni tuberías.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (4, 1, 'La mayor parte de la iluminación del local es LED.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (5, 1, 'Apaga o desconecta equipos cuando no los usa (luces, aire, vitrinas, extractores fuera de horario).', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (6, 3, 'Separa los residuos (aprovechables, orgánicos, no aprovechables).', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (7, 3, 'Entrega el material aprovechable a un reciclador o al operador de aseo.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (8, 3, 'Entrega el aceite de cocina usado a un gestor y no lo bota al sifón. (N/A si no cocina con aceite.)', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (9, 3, 'Tiene trampa de grasas en funcionamiento. (N/A si no tiene cocina.)', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (10, 3, 'Sabe a dónde llevar bombillas y equipos dañados para que no terminen en la basura común.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (11, 4, 'Sabe cuánto paga en promedio al mes de energía.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (12, 4, 'Sabe cuánto paga en promedio al mes de agua.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (13, 4, 'Revisa si la factura sube o baja de un mes a otro.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (14, 4, 'Ha hecho algún cambio para gastar menos (cambiar bombillas, arreglar fugas, programar equipos).', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (15, 4, 'Lleva algún registro de lo que paga en servicios (cuaderno, hoja de cálculo, aplicación).', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (16, 5, 'Entrega el aceite de cocina usado a un gestor inscrito ante Corpocaldas. (N/A si no genera aceite usado.)', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (17, 5, 'Guarda las constancias de entrega del aceite usado.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (18, 5, 'Guarda la constancia de entrega de bombillas, pilas u otros residuos peligrosos a un programa posconsumo.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (19, 5, 'Recibe un soporte (recibo o certificado) por la entrega de material aprovechable.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (20, 5, 'Ha entregado equipos dañados (neveras, electrodomésticos) a un gestor o programa posconsumo con constancia.', 'unica', '["Sí", "No", "No aplica"]'::jsonb, false),
 (21, 6, 'Cuando compra equipos o insumos, ¿tiene en cuenta cuánto gastan de luz o de agua?', 'unica', '["Sí", "No", "No aplica"]'::jsonb, true),
 (22, 6, '¿Les dice a sus empleados o clientes cómo ahorrar luz y agua?', 'unica', '["Sí", "No", "No aplica"]'::jsonb, true),
 (23, 6, '¿Le gustaría recibir cada cierto tiempo un informe de cuánto está ahorrando?', 'unica', '["Sí", "No", "No aplica"]'::jsonb, true);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.fve_formulario_ambiental WHERE codigo <> 'HORECA-V3') THEN
    RAISE EXCEPTION 'No se encontro la version anterior del formulario';
  END IF;
  -- No se altera una version V3 ya registrada con otro contenido.
  IF EXISTS (SELECT 1 FROM public.fve_pregunta_ambiental p LEFT JOIN fve_ambiental_v3_esperado e USING(numero)
    WHERE p.codigo_formulario = 'HORECA-V3' AND (e.numero IS NULL OR p.bloque IS DISTINCT FROM e.bloque OR
      p.texto IS DISTINCT FROM e.texto OR p.tipo IS DISTINCT FROM e.tipo OR
      to_jsonb(p.opciones) IS DISTINCT FROM e.opciones OR p.opcional IS DISTINCT FROM e.opcional)) THEN
    RAISE EXCEPTION 'La version HORECA-V3 existente tiene otro contenido; no se sobrescribira';
  END IF;
  IF EXISTS (SELECT 1 FROM public.fve_visita_ambiental WHERE version_formulario = 'HORECA-V3') AND
    (SELECT count(*) FROM public.fve_pregunta_ambiental WHERE codigo_formulario = 'HORECA-V3') <> 23 THEN
    RAISE EXCEPTION 'Hay visitas V3 con un formulario incompleto; no se alterara su historial';
  END IF;
END $$;
INSERT INTO public.fve_formulario_ambiental(codigo,nombre,vigente)
SELECT 'HORECA-V3', 'Guía de diagnóstico ambiental HORECA V3', false
WHERE NOT EXISTS (SELECT 1 FROM public.fve_formulario_ambiental WHERE codigo = 'HORECA-V3');
-- jsonb_populate_record mantiene los tipos originales de la tabla (jsonb/array, varchar, etc.).
INSERT INTO public.fve_pregunta_ambiental(codigo_formulario,numero,bloque,texto,tipo,opciones,opcional)
SELECT p.codigo_formulario,p.numero,p.bloque,p.texto,p.tipo,p.opciones,p.opcional
FROM fve_ambiental_v3_esperado e
CROSS JOIN LATERAL jsonb_populate_record(NULL::public.fve_pregunta_ambiental, to_jsonb(e) || jsonb_build_object('codigo_formulario','HORECA-V3')) p
WHERE NOT EXISTS (SELECT 1 FROM public.fve_pregunta_ambiental anterior WHERE anterior.codigo_formulario = 'HORECA-V3' AND anterior.numero = e.numero);
DO $$ BEGIN
  IF (SELECT count(*) FROM public.fve_pregunta_ambiental WHERE codigo_formulario = 'HORECA-V3') <> 23 OR
     EXISTS (SELECT 1 FROM fve_ambiental_v3_esperado e WHERE NOT EXISTS (
       SELECT 1 FROM public.fve_pregunta_ambiental p WHERE p.codigo_formulario='HORECA-V3' AND p.numero=e.numero AND
         p.bloque=e.bloque AND p.texto=e.texto AND p.tipo=e.tipo AND to_jsonb(p.opciones)=e.opciones AND p.opcional=e.opcional)) THEN
    RAISE EXCEPTION 'No se confirmaron los 23 criterios V3';
  END IF;
END $$;
UPDATE public.fve_formulario_ambiental SET vigente=false WHERE vigente=true AND codigo <> 'HORECA-V3';
UPDATE public.fve_formulario_ambiental SET vigente=true WHERE codigo='HORECA-V3' AND vigente IS DISTINCT FROM true;
DO $$ BEGIN
  IF (SELECT count(*) FROM public.fve_formulario_ambiental WHERE vigente=true) <> 1 OR
     NOT EXISTS (SELECT 1 FROM public.fve_formulario_ambiental WHERE vigente=true AND codigo='HORECA-V3') THEN
    RAISE EXCEPTION 'No se pudo activar unicamente la nueva version';
  END IF;
END $$;
SELECT bloque, count(*) AS preguntas, count(*) FILTER (WHERE NOT opcional) AS obligatorias
FROM public.fve_pregunta_ambiental WHERE codigo_formulario='HORECA-V3' GROUP BY bloque ORDER BY bloque;
COMMIT;
