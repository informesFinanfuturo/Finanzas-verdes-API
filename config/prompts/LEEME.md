# Catálogo de prompts de Finanzas Verdes

- `catalogoPrompts.js`: instrucciones activas, esquemas JSON, composición y registro de versiones.
- `historico/catalogo.v1.js`: copia íntegra de las instrucciones previas a este parche.
- `historico/crawler.v1.txt`: copia byte a byte del prompt existente del analizador web, realizada por el instalador; su original se conserva.

| Prompt | Versión activa | Versión anterior | Cambio |
| --- | --- | --- | --- |
| Identificación de activos | 1.0.0 | 1.0.0 | Reubicación sin cambiar texto |
| Lectura de facturas | 1.2.0 | 1.1.0 | Excepción autorizada para Aguas de Manizales (barra Act histórica) |
| Diagnóstico | 2.0.0 | 1.0.0 | Identificadores y coherencia numérica; campos id_activo/id_item en evidencia |
| Búsqueda de referencias (ambos servicios) | 1.0.0 | 1.0.0 | Reubicación sin cambiar texto |
| Análisis web recuperado (crawler) | 1.0.0 | 1.0.0 | Copia del archivo original, sin cambiar texto |
| Formato común JSON | 1.0.0 | 1.0.0 | Reubicación sin cambiar texto |

Fecha: 2026-11-27. No se cambian modelos, herramientas, parámetros de generación ni prompts adicionales.

Toda modificación futura debe conservar una copia de la versión anterior en `historico/`, actualizar la versión correspondiente y documentar las diferencias. Los diagnósticos nuevos registran `version_prompt_diagnostico` en métricas; los históricos no se reescriben. Las instrucciones de crawler se leen desde la copia versionada. No hay credenciales ni información de empresas en este catálogo.

## 2026-11-27: lectura de facturas 1.1.0

`historico/catalogo.v2.js` conserva íntegramente el catálogo anterior (lectura 1.0.0 y diagnóstico 2.0.0). Solo se agrega la instrucción aprobada y el campo `consumo.meses_anteriores` a lecturaFactura. Se conservan todas las demás reglas, esquemas y modelos. Los análisis nuevos registran `consumo.version_prompt_lectura_factura`; el dato identifica la última extracción y no se agrega retrospectivamente a registros históricos. El valor neto del consumo, tarifa y exclusiones permanecen intactos.

## 2026-11-28: lectura de facturas 1.2.0

`historico/catalogo.v3.js` conserva byte a byte el catálogo anterior (lectura 1.1.0). Se agrega exclusivamente la excepción autorizada para el gráfico de Aguas de Manizales. No se altera el esquema JSON, ni el valor neto, la tarifa, las exclusiones, los modelos ni otros prompts. Los análisis nuevos registran la versión 1.2.0 mediante el mecanismo existente.
