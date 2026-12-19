# CRISTOBAL — Contexto del proyecto

SPA de gestión para Cristóbal, tienda de ropa masculina.
Respondeme siempre en español rioplatense, informal y directo.

**Empezá SIEMPRE tus respuestas con "Hola Tomi!,"** — es un canario para que yo sepa que estás leyendo este archivo.

**Respuestas cortas.** Decime: qué era el problema, qué se hizo, si quedó resuelto y qué falta (si falta algo). Nada más. Sin tablas de verificación, sin repetir lo que ya dijiste en el commit, sin explicar de más. Si algo necesita una explicación larga, preguntame antes de escribirla.

---

## Stack

- **Frontend:** JavaScript vanilla (sin framework, sin build step). HTML + CSS + JS plano.
- **Backend / DB:** Supabase (Postgres + Auth + Storage).
- **Hosting:** GitHub Pages. Lo que se mergea a `main` se publica.
- **Sin bundler ni transpilador:** el código que escribís es el que corre en el navegador.
- **Sin ES modules.** No hay un solo `import`/`export` en el repo: son `<script>` clásicos listados en `index.html`, todos compartiendo el scope global. Si escribís un `import`, rompe.
  - El orden de carga importa: `config.js` → `api.js` → `auth.js` → `filters.js` → `views/*.js` → `app.js`. Cada archivo puede usar lo que definieron los anteriores.
  - `app.js` va último, así que todo lo suyo (`toast`, `Router`, `State`, `cerrarModal`) existe recién en runtime, no al cargar. Por eso la capa de datos (`api.js`) **no puede llamar a `toast()` en tiempo de carga**: el feedback al usuario lo dispara `app.js` o la vista, después de chequear el `{ ok, error }` que devuelve `API`.
  - Archivo nuevo = agregarlo a mano al `index.html`, en la posición que corresponda.

## Estructura del repo

```
/index.html
/css/
  styles.css
/img/                # imágenes de categorías y prendas (fallback si no está Supabase Storage)
/js/
  config.js          # CONFIG (URL/key de Supabase, constantes de negocio: categorías, talles, colores, medios de pago)
  api.js             # capa de datos: SB (fetch crudo a la REST API de Supabase) + API (todos los métodos de negocio)
  auth.js            # login con PIN + sesión (sessionStorage)
  app.js             # router (Router.ir), estado global (State), carritos múltiples (Carritos), header
  filters.js         # barra de filtros reutilizable (usada por varias vistas)
  views/
    home.js
    ventas.js        # categorías → lista de productos → venta única / carrito
    stock.js         # categorías → cargar nuevo stock + gestionar existente
    cambios.js       # ventas de los últimos 30 días con su estado de cambio
    vouchers.js       # alta, alarmas de vencimiento, filtros
    historial.js      # ventas del último mes, con restaurar compra
    facturas.js       # ventas con débito/crédito/transferencia pendientes de facturar
    gastos.js         # gastos del local + resumen mensual
    caja.js            # conteo manual de billetes en efectivo
    cuentas.js         # cuenta corriente + señas de clientes
    informes.js        # analítica de ventas (sección privada, requiere código)
    pedidos.js         # prendas que la gente pide y el local no tiene
```

No hay `js/supabase.js`: el cliente centralizado es el objeto `SB` dentro de `js/api.js` (fetch directo a la REST API de PostgREST, con `apikey`/`Authorization` desde `CONFIG.SUPABASE_KEY`). No se usa la librería `@supabase/supabase-js`.

## Módulos principales

- **Productos / stock** — alta de stock por variante (código + talle + color + marca), con precio de venta y costo; agrupa lotes iguales y suma cantidades (`js/views/stock.js`, tabla `stock`).
- **Ventas** — venta por categoría → lista de productos → carrito (o venta única), con pago simple o dividido entre métodos y recargo por tarjeta configurable (`js/views/ventas.js`, tabla `ventas`).
- **Facturas** — emisión y listado de facturas para ventas con débito, crédito o transferencia.
- **Señas** — pagos parciales / anticipos sobre una venta; reserva stock y arma cuenta corriente asociada.
- **Carritos múltiples** — varios carritos abiertos en simultáneo (para atender más de un cliente a la vez), persistidos en `localStorage`.
- **Cambios** — intercambio de una prenda vendida por otra dentro de la ventana de `DIAS_CAMBIO` días; la venta original se marca "cambiada" en vez de anularse (`js/views/cambios.js`).
- **Vouchers** — saldo a favor o descuento generado por un cambio, con vencimiento y alarma (roja/amarilla) antes de vencer (`js/views/vouchers.js`).
- **Cuenta corriente** — deuda de un cliente por prendas que se llevó sin pagar del todo, con pagos parciales (`js/views/cuentas.js`).
- **Caja** — conteo manual de billetes en efectivo por denominación (`js/views/caja.js`).
- **Gastos** — gastos fijos y variables del local, con checklist mensual de obligatorios/opcionales (`js/views/gastos.js`).
- **Informes** — analítica de ventas y ganancias, sección privada detrás de un código (`js/views/informes.js`).
- **Prendas pedidas** — registro de lo que los clientes piden y el local no trae, para decidir qué comprar la próxima temporada (`js/views/pedidos.js`).

---

## Esquema de Supabase

Proyecto: `Cristobal_tsas` (ref `gsqvjfxybiyozgvfhdbn`, región `sa-east-1`, Postgres 17). Verificado contra la base real.

La app mapea columnas `snake_case` de la DB a campos `camelCase` en JS en `js/api.js` (funciones `*DeDB`). **No hay `venta_items` ni `productos`**: cada línea de una venta es una fila propia de `ventas` (no hay tabla de cabecera), y el catálogo es `stock`.

Todos los montos son `numeric` (pesos completos, no centavos). `fecha_hora`/`fecha`/`creada` son `timestamptz`; `inicio_cambio`, `limite_cambio`, `vencimiento` y `gastos.fecha` son `date` (sin hora).

| Tabla | PK | Columnas | Notas |
|---|---|---|---|
| `stock` | `id` (bigint identity) | `codigo, categoria, marca, talle, color, precio_venta, precio_costo, cantidad` | Una fila por variante+lote. `talle` es **text** (por eso el código hace `String(r.talle)`). Sin unique sobre la variante → ver "Cosas que se rompen seguido". |
| `stock_ingresos` | `id` (uuid) | `fecha, cantidad, codigo, categoria` | Log de entradas, solo para contar prendas ingresadas por mes en Informes. |
| `ventas` | `id` (text, ej. `V-1718…-0`) | `fecha_hora, codigo, marca, talle, color, cantidad, oferta, precio_base, precio_producto, precio_final, precio_costo, metodo_pago, pagos (jsonb), voucher_id, voucher_generado, inicio_cambio, limite_cambio, restaurada, cambiada, es_cambio, cambio_de, es_sena, sena_id` | `precio_costo` = costo al momento de vender (el margen histórico no cambia si después cambia el costo en stock). `cambio_de` puede tener **varios ids separados por coma**. Prefijos de id: `V-` venta, `VS-` venta generada por seña. |
| `vouchers` | `id` (text) | `tipo, monto, descuento, nombre, telefono, fecha, vencimiento, origen, avisado, usado, comprado, metodo_pago, pagado` | `tipo`: `"monto"` o `"descuento"`. `pagado` = lo que el cliente pagó realmente si `comprado=true`. |
| `facturas` | `id` (uuid) | `numero, venta_id, nombre, dni, telefono, tipo_tarjeta, banco, cuotas, monto, metodo_pago, facturada, fecha` | |
| `bancos` | `id` (uuid) | `nombre` **UNIQUE** | Se autocompleta desde las facturas; el insert duplicado se traga el error a propósito. |
| `senas` | `id` (text) | `fecha, nombre, telefono, total, estado` | `estado`: `activa` (default) / `cancelada`. |
| `sena_items` | `id` (bigint seq) | `sena_id → senas.id`, `codigo, marca, talle, color, cantidad, precio, oferta` | FK real. Índice en `sena_id`. No guarda costo. |
| `sena_pagos` | `id` (bigint seq) | `sena_id → senas.id`, `fecha, monto, metodo_pago` | FK real. Índice en `sena_id`. |
| `cuentas` | `id` (text) | `nombre, apellido, telefono, creada` | |
| `cuenta_items` | `id` (text) | `cuenta_id → cuentas.id`, `codigo, marca, talle, color, cantidad, precio, fecha, vencimiento, cambios (jsonb), inicio_cambio, es_diferencia` | FK real. `vencimiento` (date) es **NULL casi siempre**: solo se completa cuando se corre el vencimiento a mano desde la app. NULL = derivado (`fecha + DIAS_VENCIMIENTO_VOUCHER`). `cambios` = historial de cambios de esa prenda (la fila se reescribe al cambiarla, si no la vieja desaparece). `inicio_cambio` (date) = arranque de la ventana de cambio; NULL = se deriva de `fecha`. `es_diferencia` = la fila es una diferencia de precio anotada en la cuenta, no una prenda: suma deuda pero no se ofrece en Cambios ni repone stock al quitarla. |
| `cuenta_pagos` | `id` (text) | `cuenta_id → cuentas.id`, `monto, salda, metodo_pago, fecha` | FK real. `monto` = lo cobrado (con recargo si es tarjeta), `salda` = cuánto baja la deuda base. |
| `gastos` | `id` (text) | `concepto, monto, fecha, categoria, recurrente` | |
| `caja` | `denominacion` (int) | `cantidad` | Una fila por denominación (`DENOMINACIONES` en `config.js`). Se actualiza, nunca se insertan filas nuevas. |
| `config` | `clave` (text) | `valor` (text) | Ver abajo. |
| `prendas_pedidas` | `id` (text, ej. `PD-1796…`) | `prenda, talle, color, cantidad, fecha, creada` | Una fila por PEDIDO (evento), no por prenda: guardar un contador único perdería en qué temporada se pidió cada cosa. Agrupar es cosa de la vista. `talle`/`color` son NULL si no se especificaron. `fecha` es **date** (ya local, no pasa por `fechaLocalISO`). |

**Relaciones:** las únicas FKs declaradas son `sena_items`/`sena_pagos` → `senas` y `cuenta_items`/`cuenta_pagos` → `cuentas` (todas por `cuenta_id`/`sena_id`). El resto de los vínculos son **texto suelto sin FK ni índice**: `ventas.sena_id`, `ventas.voucher_id`, `ventas.cambio_de`, `ventas.voucher_generado` y `facturas.venta_id`. Nada garantiza que apunten a una fila existente — al borrar hay que limpiar a mano.

**Tabla `config`** (claves reales en la base): `PIN`, `CODIGO_PRIVADO`, `RecargoTarjeta`, `DiasCambio`, `DiasVencimientoVoucher`, `DiasAlarmaVoucher`, `DiasHistorialCambios`, `DiasHistorialVentas`.
Ojo: **el código solo lee `PIN`, `CODIGO_PRIVADO` y `RECARGO_TARJETA`** (en mayúsculas con guión bajo), y esa última clave **no existe** con ese nombre — ver "Cosas que se rompen seguido". Las claves `Dias*` no las lee nadie: la app usa las constantes hardcodeadas de `js/config.js`.

**Funciones:** `public.ajustar_stock(p_id bigint, p_delta integer)` suma o resta `stock.cantidad` de forma atómica y devuelve la cantidad que quedó (nunca baja de 0). Se llama desde `API.ajustarStock` vía `SB.rpc`. **No sumar stock leyendo y escribiendo desde el navegador**: así se perdían clicks cuando se tocaba +/− rápido.

**Storage:** un solo bucket, `prendas`, **público**. Las imágenes se suben como `{codigo}_{categoria}.png` (minúsculas, sin acentos ni espacios) con `x-upsert: true`. Nombre viejo `{codigo}.png` sigue funcionando por compatibilidad.

**RLS:** está **habilitado en las 16 tablas**, pero todas las políticas son `FOR ALL` con `USING (true)` y `WITH CHECK (true)` para el rol `anon` o `public`. O sea: RLS prendido pero **completamente abierto**, no filtra nada. Como la app es 100% front-end y la key publishable está hardcodeada en `js/config.js` (que se publica en GitHub Pages), cualquiera que abra el sitio puede leer, modificar y borrar toda la base desde la consola del navegador — incluido el `PIN` y el `CODIGO_PRIVADO` de la tabla `config`. El login por PIN es una barrera de UI, no de seguridad.

No hay migraciones versionadas (`supabase_migrations` vacío): todo cambio de esquema se hizo a mano en el dashboard y no queda registro en el repo.

<!-- Pendiente de decisión tuya (no es algo que se arregle escribiendo doc):
     si esto va a seguir siendo una app pública sin auth, al menos las columnas
     sensibles (config.PIN, config.CODIGO_PRIVADO, costos y márgenes) deberían
     dejar de ser legibles con la key anónima. -->

**Advisor de seguridad de Supabase:** marca que la función `public.rls_auto_enable()` es `SECURITY DEFINER` y puede ejecutarla `anon` vía `/rest/v1/rpc/rls_auto_enable`. No la llama nadie desde el front. [Doc](https://supabase.com/docs/guides/database/database-linter?lint=0028_anon_security_definer_function_executable)

---

## Convenciones de código

- Nombres de variables y funciones en **español** (`calcularTotal`, `productoSeleccionado`), igual que el resto del código.
- Nada de dependencias nuevas por CDN sin consultarme antes.
- Toda llamada a Supabase pasa por el objeto `SB` y los métodos de `API` en `js/api.js` (no hay librería `supabase-js`, es fetch directo a la REST API de PostgREST). No instanciar clientes sueltos ni pegarle a la REST API desde una vista.
- Manejo de errores: cada método de `API` devuelve `{ ok, error }` (nunca tira una excepción hacia la vista) — siempre chequear `res.ok` antes de usar el resultado y mostrar feedback al usuario (`toast(...)`), nunca fallar en silencio.
- Los montos se guardan como **decimal** (pesos ARS completos, ej. `18500`, no centavos) y se formatean con `Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' })` o el helper `formatPrecio()` de `js/api.js`.
- Fechas: los timestamps (`fecha_hora`) se guardan en UTC y se muestran en hora local de Argentina vía `fechaLocalISO()`/`mesLocalDe()` en `js/config.js`. Las fechas sin hora (ej. `inicio_cambio`, fecha de un gasto) ya están en formato local `yyyy-mm-dd` y NO deben pasar por esas funciones (se correrían un día).

## Identidad visual

Respetá siempre estos tokens. No inventes colores ni tipografías.

```css
--evergreen:   #041F1E;
--coffee-bean: #0F060B;
--pale-oak:    #DCCAAC;
--platinum:    #E9E9ED;
--ash-brown:   #6A574E;
```

- **Display / títulos:** Cinzel SemiBold
- **Cuerpo:** Jost
- **Isotipo:** monograma ancla + C, **siempre rotado 45°**

---

## Cómo trabajar en este repo

1. Antes de tocar código, leé los archivos involucrados. No asumas la implementación.
2. Cambios chicos y enfocados. Un problema por vez.
3. Después de cada cambio funcional, verificá el flujo completo afectado (ej.: si tocás señas, revisá venta → seña → factura).
4. No refactorices archivos que no te pedí tocar.
5. **Preguntá antes de hacer el cambio, no después.** Una vez que las dudas están resueltas y el cambio está verificado, commiteá y pusheá a `main` sin pedir una segunda confirmación. El mensaje de commit tiene que decir qué cambia, porque se publica en producción automáticamente.
6. **El commit cubre el código, no la base.** Un `git revert` deshace cualquier cambio de este repo, pero Supabase queda afuera: datos y esquema no están versionados acá. Antes de borrar o modificar filas en producción, guardá un backup de lo que vas a tocar (ej. un `SELECT` con las filas exactas) y mostrámelo — eso sí necesita confirmación explícita, siempre.

## Cosas que se rompen seguido

Nada pendiente por ahora. Los síntomas que estaban acá ya se resolvieron (ver arriba) — ir agregando los nuevos que aparezcan.

### YA ARREGLADO (no volver a diagnosticar esto)

- **Cambio de una prenda de una línea con varias unidades** (15/12, `5b59901`). Una línea de `ventas` con `cantidad > 1` (ej. 2 remeras iguales) es **una sola fila con el precio de todas juntas**. Cambios la trataba como un bloque: si el cliente volvía con una, se le acreditaba el valor de las dos, volvían las dos al stock y la línea quedaba `cambiada` entera (la que se quedaba perdía el derecho a cambio). Ahora cada fila tiene un selector "Devuelve N de M" (por defecto 1) y, si la devolución es parcial, `API.partirVentaDevuelta` **parte la fila en dos**: la original se queda con lo devuelto y lleva la marca (`cambiada` o `voucher_generado`), y las unidades que el cliente conserva pasan a una fila nueva de la MISMA venta (`V-123-0` → `V-123-<n>` libre) con su ventana de cambio intacta. Los precios se reparten proporcionalmente: **la plata del día no se mueve**. Vale igual para el botón de "cambiar por voucher". Prendas de cuenta corriente y señas quedaron afuera a propósito: hoy no hay ninguna con `cantidad > 1`.

- **Confirmar venta se quedaba mudo para siempre** (07/11, `8df8c9d`). Ningún `fetch` tenía timeout: con la conexión colgada el `await` no volvía nunca, el botón quedaba en "Procesando...", no salía ni un error y no se grababa nada. Ahora todo pasa por `SB.pedir()`, que corta a los 20s (60s para imágenes) y tira `ErrorDeRed`. **Si una escritura falla por red, el resultado es INCIERTO**: `registrarVenta` le pregunta a la base si las filas quedaron antes de devolver el stock, porque reintentar a ciegas le cobraba dos veces al cliente. Los datos de factura se guardan en `localStorage` mientras se tipean (clave `cristobal_factura_borrador`, viven 12 h).

- **Corte de 1000 filas de PostgREST** (13/09, `ab24986`). Cortaba TODA respuesta en 1000 sin avisar. Con `stock` en 1023 filas, lo que ordenaba después de `VIL1202` era invisible para la app, y `agregarStock` creaba una fila nueva cada vez porque no encontraba la variante. `SB.select` ahora pagina con el header `Range`. **Si algo "no se guarda" o un número no cuadra, chequear primero si esa tabla pasó las 1000 filas** — `ventas` viene en 549 y va camino.
- **Duplicados en `stock`** (13/09, `ebea693` + limpieza en la base). `agregarStock` matcheaba por precio, así que un lote a otro costo abría fila aparte y después igualar precios dejaba duplicados exactos. Ahora es **una fila por `codigo+talle+color+categoria`**, con índice único `stock_variante_unica` que lo impide de raíz. `consolidarStock` agrupa con la misma clave.
- **`RECARGO_TARJETA` no se leía de la base** (18/08, `f266773`). La clave en `config` se llama `RecargoTarjeta` y el código pedía `RECARGO_TARJETA`. Ya corregido, y ahora avisa con un toast si falla la lectura.
- **Filtros de talle y color** (13/09, `b4d262f`). Los desplegables de cada fila se armaban con TODAS las variantes ignorando el filtro, así que filtrando "42" se veía una prenda en 38. Con filtro puesto ahora solo ofrecen lo filtrado, los dos filtros juntos exigen la MISMA variante, y en Ventas además se exige stock > 0.
- **Detalle de cambios y vouchers en el historial** (13/09, `7d12402`). `cambio_de` puede traer varios ids separados por coma y se usaba el string entero como clave; además un cambio puede generar varias ventas nuevas y el índice guardaba solo la última. Ahora cada origen guarda una lista. En vouchers, el `origen` se muestra en castellano con la marca de la prenda, y los "Saldo de VCH-…" se resuelven al voucher del que salieron.
- **Espaciado de las tarjetas** (18/08, `fa13e7c` + `d871c59`). Las filas que reusan `.crow` tenían su grilla pisada. Ojo: **`.crow` define 5 columnas**; si agregás un botón o dato a una fila, metelo en un contenedor existente (`.c-acts`, `.v-actions`, `.c-meta`) o dale grilla propia DESPUÉS de `.crow` en el CSS.

### Diagnóstico viejo (contexto de por qué se rompía)

**1. Filas duplicadas en `stock` — explica la variación de disponibles.**
`stock` no tiene ningún índice único sobre la variante: la única restricción es la PK `id`. Nada impide dos filas idénticas. Hoy hay **9 variantes con 2 filas cada una**, iguales en *todos* los campos (código, talle, color, categoría, marca, precio_venta, precio_costo) — no son lotes distintos. Ejemplos:

| codigo | talle | color | ids | cantidades |
|---|---|---|---|---|
| `MBE0605` | 44 | Celeste | 821, 901 | 1 + 1 = 2 |
| `BBR0211` | XL | Negro | 840, 863 | 0 + 1 = 1 |

Por qué el número baila: `consolidarStock()` ([js/app.js:473](js/app.js:473)) suma las filas duplicadas **al leer**, así que la UI muestra el total combinado; pero `ajustarStockPorVariante()` ([js/api.js:304](js/api.js:304)) descuenta recorriendo las filas de a una, y `agregarStock()` ([js/api.js:244](js/api.js:244)) busca una fila que matchee variante **y ambos precios** para sumarle. Según cuál fila quede en cero, el disponible que ves y el que hay realmente se separan. Los commits recientes (`fIX DUPLICADOS`, `Fix duplicado v2`, `v3`) atacaron el síntoma en el front; la causa de raíz es que la base los permite.

**2. `RECARGO_TARJETA` nunca se lee de la base — el recargo configurable no funciona.**
`cargarRecargoTarjeta()` ([js/api.js:191](js/api.js:191)) consulta `clave=eq.RECARGO_TARJETA`, pero en `config` la clave se llama **`RecargoTarjeta`**. Verificado: 0 filas con el nombre que busca el código, 1 con el que existe. PostgREST compara texto sensible a mayúsculas, así que nunca matchea, la función devuelve `{ok:false}` y `iniciarApp()` ([js/app.js:463](js/app.js:463)) ignora el resultado sin avisar. Consecuencia: **siempre se usa el 0.25 hardcodeado de [js/config.js:30](js/config.js:30)**, y cambiar el valor en el dashboard de Supabase no tiene ningún efecto. El recargo se aplica en ventas, cambios y cuenta corriente.

Las otras claves de `config` (`DiasCambio`, `DiasVencimientoVoucher`, `DiasAlarmaVoucher`, `DiasHistorialCambios`, `DiasHistorialVentas`) directamente no las lee nadie: son filas muertas y la app usa las constantes de `js/config.js`.

**3. Vínculos sin FK.** `facturas.venta_id`, `ventas.voucher_id`, `ventas.sena_id` y `ventas.cambio_de` son texto sin foreign key. Si se borra la fila apuntada quedan referencias colgadas y las vistas que las resuelven muestran el registro sin detalle — probablemente relacionado con los síntomas de historial de cambios y de vouchers "sin descripción ni detalle".

## Comandos

```bash
# Servidor local (elegí uno)
python3 -m http.server 8000
# o
npx serve .
```

No hay build, migraciones ni scripts de deploy: es HTML/CSS/JS estático servido tal cual por GitHub Pages. "Deploy" es mergear a `main` (`git push`) y GitHub Pages publica automáticamente. Los cambios de esquema en Supabase se hacen a mano desde el dashboard (no están versionados en el repo).
