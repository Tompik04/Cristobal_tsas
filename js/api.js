/* ============================================================
   API — CRISTOBAL (Supabase)
   ============================================================
   Capa de datos. Habla con Supabase vía su API REST.
   Mantiene los mismos métodos que usaba la app con Apps Script,
   así el resto del código no cambia.

   Si MODO_PRUEBA = true, usa datos de ejemplo en memoria (mock).
   ============================================================ */

// Falla de conexion: el pedido no salio, o salio y no sabemos que contesto el
// servidor. Se distingue de un error del servidor (que respondio y dijo que no)
// porque ante la duda una escritura NO se puede reintentar a ciegas.
class ErrorDeRed extends Error {
  constructor(mensaje) { super(mensaje); this.name = "ErrorDeRed"; this.esDeRed = true; }
}

// Texto corto y en castellano para mostrarle al usuario.
function mensajeDeError(e) {
  if (e && e.esDeRed) return e.message;
  return String(e && e.message ? e.message : e);
}

const SB = {
  url: () => CONFIG.SUPABASE_URL + "/rest/v1",
  headers: () => ({
    "apikey": CONFIG.SUPABASE_KEY,
    "Authorization": "Bearer " + CONFIG.SUPABASE_KEY,
    "Content-Type": "application/json",
  }),

  // Tope de filas que devuelve PostgREST por respuesta (max-rows del servidor).
  // Es del servidor, no del código: no se puede subir desde acá.
  PAGINA: 1000,

  // Un fetch sin timeout espera PARA SIEMPRE. Si la conexion se cuelga (wifi
  // malo, Supabase lento), el await nunca vuelve: el boton se queda en
  // "Procesando..." y no aparece ni un error. Paso en produccion con una venta
  // con tarjeta (7/11/26): no se grabo nada y la pantalla quedo muda.
  TIMEOUT_MS: 20000,
  TIMEOUT_SUBIDA_MS: 60000, // subir una imagen puede tardar bastante mas

  // fetch con corte por tiempo. Cualquier falla de conexion sale como ErrorDeRed,
  // para que quien escribe sepa que el resultado es INCIERTO y no reintente solo.
  async pedir(url, opts, ms) {
    const tope = ms || this.TIMEOUT_MS;
    const ctrl = new AbortController();
    const reloj = setTimeout(() => ctrl.abort(), tope);
    try {
      return await fetch(url, Object.assign({}, opts || {}, { signal: ctrl.signal }));
    } catch (e) {
      throw new ErrorDeRed(e && e.name === "AbortError"
        ? "El servidor no respondio en " + Math.round(tope / 1000) + " segundos."
        : "No se pudo conectar con el servidor.");
    } finally {
      clearTimeout(reloj);
    }
  },

  // GET con filtros (querystring tipo PostgREST).
  //
  // OJO: PostgREST corta TODA respuesta en PAGINA filas, en silencio y sin error.
  // Con stock en 1023 filas, getStock() pedía "order=codigo" y recibía solo las
  // primeras 1000: todo lo que empezaba con W quedaba afuera y la app no lo veía
  // (y agregarStock, que también leía la tabla entera, no encontraba esas filas
  // y creaba una nueva cada vez que se cargaba la misma prenda).
  // Por eso se pagina con el header Range hasta que un lote viene incompleto.
  async select(tabla, query) {
    const q = query ? "?" + query : "";
    const filas = [];
    let desde = 0;
    // tope de seguridad para no quedar en un loop infinito si el server repite lotes
    for (let vuelta = 0; vuelta < 100; vuelta++) {
      const res = await this.pedir(this.url() + "/" + tabla + q, {
        headers: Object.assign(this.headers(), {
          "Range-Unit": "items",
          "Range": desde + "-" + (desde + this.PAGINA - 1),
        }),
      });
      // 206 = Partial Content, la respuesta normal cuando se pide un Range
      if (!res.ok && res.status !== 206) throw new Error("select " + tabla + ": " + res.status);
      const lote = await res.json();
      if (!Array.isArray(lote)) return lote; // respuestas que no son lista (ej. count)
      filas.push(...lote);
      if (lote.length < this.PAGINA) break; // último lote: ya vino todo
      desde += this.PAGINA;
    }
    return filas;
  },
  // INSERT
  async insert(tabla, filas) {
    const res = await this.pedir(this.url() + "/" + tabla, {
      method: "POST",
      headers: Object.assign(this.headers(), { "Prefer": "return=representation" }),
      body: JSON.stringify(filas),
    });
    if (!res.ok) throw new Error("insert " + tabla + ": " + res.status + " " + (await res.text()));
    return res.json();
  },
  // UPDATE con filtro
  async update(tabla, query, cambios) {
    const res = await this.pedir(this.url() + "/" + tabla + "?" + query, {
      method: "PATCH",
      headers: Object.assign(this.headers(), { "Prefer": "return=representation" }),
      body: JSON.stringify(cambios),
    });
    if (!res.ok) throw new Error("update " + tabla + ": " + res.status + " " + (await res.text()));
    return res.json();
  },
  // DELETE con filtro
  async remove(tabla, query) {
    const res = await this.pedir(this.url() + "/" + tabla + "?" + query, {
      method: "DELETE",
      headers: this.headers(),
    });
    if (!res.ok) throw new Error("delete " + tabla + ": " + res.status);
    return true;
  },
  // Llama una función de Postgres (endpoint /rpc/). Sirve para operaciones que
  // tienen que resolverse en la base y no en el navegador, como sumar stock sin
  // leerlo antes.
  async rpc(fn, args) {
    const res = await this.pedir(this.url() + "/rpc/" + fn, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(args || {}),
    });
    if (!res.ok) throw new Error("rpc " + fn + ": " + res.status + " " + (await res.text()));
    return res.json();
  },

  // UPSERT (insertar o actualizar si existe la clave única)
  async upsert(tabla, filas, onConflict) {
    const oc = onConflict ? "?on_conflict=" + onConflict : "";
    const res = await this.pedir(this.url() + "/" + tabla + oc, {
      method: "POST",
      headers: Object.assign(this.headers(), { "Prefer": "resolution=merge-duplicates,return=representation" }),
      body: JSON.stringify(filas),
    });
    if (!res.ok) throw new Error("upsert " + tabla + ": " + res.status + " " + (await res.text()));
    return res.json();
  },

  // ---- Storage (imágenes) ----
  // sube (o reemplaza) un archivo en el bucket 'prendas'
  async subirImagen(nombre, file) {
    const url = CONFIG.SUPABASE_URL + "/storage/v1/object/prendas/" + nombre;
    const res = await this.pedir(url, {
      method: "POST",
      headers: {
        "apikey": CONFIG.SUPABASE_KEY,
        "Authorization": "Bearer " + CONFIG.SUPABASE_KEY,
        "Content-Type": file.type || "image/png",
        "x-upsert": "true", // reemplaza si ya existe
      },
      body: file,
    }, this.TIMEOUT_SUBIDA_MS);
    if (!res.ok) throw new Error("subirImagen: " + res.status + " " + (await res.text()));
    return true;
  },
  // URL pública de una imagen del bucket
  urlImagen(nombre) {
    return CONFIG.SUPABASE_URL + "/storage/v1/object/public/prendas/" + nombre;
  },
};

/* ---------- Mapeo entre columnas de la DB y campos de la app ----------
   La DB usa snake_case (precio_venta). La app usa camelCase (precio).
   Estas funciones traducen en ambos sentidos.                          */

function stockDeDB(r) {
  return {
    id: r.id, codigo: r.codigo, categoria: r.categoria, marca: r.marca,
    talle: String(r.talle), color: r.color,
    precio: Number(r.precio_venta) || 0, costo: Number(r.precio_costo) || 0,
    cantidad: Number(r.cantidad) || 0,
  };
}
function ventaDeDB(r) {
  return {
    id: r.id, fechaHora: normalizarFechaISO(r.fecha_hora), codigo: r.codigo, marca: r.marca,
    talle: String(r.talle), color: r.color, cantidad: Number(r.cantidad) || 0,
    oferta: Number(r.oferta) || 0,
    precioBase: Number(r.precio_base) || 0, precioFinal: Number(r.precio_final) || 0,
    precioProducto: r.precio_producto != null ? Number(r.precio_producto) : null,
    // costo unitario guardado al vender. NULL en ventas viejas (antes de esta columna):
    // en ese caso el informe cae al costo actual del stock como antes.
    precioCosto: r.precio_costo != null ? Number(r.precio_costo) : null,
    metodoPago: r.metodo_pago, voucherId: r.voucher_id,
    pagos: r.pagos || null,
    inicioCambio: r.inicio_cambio, limiteCambio: r.limite_cambio,
    restaurada: !!r.restaurada,
    voucherGenerado: r.voucher_generado || null,
    cambiada: !!r.cambiada,
    esCambio: !!r.es_cambio,
    cambioDe: r.cambio_de || null,
    esSena: !!r.es_sena,
    senaId: r.sena_id || null,
  };
}
// Supabase devuelve timestamps como "2026-06-22 00:55:00+00" (con espacio).
// Algunos navegadores no lo parsean como UTC. Lo pasamos a ISO válido.
function normalizarFechaISO(s) {
  if (!s) return s;
  let v = String(s).replace(" ", "T");
  // "+00" -> "+00:00" ; si no tiene zona y no termina en Z, asumir UTC
  if (/[+-]\d{2}$/.test(v)) v += ":00";
  if (!/[zZ]|[+-]\d{2}:\d{2}$/.test(v)) v += "Z";
  return v;
}
function facturaDeDB(r) {
  return {
    id: r.id, numero: r.numero, fecha: normalizarFechaISO(r.fecha),
    ventaId: r.venta_id, nombre: r.nombre || "", dni: r.dni || "", telefono: r.telefono || "",
    tipoTarjeta: r.tipo_tarjeta || "", banco: r.banco || "",
    cuotas: Number(r.cuotas) || 1, monto: Number(r.monto) || 0,
    metodoPago: r.metodo_pago || "", facturada: !!r.facturada,
  };
}

function voucherDeDB(r) {
  return {
    id: r.id, tipo: r.tipo, monto: Number(r.monto) || 0, descuento: Number(r.descuento) || 0,
    nombre: r.nombre, telefono: String(r.telefono || ""),
    fecha: normalizarFechaISO(r.fecha), vencimiento: r.vencimiento, origen: r.origen,
    avisado: !!r.avisado, usado: !!r.usado,
    comprado: !!r.comprado, metodoPago: r.metodo_pago || null,
    // lo que el cliente pagó (ingreso real). NULL en vouchers viejos:
    // se asume que pagó el monto completo si fue comprado, 0 si es saldo a favor.
    pagado: r.pagado != null ? Number(r.pagado) : ((!!r.comprado) ? (Number(r.monto) || 0) : 0),
  };
}
function gastoDeDB(r) {
  return {
    id: r.id, concepto: r.concepto, monto: Number(r.monto) || 0,
    fecha: r.fecha, categoria: r.categoria, recurrente: !!r.recurrente,
  };
}

// Una fila = UN pedido de un cliente por algo que no tenemos.
// `fecha` es date (sin hora): ya viene local, no pasa por fechaLocalISO().
function pedidoDeDB(r) {
  return {
    id: r.id, prenda: r.prenda, talle: r.talle || "", color: r.color || "",
    cantidad: Number(r.cantidad) || 0, fecha: r.fecha,
  };
}

const API = {
  // ---------- LOGIN ----------
  async login(pin) {
    if (CONFIG.MODO_PRUEBA) return { ok: pin === CONFIG.PIN_PRUEBA };
    try {
      const rows = await SB.select("config", "clave=eq.PIN&select=valor");
      const real = rows.length ? String(rows[0].valor) : "1234";
      return { ok: String(pin) === real };
    } catch (e) {
      return { ok: false, error: mensajeDeError(e) };
    }
  },

  // validar el código del modo privado (ver datos históricos)
  async validarCodigoPrivado(codigo) {
    if (CONFIG.MODO_PRUEBA) return { ok: codigo === "0000" };
    try {
      const rows = await SB.select("config", "clave=eq.CODIGO_PRIVADO&select=valor");
      const real = rows.length ? String(rows[0].valor) : "0000";
      return { ok: String(codigo) === real };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // lee el recargo de tarjeta desde la tabla config de Supabase y actualiza CONFIG.
  // Acepta el valor como porcentaje (25) o como fracción (0.25).
  // OJO: la clave en la tabla config se llama "RecargoTarjeta" (no RECARGO_TARJETA).
  // PostgREST compara texto sensible a mayúsculas: si no coincide, no matchea nunca
  // y la app se queda en silencio con el valor por defecto de config.js.
  async cargarRecargoTarjeta() {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      const rows = await SB.select("config", "clave=eq.RecargoTarjeta&select=valor");
      if (!rows.length) return { ok: false, error: "No existe la clave RecargoTarjeta en config" };
      let v = Number(rows[0].valor);
      if (isNaN(v) || v < 0) return { ok: false, error: "Valor inválido: " + rows[0].valor };
      // si viene como 25 (porcentaje), pasarlo a 0.25; si ya viene 0.25, dejarlo
      if (v > 1) v = v / 100;
      CONFIG.RECARGO_TARJETA = v;
      return { ok: true, recargo: v };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---------- STOCK ----------
  async getStock() {
    if (CONFIG.MODO_PRUEBA) return this._mock("getStock", {});
    try {
      const rows = await SB.select("stock", "select=*&order=codigo");
      return { ok: true, stock: rows.map(stockDeDB) };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async agregarStock(items) {
    if (CONFIG.MODO_PRUEBA) return this._mock("agregarStock", { items });
    try {
      // traer stock actual para sumar cantidades a lo existente.
      // El order=id no es cosmético: sin un orden estable, paginar con Range
      // puede repetir o saltear filas entre lote y lote.
      const actual = await SB.select("stock", "select=*&order=id");
      // unificar items repetidos del MISMO lote (misma variante y precios) para no
      // crear filas duplicadas: si la variante viene 2 veces, se suma la cantidad.
      const mapa = new Map();
      // resuelve la categoría de un item de forma robusta:
      // 1) la que trae el item (si es una categoría real, no "__TODOS__" ni vacía)
      // 2) la de una fila de stock existente del MISMO código (hereda su categoría)
      // 3) la derivada del número del código
      const resolverCat = (it) => {
        if (it.categoria && it.categoria !== "__TODOS__" && it.categoria !== "—") return it.categoria;
        const ex = actual.find((r) => r.codigo === it.codigo && r.categoria && r.categoria !== "—");
        if (ex) return ex.categoria;
        return categoriaDeCodigo(it.codigo);
      };
      for (const it of items) {
        const cat = resolverCat(it);
        // la clave NO incluye precios: una prenda = una fila, sin importar a qué
        // precio entró el lote (ver el bloque de agrupación de abajo)
        const key = [it.codigo, it.talle, it.color, cat].join("|");
        if (mapa.has(key)) {
          mapa.get(key).cantidad += Number(it.cantidad) || 0;
        } else {
          mapa.set(key, { ...it, categoria: cat, cantidad: Number(it.cantidad) || 0 });
        }
      }
      const itemsUnicos = [...mapa.values()];
      const ingresos = []; // log de lo que entró (por atrás, para el conteo mensual)
      for (const it of itemsUnicos) {
        const cat = it.categoria;
        // UNA FILA POR VARIANTE: código + talle + color + categoría.
        // Antes el match incluía los precios, así que un lote a distinto costo
        // creaba una fila aparte. Después, editar el precio del modelo igualaba
        // las dos filas y quedaban duplicados exactos: la pantalla los sumaba al
        // leer pero vender o borrar tocaba una sola, y el disponible se iba.
        // El costo histórico no se pierde: ventas.precio_costo guarda el costo
        // con el que se vendió cada prenda.
        const ex = actual.find((r) =>
          r.codigo === it.codigo &&
          String(r.talle) === String(it.talle) &&
          r.color === it.color &&
          r.categoria === cat);
        if (ex) {
          // se suma la cantidad y los precios quedan en los del último lote
          await SB.update("stock", "id=eq." + ex.id, {
            cantidad: (Number(ex.cantidad) || 0) + Number(it.cantidad),
            precio_venta: Number(it.precio),
            precio_costo: Number(it.costo),
          });
        } else {
          await SB.insert("stock", [{
            codigo: it.codigo, categoria: cat, marca: it.marca,
            talle: it.talle, color: it.color,
            precio_venta: it.precio, precio_costo: it.costo, cantidad: it.cantidad,
          }]);
        }
        ingresos.push({ fecha: new Date().toISOString(), cantidad: Number(it.cantidad) || 0, codigo: it.codigo, categoria: cat });
      }
      // log de ingresos: es secundario, si falla NO rompe la carga de stock (ya se hizo)
      try { if (ingresos.length) await SB.insert("stock_ingresos", ingresos); }
      catch (e) { console.error("No se pudo registrar el log de ingresos de stock:", e); }
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ajusta la cantidad de una fila específica por su id
  // Ajusta la cantidad de una fila. La suma la hace la BASE, no el navegador.
  // Antes se leía la cantidad, se sumaba acá y se escribía: tocando +/- rápido,
  // varias llamadas leían el mismo número viejo y la última pisaba a las otras,
  // así que se perdían clicks. Devuelve la cantidad que quedó realmente.
  async ajustarStock(id, delta) {
    if (CONFIG.MODO_PRUEBA) return this._mock("ajustarStock", {});
    try {
      const filas = await SB.rpc("ajustar_stock", { p_id: Number(id), p_delta: Number(delta) });
      if (!filas || !filas.length) return { ok: false, error: "No encontrado" };
      return { ok: true, cantidad: Number(filas[0].cantidad) || 0 };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // lee el log de ingresos de stock (para contar cuántas prendas entraron por mes)
  async getIngresosStock() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, ingresos: [] };
    try {
      const rows = await SB.select("stock_ingresos", "select=*&order=fecha");
      return {
        ok: true,
        ingresos: rows.map((r) => ({
          fecha: normalizarFechaISO(r.fecha), cantidad: Number(r.cantidad) || 0,
          codigo: r.codigo, categoria: r.categoria,
        })),
      };
    } catch (e) { return { ok: false, ingresos: [] }; }
  },

  // ajusta stock por variante (codigo+talle+color) cuando no se tiene el id.
  // Para descontar: resta de las filas con stock (puede haber varios lotes).
  // Para sumar: suma a la primera fila que coincida.
  // Ajusta el stock de una variante. `ref` (opcional) trae datos por si hay que
  // recrear la fila: cuando se repone una prenda cuya fila fue eliminada (llegó a 0),
  // antes fallaba en silencio y la prenda no volvía nunca al stock.
  async ajustarStockPorVariante(codigo, talle, color, delta, ref) {
    if (CONFIG.MODO_PRUEBA) return this._mock("ajustarStockPorVariante", {});
    try {
      const q = "codigo=eq." + enc(codigo) + "&talle=eq." + enc(talle) + "&color=eq." + enc(color);
      const rows = await SB.select("stock", "select=*&" + q + "&order=id");

      if (!rows.length) {
        // No existe la fila de esa variante.
        if (delta <= 0) return { ok: false, error: "No encontrado" };
        // Se está reponiendo: hay que crearla.
        // Se copian categoría/precios de otra fila del mismo código, si existe.
        const hermanas = await SB.select("stock", "select=*&codigo=eq." + enc(codigo) + "&order=id");
        const base = hermanas.length ? hermanas[0] : null;
        const fila = {
          codigo,
          talle: String(talle),
          color,
          cantidad: delta,
          categoria: (base && base.categoria) || (ref && ref.categoria) || categoriaDeCodigo(codigo) || "",
          marca: (base && base.marca) || (ref && ref.marca) || "",
          precio_venta: Number(base ? base.precio_venta : (ref && ref.precio) || 0) || 0,
          precio_costo: Number(base ? base.precio_costo : (ref && ref.costo) || 0) || 0,
        };
        await SB.insert("stock", [fila]);
        return { ok: true, creada: true };
      }

      if (delta < 0) {
        let quitar = -delta;
        for (const r of rows) {
          if (quitar <= 0) break;
          const actual = Number(r.cantidad) || 0;
          const q2 = Math.min(actual, quitar);
          if (q2 > 0) { await SB.update("stock", "id=eq." + r.id, { cantidad: actual - q2 }); quitar -= q2; }
        }
        // si sobró para quitar, no había stock suficiente en las filas de esa variante.
        // No dejamos el stock negativo (queda en 0), pero avisamos para no ocultar el faltante.
        if (quitar > 0) return { ok: true, faltante: quitar };
      } else {
        const r = rows[0];
        await SB.update("stock", "id=eq." + r.id, { cantidad: (Number(r.cantidad) || 0) + delta });
      }
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // Descuenta stock SOLO si alcanza, bloqueando la fila en la base.
  // Es lo que impide que dos dispositivos vendan la misma última prenda: la
  // segunda llamada espera a la primera y ve la cantidad ya descontada.
  // Devuelve { ok, exito, disponible }: `ok` es si la llamada funcionó,
  // `exito` es si había stock suficiente.
  async descontarStock(codigo, talle, color, cantidad) {
    if (CONFIG.MODO_PRUEBA) return { ok: true, exito: true, disponible: 99 };
    try {
      const filas = await SB.rpc("descontar_stock", {
        p_codigo: codigo, p_talle: String(talle), p_color: color, p_cantidad: Number(cantidad),
      });
      const r = (filas && filas[0]) || { exito: false, disponible: 0 };
      return { ok: true, exito: !!r.exito, disponible: Number(r.disponible) || 0 };
    } catch (e) { return { ok: false, error: mensajeDeError(e), esDeRed: !!(e && e.esDeRed) }; }
  },

  // elimina una fila específica por su id
  async eliminarStock(id) {
    if (CONFIG.MODO_PRUEBA) return this._mock("eliminarStock", {});
    try {
      await SB.remove("stock", "id=eq." + enc(id));
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // actualiza precios de TODAS las filas de un código+categoría (precio del modelo)
  async actualizarPrecio(codigo, precio, costo, categoria) {
    if (CONFIG.MODO_PRUEBA) return this._mock("actualizarPrecio", {});
    try {
      let q = "codigo=eq." + enc(codigo);
      if (categoria) q += "&categoria=eq." + enc(categoria);
      await SB.update("stock", q, { precio_venta: precio, precio_costo: costo });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // edita una fila específica de stock por su id (marca, código, precios)
  async editarStockFila(id, campos) {
    if (CONFIG.MODO_PRUEBA) return this._mock("editarStockFila", {});
    try {
      const c = {};
      if (campos.codigo != null) c.codigo = campos.codigo;
      if (campos.marca != null) c.marca = campos.marca;
      if (campos.precio != null) c.precio_venta = campos.precio;
      if (campos.costo != null) c.precio_costo = campos.costo;
      if (Object.keys(c).length) await SB.update("stock", "id=eq." + enc(id), c);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // edita marca y/o código de TODAS las filas de un código+categoría
  async editarDatosCodigo(codigoViejo, categoria, nuevo) {
    if (CONFIG.MODO_PRUEBA) return this._mock("editarDatosCodigo", {});
    try {
      let q = "codigo=eq." + enc(codigoViejo);
      if (categoria) q += "&categoria=eq." + enc(categoria);
      const campos = {};
      if (nuevo.codigo != null) campos.codigo = nuevo.codigo;
      if (nuevo.marca != null) campos.marca = nuevo.marca;
      if (nuevo.precio != null) campos.precio_venta = nuevo.precio;
      if (nuevo.costo != null) campos.precio_costo = nuevo.costo;
      if (Object.keys(campos).length) await SB.update("stock", q, campos);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---------- VENTAS ----------
  async registrarVenta(lineas, pago, det) {
    if (CONFIG.MODO_PRUEBA) return this._mock("registrarVenta", { lineas, metodoPago: pago, detalles: det });
    try {
      det = det || {};
      const id = "V-" + Date.now();
      const metodoTxt = textoMetodo(pago);
      const limite = sumarDias(det.inicioCambio, CONFIG.DIAS_CAMBIO);

      // base de cada línea y total, para repartir proporcionalmente el pago
      const basesLinea = lineas.map((l) => l.precio * l.cantidad * (1 - (l.oferta || 0) / 100));
      const baseTotal = basesLinea.reduce((a, b) => a + b, 0);
      const totalCobrado = det.precioFinal != null ? det.precioFinal : baseTotal;
      // valor real del producto (con descuento/adicional aplicado, SIN recargo de tarjeta).
      // Es el que se usa para los cambios: lo que la prenda "vale" para el cliente.
      const productoTotal = det.precioProducto != null ? det.precioProducto : baseTotal;

      const filas = lineas.map((l, i) => {
        const baseL = basesLinea[i];
        // proporción de esta línea sobre el total de la venta
        const prop = baseTotal > 0 ? baseL / baseTotal : (1 / lineas.length);
        // el precio final de ESTA línea es su parte proporcional de lo cobrado
        const finalLinea = totalCobrado * prop;
        const productoLinea = productoTotal * prop;
        // el desglose de pagos se reparte también proporcionalmente,
        // así cada línea reporta solo lo que le corresponde por método
        const partesLinea = (pago && pago.partes)
          ? pago.partes.map((p) => ({ metodo: p.metodo, monto: (Number(p.monto) || 0) * prop }))
          : null;
        return {
          id: id + "-" + i,
          fecha_hora: det.fechaVenta ? new Date(det.fechaVenta).toISOString() : new Date().toISOString(),
          codigo: l.codigo, marca: l.marca, talle: l.talle, color: l.color,
          cantidad: l.cantidad, oferta: l.oferta || 0,
          precio_base: baseL,
          precio_producto: productoLinea,
          precio_final: finalLinea,
          // costo unitario al momento de la venta, para que el margen histórico no cambie
          // si después se repone la prenda a otro precio o se borra la fila del stock.
          precio_costo: Number(l.costo) || 0,
          metodo_pago: metodoTxt, voucher_id: det.voucherId || null,
          pagos: partesLinea,
          inicio_cambio: det.inicioCambio || null, limite_cambio: limite, restaurada: false,
          es_cambio: !!det.esCambio,
          cambio_de: det.cambioDe || null,
        };
      });
      // PRIMERO se reserva el stock, DESPUÉS se graba la venta.
      // Antes era al revés: la venta se guardaba y recién ahí se descontaba, así
      // que si otro dispositivo se había llevado la última prenda la venta
      // quedaba registrada igual y solo salía un aviso. Ahora, si no alcanza, no
      // se graba nada y se devuelve lo ya reservado de las otras líneas.
      const reservadas = [];
      for (const l of lineas) {
        const r = await this.descontarStock(l.codigo, l.talle, l.color, l.cantidad);
        if (r.ok && r.exito) { reservadas.push(l); continue; }
        // no alcanzó (o falló): devolver lo reservado hasta acá y abortar
        for (const d of reservadas) {
          await this.ajustarStockPorVariante(d.codigo, d.talle, d.color, d.cantidad);
        }
        const etiqueta = `${l.codigo} ${l.talle}/${l.color}`;
        return {
          ok: false,
          sinStock: true,
          error: r.ok
            ? `No hay stock de ${etiqueta}: quedan ${r.disponible}. Puede que se haya vendido desde otro dispositivo.`
            : `No se pudo reservar ${etiqueta}: ${r.error || "falló la conexión"}. No se grabó la venta, probá de nuevo.`,
        };
      }

      try {
        await SB.insert("ventas", filas);
      } catch (e) {
        // Una request que se corta por timeout PUEDE haber llegado igual. Si
        // devolvemos el stock a ciegas y la venta si quedo grabada, el stock
        // queda inflado y la prenda se vende dos veces. Asi que primero se
        // pregunta a la base si las filas estan.
        let estado = "incierto";
        try {
          const hay = await SB.select("ventas", "select=id&id=like." + enc(id + "-*"));
          estado = (hay && hay.length) ? "grabada" : "no-grabada";
        } catch (e2) { estado = "incierto"; }

        // llego igual: la venta existe, el stock ya esta descontado, todo bien
        if (estado === "grabada") return { ok: true, idVenta: id, stockAvisos: [] };

        // no llego: devolver el stock reservado y dejar que se reintente
        if (estado === "no-grabada") {
          for (const d of reservadas) {
            await this.ajustarStockPorVariante(d.codigo, d.talle, d.color, d.cantidad);
          }
          return { ok: false, error: mensajeDeError(e), reintentable: true };
        }

        // no sabemos: NO se toca el stock. Devolverlo podria duplicar la venta y
        // dejarlo podria faltar una prenda; entre las dos, la que no cobra dos
        // veces. Se avisa para revisar el historial antes de reintentar.
        return {
          ok: false, incierto: true, idVenta: id,
          error: mensajeDeError(e) + " No sabemos si la venta se grabo: fijate en el historial ANTES de volver a cobrar.",
        };
      }

      return { ok: true, idVenta: id, stockAvisos: [] };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async getVentas() {
    if (CONFIG.MODO_PRUEBA) return this._mock("getVentas", {});
    try {
      const rows = await SB.select("ventas", "select=*&order=fecha_hora.desc");
      return { ok: true, ventas: rows.map(ventaDeDB) };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async restaurarVenta(id) {
    if (CONFIG.MODO_PRUEBA) return this._mock("restaurarVenta", { id });
    try {
      const rows = await SB.select("ventas", "select=*&id=eq." + enc(id));
      if (!rows.length) return { ok: false, error: "Venta no encontrada" };
      const v = rows[0];
      const cant = Number(v.cantidad) || 0;
      // la prenda vendida vuelve al stock (si su fila fue eliminada, se recrea)
      const rStock = await this.ajustarStockPorVariante(v.codigo, v.talle, v.color, cant, {
        marca: v.marca,
        precio: cant > 0 ? (Number(v.precio_base) || 0) / cant : 0,
      });
      if (v.voucher_id) await SB.update("vouchers", "id=eq." + enc(v.voucher_id), { usado: false });
      await SB.update("ventas", "id=eq." + enc(id), { restaurada: true });

      // Si esta venta salió de un CAMBIO, hay que deshacer el cambio entero:
      // cada prenda original (que había vuelto al stock) sale de nuevo (el cliente se la queda),
      // y su venta se desmarca para que pueda volver a cambiarse.
      // cambio_de puede tener varios ids separados por coma (cambio de varias prendas).
      if (v.es_cambio && v.cambio_de) {
        const ids = String(v.cambio_de).split(",").map((s) => s.trim()).filter(Boolean);
        for (const oid of ids) {
          const orig = await SB.select("ventas", "select=*&id=eq." + enc(oid));
          if (orig.length) {
            const o = orig[0];
            await this.ajustarStockPorVariante(o.codigo, o.talle, o.color, -(Number(o.cantidad) || 0));
            await SB.update("ventas", "id=eq." + enc(o.id), { cambiada: false });
          }
        }
      }
      return {
        ok: true,
        deshizoCambio: !!(v.es_cambio && v.cambio_de),
        stockRepuesto: !!(rStock && rStock.ok),
      };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // corre a mano el límite de la ventana de cambio de una venta (excepción).
  // fecha = "yyyy-mm-dd". A diferencia del vencimiento de cuenta corriente, acá
  // la columna siempre tiene valor: "volver al de siempre" es recalcular
  // inicio_cambio + DIAS_CAMBIO y guardar eso.
  async actualizarLimiteCambio(idVenta, fecha) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.update("ventas", "id=eq." + enc(idVenta), { limite_cambio: fecha || null });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async anularVenta(id) {
    if (CONFIG.MODO_PRUEBA) return this._mock("anularVenta", { id });
    try { await SB.remove("ventas", "id=eq." + enc(id)); return { ok: true }; }
    catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---------- INTERCAMBIO ----------
  // Devolución PARCIAL de una línea con varias unidades: la fila se parte en dos.
  //
  // Las unidades que el cliente SE QUEDA pasan a una fila nueva de la MISMA
  // venta, con su ventana de cambio intacta (antes perdían el derecho a cambio
  // porque se marcaba "cambiada" la línea entera). La fila ORIGINAL se queda con
  // lo devuelto y es la que se marca, así `cambio_de` —y el restaurar que lo
  // deshace— siguen apuntando al mismo id de siempre.
  //
  // La plata del día no se mueve: los precios se reparten proporcionalmente, así
  // que las dos filas suman exactamente lo que sumaba la original.
  // `sello` = cómo se marca la fila devuelta. Por defecto { cambiada: true },
  // pero el voucher usa { voucher_generado: id }: son dos cierres distintos y
  // ponerle los dos a la misma fila cambiaría cómo la cuentan los informes.
  async partirVentaDevuelta(id, devueltas, sello) {
    const marca = sello || { cambiada: true };
    const filas = await SB.select("ventas", "select=*&id=eq." + enc(id));
    if (!filas.length) throw new Error("no se encontró la venta " + id);
    const o = filas[0];
    const total = Number(o.cantidad) || 0;
    const quedan = total - devueltas;
    if (quedan <= 0) { await SB.update("ventas", "id=eq." + enc(id), marca); return null; }

    const escalar = (n, prop) => (n == null ? null : Number(n) * prop);
    const escalarPagos = (pg, prop) => (Array.isArray(pg)
      ? pg.map((x) => ({ metodo: x.metodo, monto: (Number(x.monto) || 0) * prop }))
      : (pg || null));
    const propQueda = quedan / total, propDev = devueltas / total;

    // id libre DENTRO de la misma venta ("V-123-0" → "V-123-4"), para que la
    // fila nueva siga agrupada con el resto de la compra en el historial.
    const prefijo = String(id).replace(/-\d+$/, "");
    const hermanas = await SB.select("ventas", "select=id&id=like." + enc(prefijo + "-*"));
    let mayor = -1;
    hermanas.forEach((r) => {
      const m = /-(\d+)$/.exec(String(r.id));
      if (m) mayor = Math.max(mayor, Number(m[1]));
    });
    const idNuevo = prefijo + "-" + (mayor + 1);

    // primero la fila nueva: si falla, la venta original queda intacta
    await SB.insert("ventas", [Object.assign({}, o, {
      id: idNuevo,
      cantidad: quedan,
      precio_base: escalar(o.precio_base, propQueda),
      precio_producto: escalar(o.precio_producto, propQueda),
      precio_final: escalar(o.precio_final, propQueda),
      pagos: escalarPagos(o.pagos, propQueda),
      cambiada: false,
    })]);

    try {
      await SB.update("ventas", "id=eq." + enc(id), Object.assign({
        cantidad: devueltas,
        precio_base: escalar(o.precio_base, propDev),
        precio_producto: escalar(o.precio_producto, propDev),
        precio_final: escalar(o.precio_final, propDev),
        pagos: escalarPagos(o.pagos, propDev),
      }, marca));
    } catch (e) {
      // Si este paso no entró, la plata quedaría contada dos veces. Pero una
      // falla de red deja el resultado INCIERTO (puede haber entrado igual),
      // así que se le pregunta a la base antes de borrar nada: ante la duda NO
      // se borra, y el error sale a pantalla para revisar la venta a mano.
      let aplicado = true;
      try {
        const chk = await SB.select("ventas", "select=cantidad&id=eq." + enc(id));
        aplicado = !!(chk.length && Number(chk[0].cantidad) === devueltas);
      } catch (e2) { aplicado = true; }
      if (!aplicado) await SB.remove("ventas", "id=eq." + enc(idNuevo));
      throw new Error("la venta " + id + " quedó a medio partir: revisala en el historial");
    }
    return idNuevo;
  },

  async registrarIntercambio(p) {
    if (CONFIG.MODO_PRUEBA) return this._mock("registrarIntercambio", p);
    try {
      // fecha en que se hace el cambio (puede ser un día anterior al actual)
      const fechaCambio = p.fecha || new Date().toISOString();

      // soporta una o varias prendas devueltas. Compatibilidad: si viene el campo
      // viejo ventaDevuelta (una sola), se usa como lista de un elemento.
      const devueltas = (p.ventasDevueltas && p.ventasDevueltas.length)
        ? p.ventasDevueltas
        : (p.ventaDevuelta ? [p.ventaDevuelta] : []);
      for (const v of devueltas) {
        // una línea puede tener varias unidades y volver solo una parte
        const total = Number(v.cantidad) || 1;
        const dev = Math.min(total, Math.max(1, Number(v.cantidadDevuelta) || total));
        // al stock vuelve SOLO lo que trajo el cliente...
        await this.ajustarStockPorVariante(v.codigo, v.talle, v.color, dev);
        // ...pero la venta NO se anula: la plata sigue contando el día que se cobró.
        // Solo se marca como "cambiada" para que no se pueda volver a cambiar/restaurar.
        if (dev >= total) await SB.update("ventas", "id=eq." + enc(v.id), { cambiada: true });
        else await this.partirVentaDevuelta(v.id, dev);
      }
      // ids de todas las devueltas, para poder deshacer el cambio entero al restaurar
      const cambioDeIds = devueltas.map((v) => v.id).join(",");
      // id de la venta nueva: lo necesita la factura, que se graba despues y
      // tiene que quedar enganchada a esta operacion
      let idVentaNueva = null;
      if (p.lineasNuevas && p.lineasNuevas.length) {
        // construir el objeto de pago con desglose (para que entre bien en la caja)
        let pago;
        if (p.pagos && p.pagos.length) {
          pago = { tipo: p.pagos.length > 1 ? "dividido" : "simple", partes: p.pagos };
          if (p.pagos.length === 1) pago.metodo = p.pagos[0].metodo;
        } else {
          pago = { metodo: p.metodoPago || "Cambio" };
        }
        // El ingreso del día del cambio es SOLO la diferencia que pagó el cliente,
        // no el precio total de la prenda nueva (lo anterior ya se cobró el día de la venta original).
        // Si la diferencia va a una cuenta corriente, hoy no entró nada: la
        // plata se cuenta el día que la cuenta se cobre, como cualquier otra
        // prenda que se lleva sin pagar.
        const aCuenta = !!(p.cuentaDiferencia && p.cuentaDiferencia.cuentaId);
        const cobradoHoy = (!aCuenta && p.diferencia && p.diferencia > 0) ? p.diferencia : 0;
        const rv = await this.registrarVenta(p.lineasNuevas, pago, {
          fechaVenta: fechaCambio,
          inicioCambio: fechaCambio.slice(0, 10),
          precioFinal: cobradoHoy,
          esCambio: true,
          // vínculo con las ventas originales (una o varias), para poder deshacer el cambio
          cambioDe: cambioDeIds || (p.ventaDevuelta ? p.ventaDevuelta.id : null),
        });
        if (rv && rv.ok) idVentaNueva = rv.idVenta;
      }
      // La diferencia va a la cuenta corriente de un cliente en vez de cobrarse.
      // Entra como una fila de `cuenta_items` porque la deuda de una cuenta se
      // calcula como (items − pagos): es la única forma de SUMAR deuda. Va
      // marcada `es_diferencia` para que no se ofrezca como prenda en Cambios:
      // la prenda que se llevó ya está en `ventas` con su valor completo, que
      // es el que hay que acreditarle si la vuelve a cambiar.
      if (p.cuentaDiferencia && p.cuentaDiferencia.cuentaId && p.cuentaDiferencia.monto > 0) {
        const cd = p.cuentaDiferencia;
        const prenda = (p.lineasNuevas && p.lineasNuevas[0]) || {};
        const rc = await this.agregarItemsCuenta(cd.cuentaId, [{
          codigo: prenda.codigo || "",
          marca: "Diferencia de cambio" + (prenda.marca ? " · " + prenda.marca : ""),
          talle: prenda.talle || "", color: prenda.color || "",
          cantidad: 1, precio: cd.monto, esDiferencia: true,
        }], { sinStock: true, fecha: fechaCambio });
        if (!rc.ok) return { ok: false, error: "El cambio se hizo pero no se pudo anotar la diferencia en la cuenta: " + rc.error, parcial: true, idVenta: idVentaNueva };
      }
      if (p.voucher) await this.crearVoucher(p.voucher);
      if (p.voucherUsado) await this.usarVoucher(p.voucherUsado);
      if (p.sobranteVoucher) await this.crearVoucher(p.sobranteVoucher);
      return { ok: true, idIntercambio: "I-" + Date.now(), idVenta: idVentaNueva };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---------- VOUCHERS ----------
  // ===== SEÑAS =====
  // Trae las señas con sus prendas y pagos
  async getSenas() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, senas: [], items: [], pagos: [] };
    try {
      const [senas, items, pagos] = await Promise.all([
        SB.select("senas", "select=*&order=fecha.desc"),
        SB.select("sena_items", "select=*&order=id"),
        SB.select("sena_pagos", "select=*&order=fecha"),
      ]);
      return {
        ok: true,
        senas: senas.map((r) => ({
          id: r.id, fecha: normalizarFechaISO(r.fecha), nombre: r.nombre || "",
          telefono: r.telefono || "", total: Number(r.total) || 0, estado: r.estado || "activa",
        })),
        items: items.map((r) => ({
          id: r.id, senaId: r.sena_id, codigo: r.codigo, marca: r.marca,
          talle: String(r.talle), color: r.color, cantidad: Number(r.cantidad) || 0,
          precio: Number(r.precio) || 0, oferta: Number(r.oferta) || 0,
        })),
        pagos: pagos.map((r) => ({
          id: r.id, senaId: r.sena_id, fecha: normalizarFechaISO(r.fecha),
          monto: Number(r.monto) || 0, metodoPago: r.metodo_pago || "",
        })),
      };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ids de señas que YA tienen su venta de cambio creada (para no re-habilitarlas).
  // Va aparte de getSenas para que, si falla, no rompa la carga de señas.
  async getSenasHabilitadas() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, ids: [] };
    try {
      const rows = await SB.select("ventas", "select=sena_id&es_sena=eq.true&order=id");
      return { ok: true, ids: [...new Set(rows.map((r) => r.sena_id).filter(Boolean))] };
    } catch (e) { return { ok: false, ids: [] }; }
  },

  // Crea la seña: guarda cabecera, prendas y el primer pago, y descuenta el stock
  async crearSena(sena, lineas, pagoInicial) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      const total = lineas.reduce((a, l) => a + l.precio * l.cantidad * (1 - (l.oferta || 0) / 100), 0);
      await SB.insert("senas", [{
        id: sena.id, fecha: sena.fecha || new Date().toISOString(),
        nombre: sena.nombre || "", telefono: sena.telefono || "",
        total, estado: "activa",
      }]);
      await SB.insert("sena_items", lineas.map((l) => ({
        sena_id: sena.id, codigo: l.codigo, marca: l.marca, talle: l.talle, color: l.color,
        cantidad: l.cantidad, precio: l.precio, oferta: l.oferta || 0,
      })));
      if (pagoInicial && pagoInicial.monto > 0) {
        await SB.insert("sena_pagos", [{
          sena_id: sena.id, fecha: sena.fecha || new Date().toISOString(),
          monto: pagoInicial.monto, metodo_pago: pagoInicial.metodoPago || "",
        }]);
      }
      // las prendas salen del stock (quedan reservadas para el cliente)
      for (const l of lineas) await this.ajustarStockPorVariante(l.codigo, l.talle, l.color, -l.cantidad);
      return { ok: true, total };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async pagarSena(senaId, monto, metodoPago, fecha) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.insert("sena_pagos", [{
        sena_id: senaId, fecha: fecha || new Date().toISOString(),
        monto: Number(monto) || 0, metodo_pago: metodoPago || "",
      }]);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // Al completarse una seña, se crea una venta por cada prenda para que se pueda CAMBIAR.
  // precio_final = 0: la plata ya se contó en los pagos de la seña (no se cuenta de nuevo).
  // precio_producto = valor de la prenda: es lo que el cambio acredita al devolverla.
  // El plazo de cambio (inicio/limite) arranca el día que se completó la seña.
  async registrarVentasDeSena(sena, items, fecha) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      // idempotente: si esta seña ya tiene su venta de cambio, no la duplicamos.
      // (protege el completado normal y el botón "Habilitar cambio" de las viejas)
      const yaHay = await SB.select("ventas", "select=id&es_sena=eq.true&sena_id=eq." + enc(sena.id));
      if (yaHay && yaHay.length) return { ok: true, yaExistia: true };
      const fechaISO = fecha || new Date().toISOString();
      const inicio = fechaLocalISO(fechaISO); // yyyy-mm-dd del completado
      const limite = sumarDias(inicio, CONFIG.DIAS_CAMBIO);
      const baseId = "VS-" + Date.now();
      const filas = items.map((l, i) => {
        const valor = l.precio * l.cantidad * (1 - (l.oferta || 0) / 100);
        return {
          id: baseId + "-" + i,
          fecha_hora: fechaISO,
          codigo: l.codigo, marca: l.marca, talle: l.talle, color: l.color,
          cantidad: l.cantidad, oferta: l.oferta || 0,
          precio_base: l.precio * l.cantidad,
          precio_producto: valor,
          precio_final: 0,
          precio_costo: 0, // sena_items no guarda costo; no afecta (es_sena se excluye del margen)
          metodo_pago: "Seña",
          inicio_cambio: inicio, limite_cambio: limite, restaurada: false,
          es_cambio: false, cambio_de: null,
          es_sena: true, sena_id: sena.id,
        };
      });
      await SB.insert("ventas", filas);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async actualizarEstadoSena(senaId, estado) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.update("senas", "id=eq." + enc(senaId), { estado });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // Cancela la seña: las prendas vuelven al stock.
  // borrarPagos=true → la plata cobrada NO queda registrada (se borran los pagos).
  async cancelarSena(senaId, items, borrarPagos) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      for (const i of items) await this.ajustarStockPorVariante(i.codigo, i.talle, i.color, i.cantidad);
      if (borrarPagos) await SB.remove("sena_pagos", "sena_id=eq." + enc(senaId));
      await SB.update("senas", "id=eq." + enc(senaId), { estado: "cancelada" });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // marca una venta como que ya generó un voucher (evita duplicar)
  async marcarVoucherGenerado(idVenta, idVoucher) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.update("ventas", "id=eq." + enc(idVenta), { voucher_generado: idVoucher });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ===== FACTURAS =====
  async getFacturas() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, facturas: [] };
    try {
      const rows = await SB.select("facturas", "select=*&order=fecha.desc");
      return { ok: true, facturas: rows.map(facturaDeDB) };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async crearFactura(f) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.insert("facturas", [{
        numero: f.numero, venta_id: f.ventaId || null,
        nombre: f.nombre || "", dni: f.dni || "", telefono: f.telefono || "",
        tipo_tarjeta: f.tipoTarjeta || "", banco: f.banco || "",
        cuotas: Number(f.cuotas) || 1, monto: Number(f.monto) || 0,
        metodo_pago: f.metodoPago || "", facturada: false,
        fecha: f.fecha || new Date().toISOString(),
      }]);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async editarFactura(id, f) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.update("facturas", "id=eq." + enc(id), {
        numero: f.numero || "", nombre: f.nombre || "", dni: f.dni || "",
        telefono: f.telefono || "", tipo_tarjeta: f.tipoTarjeta || "",
        banco: f.banco || "", cuotas: Number(f.cuotas) || 1, monto: Number(f.monto) || 0,
      });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // marcar una factura como ya facturada (o desmarcarla)
  async marcarFacturada(id, valor) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.update("facturas", "id=eq." + enc(id), { facturada: !!valor });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async eliminarFactura(id) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.remove("facturas", "id=eq." + enc(id));
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // siguiente número de factura (el mayor guardado + 1, con ceros a la izquierda)
  async siguienteNumeroFactura() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, numero: "0001" };
    try {
      const rows = await SB.select("facturas", "select=numero&order=numero");
      let max = 0;
      rows.forEach((r) => {
        const n = parseInt(String(r.numero).replace(/\D/g, ""), 10);
        if (!isNaN(n) && n > max) max = n;
      });
      return { ok: true, numero: String(max + 1).padStart(4, "0") };
    } catch (e) { return { ok: false, numero: "0001" }; }
  },

  // ===== BANCOS (se retroalimentan) =====
  async getBancos() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, bancos: [] };
    try {
      const rows = await SB.select("bancos", "select=nombre&order=nombre");
      return { ok: true, bancos: rows.map((r) => r.nombre) };
    } catch (e) { return { ok: false, bancos: [] }; }
  },

  // guarda un banco nuevo si no existe (para que aparezca en próximas facturas)
  async agregarBanco(nombre) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    const n = String(nombre || "").trim();
    if (!n) return { ok: false };
    try {
      await SB.insert("bancos", [{ nombre: n }]);
      return { ok: true };
    } catch (e) {
      // si ya existe (unique), no es error real
      return { ok: true };
    }
  },

  async getVouchers() {
    if (CONFIG.MODO_PRUEBA) return this._mock("getVouchers", {});
    try {
      const rows = await SB.select("vouchers", "select=*&order=fecha.desc");
      return { ok: true, vouchers: rows.map(voucherDeDB) };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async crearVoucher(v) {
    if (CONFIG.MODO_PRUEBA) return this._mock("crearVoucher", { voucher: v });
    try {
      await SB.insert("vouchers", [{
        id: v.id, tipo: v.tipo,
        monto: v.tipo === "monto" ? v.monto : 0,
        descuento: v.tipo === "descuento" ? v.descuento : 0,
        nombre: v.nombre || "", telefono: v.telefono || "",
        fecha: v.fecha || new Date().toISOString(), vencimiento: v.vencimiento || null,
        origen: v.origen || "", avisado: !!v.avisado, usado: !!v.usado,
        comprado: !!v.comprado, metodo_pago: v.metodoPago || null,
        pagado: v.pagado != null ? v.pagado : (v.comprado ? (v.monto || 0) : 0),
      }]);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async actualizarVoucher(id, cambios) {
    if (CONFIG.MODO_PRUEBA) return this._mock("actualizarVoucher", { id, cambios });
    try {
      const c = {};
      if (cambios.usado !== undefined) c.usado = cambios.usado;
      if (cambios.avisado !== undefined) c.avisado = cambios.avisado;
      if (cambios.vencimiento !== undefined) c.vencimiento = cambios.vencimiento;
      // monto y origen: los usa la acumulación de vouchers (varias devoluciones
      // del mismo cliente se suman en un único voucher en vez de quedar sueltas)
      if (cambios.monto !== undefined) c.monto = cambios.monto;
      if (cambios.origen !== undefined) c.origen = cambios.origen;
      await SB.update("vouchers", "id=eq." + enc(id), c);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async usarVoucher(id) { return this.actualizarVoucher(id, { usado: true }); },
  async deshabilitarVoucher(id) { return this.actualizarVoucher(id, { usado: true }); },
  async toggleAvisoVoucher(id, avisado) { return this.actualizarVoucher(id, { avisado: avisado }); },

  // ---------- GASTOS ----------
  async getGastos() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, gastos: [] };
    try {
      const rows = await SB.select("gastos", "select=*&order=fecha.desc");
      return { ok: true, gastos: rows.map(gastoDeDB) };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async crearGasto(g) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.insert("gastos", [{
        id: g.id, concepto: g.concepto, monto: g.monto,
        fecha: g.fecha, categoria: g.categoria || "", recurrente: !!g.recurrente,
      }]);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async actualizarGasto(id, cambios) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try { await SB.update("gastos", "id=eq." + enc(id), cambios); return { ok: true }; }
    catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async eliminarGasto(id) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try { await SB.remove("gastos", "id=eq." + enc(id)); return { ok: true }; }
    catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---------- PRENDAS PEDIDAS QUE NO TENEMOS ----------
  // Cada pedido es su propia fila, con su fecha. Agrupar es cosa de la vista:
  // si se guardara un contador unico por prenda, se perderia en que mes se
  // pidio cada cosa, que es justamente para lo que sirve la seccion.
  async getPedidos() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, pedidos: [] };
    try {
      const rows = await SB.select("prendas_pedidas", "select=*&order=fecha.desc");
      return { ok: true, pedidos: rows.map(pedidoDeDB) };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async crearPedido(p) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      const filas = await SB.insert("prendas_pedidas", [{
        id: p.id || ("PD-" + Date.now() + "-" + Math.floor(Math.random() * 1000)),
        prenda: p.prenda,
        talle: p.talle || null,
        color: p.color || null,
        cantidad: p.cantidad || 1,
        fecha: p.fecha,
      }]);
      return { ok: true, pedido: filas && filas[0] ? pedidoDeDB(filas[0]) : null };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async actualizarPedido(id, cambios) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try { await SB.update("prendas_pedidas", "id=eq." + enc(id), cambios); return { ok: true }; }
    catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async eliminarPedido(id) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try { await SB.remove("prendas_pedidas", "id=eq." + enc(id)); return { ok: true }; }
    catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---------- IMÁGENES ----------
  // sube la imagen de un código (file = File del input). Devuelve la URL pública.
  async subirImagenCodigo(codigo, file, categoria) {
    if (CONFIG.MODO_PRUEBA) return { ok: true, url: "" };
    try {
      const nombre = nombreImagen(codigo, categoria) + ".png";
      await SB.subirImagen(nombre, file);
      return { ok: true, url: SB.urlImagen(nombre) };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  // URL pública de la imagen de un código+categoría (con cache-busting opcional)
  urlImagenCodigo(codigo, categoria) {
    return SB.urlImagen(nombreImagen(codigo, categoria) + ".png");
  },

  // ---------- CAJA ----------
  async getCaja() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, caja: CONFIG.DENOMINACIONES.map((d) => ({ denominacion: d, cantidad: 0 })) };
    try {
      const rows = await SB.select("caja", "select=*&order=denominacion");
      return { ok: true, caja: rows.map((r) => ({ denominacion: Number(r.denominacion), cantidad: Number(r.cantidad) || 0 })) };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async setCajaCantidad(denominacion, cantidad) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.update("caja", "denominacion=eq." + denominacion, { cantidad: Math.max(0, cantidad) });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---------- CUENTAS CORRIENTES ----------
  async getCuentas() {
    if (CONFIG.MODO_PRUEBA) return { ok: true, cuentas: [], items: [], pagos: [] };
    try {
      const [cuentas, items, pagos] = await Promise.all([
        SB.select("cuentas", "select=*&order=creada.desc"),
        SB.select("cuenta_items", "select=*&order=fecha"),
        SB.select("cuenta_pagos", "select=*&order=fecha"),
      ]);
      return {
        ok: true,
        cuentas: cuentas.map((c) => ({ id: c.id, nombre: c.nombre, apellido: c.apellido || "", telefono: String(c.telefono || ""), creada: normalizarFechaISO(c.creada) })),
        // vencimiento: fecha sin hora (yyyy-mm-dd) y NULL en la mayoría de las filas.
        // NULL = se deriva de la fecha; solo tiene valor si se corrió a mano.
        // inicioCambio: arranque de la ventana de cambio. NULL = se deriva de `fecha`.
        // cambios: historial de cambios de esa prenda (null si nunca se cambió).
        // esDiferencia: la fila es una diferencia de precio anotada, no una prenda.
        items: items.map((i) => ({ id: i.id, cuentaId: i.cuenta_id, codigo: i.codigo, marca: i.marca, talle: String(i.talle), color: i.color, cantidad: Number(i.cantidad) || 0, precio: Number(i.precio) || 0, fecha: normalizarFechaISO(i.fecha), vencimiento: i.vencimiento || null, inicioCambio: i.inicio_cambio || null, cambios: Array.isArray(i.cambios) ? i.cambios : null, esDiferencia: !!i.es_diferencia })),
        pagos: pagos.map((p) => ({ id: p.id, cuentaId: p.cuenta_id, monto: Number(p.monto) || 0, salda: p.salda != null ? Number(p.salda) : null, metodoPago: p.metodo_pago, fecha: normalizarFechaISO(p.fecha) })),
      };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async crearCuenta(c) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.insert("cuentas", [{ id: c.id, nombre: c.nombre, apellido: c.apellido || "", telefono: c.telefono || "" }]);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  async eliminarCuenta(id) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try { await SB.remove("cuentas", "id=eq." + enc(id)); return { ok: true }; }
    catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  // agregar prendas a una cuenta (descuenta stock, suma deuda, NO es ingreso aún)
  // opts.sinStock: el stock ya se descontó antes (lo usa el cambio de prenda de
  // cuenta corriente, que reserva primero). opts.fecha: fecha de alta del item,
  // para que las prendas que entran por un cambio conserven la del original y
  // no se corran de lugar en el reparto de pagos ni en el vencimiento.
  async agregarItemsCuenta(cuentaId, lineas, opts) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    const o = opts || {};
    try {
      const filas = lineas.map((l, i) => {
        const fila = {
          id: "CI-" + Date.now() + "-" + i, cuenta_id: cuentaId,
          codigo: l.codigo, marca: l.marca, talle: l.talle, color: l.color,
          cantidad: l.cantidad, precio: l.precio,
        };
        if (o.fecha) fila.fecha = o.fecha;
        // una diferencia de cambio suma deuda pero no es una prenda que se
        // llevó el cliente: no se ofrece para cambiar
        if (l.esDiferencia || o.esDiferencia) fila.es_diferencia = true;
        return fila;
      });
      await SB.insert("cuenta_items", filas);
      if (!o.sinStock) {
        for (const l of lineas) await this.ajustarStockPorVariante(l.codigo, l.talle, l.color, -l.cantidad);
      }
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  // corre a mano el vencimiento de una prenda de cuenta corriente (excepción).
  // fecha = "yyyy-mm-dd", o null para volver al vencimiento derivado de siempre.
  async actualizarVencimientoItem(itemId, fecha) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      await SB.update("cuenta_items", "id=eq." + enc(itemId), { vencimiento: fecha || null });
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // Actualiza una prenda de cuenta corriente (la usa el cambio de prenda).
  async actualizarItemCuenta(itemId, cambios) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      const fila = {};
      ["codigo", "marca", "color", "cantidad", "precio"].forEach((k) => {
        if (cambios[k] !== undefined) fila[k] = cambios[k];
      });
      if (cambios.talle !== undefined) fila.talle = String(cambios.talle);
      if (cambios.inicioCambio !== undefined) fila.inicio_cambio = cambios.inicioCambio;
      if (cambios.cambios !== undefined) fila.cambios = cambios.cambios;
      await SB.update("cuenta_items", "id=eq." + enc(itemId), fila);
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---- Cambio de una prenda que esta en una cuenta corriente ----
  //
  // Esa prenda NO es una venta: vive en cuenta_items, asi que no pasa por
  // registrarIntercambio. Lo que hace este metodo es reservar el stock de lo
  // que se lleva, devolver al stock lo que trae, y reescribir la fila del item.
  //
  // Los tres modos se apoyan en como se calcula la deuda (items menos pagos),
  // asi que ninguno necesita tocar un total a mano:
  //
  //  "cuenta"  el item pasa a valer la prenda nueva. La deuda se mueve sola,
  //            para arriba o para abajo.
  //  "pagar"   el item pasa a valer la prenda nueva Y se registra un pago por
  //            la diferencia. La deuda queda igual que antes y la plata entra
  //            como ingreso del dia (el caso del regalo: el que compro sigue
  //            debiendo lo mismo).
  //  "voucher" el item conserva su precio viejo (la deuda no se mueve) y la
  //            diferencia a favor sale como voucher.
  async registrarCambioItemCuenta(p) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    const item = p.item;
    const nuevas = (p.lineasNuevas || []).slice();
    if (!item || !nuevas.length) return { ok: false, error: "Faltan datos del cambio" };
    const fecha = p.fecha || new Date().toISOString();

    // Precio que va a quedar en la cuenta por cada prenda nueva.
    // En "voucher" la deuda no se mueve, asi que el credito viejo se reparte
    // proporcionalmente entre las nuevas en vez de usar el precio de lista.
    const precioDeLinea = (l) => (l.precio || 0) * (l.cantidad || 1) * (1 - (l.oferta || 0) / 100);
    const totalNuevas = nuevas.reduce((a, l) => a + precioDeLinea(l), 0);
    const creditoViejo = (item.precio || 0) * (item.cantidad || 1);
    const precioEnCuenta = (l) => {
      if (p.modo !== "voucher") return precioDeLinea(l);
      return totalNuevas > 0 ? creditoViejo * (precioDeLinea(l) / totalNuevas) : creditoViejo;
    };

    try {
      // 1) reservar el stock de lo que se lleva (igual que en una venta)
      const reservadas = [];
      for (const l of nuevas) {
        const r = await this.descontarStock(l.codigo, l.talle, l.color, l.cantidad);
        if (r.ok && r.exito) { reservadas.push(l); continue; }
        for (const d of reservadas) {
          await this.ajustarStockPorVariante(d.codigo, d.talle, d.color, d.cantidad);
        }
        const etiqueta = `${l.codigo} ${l.talle}/${l.color}`;
        return { ok: false, sinStock: true, error: r.ok
          ? `No hay stock de ${etiqueta}: quedan ${r.disponible}. Puede que se haya vendido desde otro dispositivo.`
          : `No se pudo reservar ${etiqueta}: ${r.error || "falló la conexión"}. No se cambió nada.` };
      }

      // 2) reescribir el item con la primera prenda nueva.
      //    Se anota QUE prenda habia antes: la fila se reescribe, asi que sin
      //    esto la prenda vieja desaparecia como si nunca hubiera estado y no
      //    quedaba rastro de que hubo un cambio.
      //    Y la ventana de cambio arranca de cero el dia del cambio, igual que
      //    en una venta normal: antes heredaba la fecha de la compra original y
      //    la prenda nueva nacia con los dias que sobraban (o con ninguno).
      //    `fecha` NO se toca: es la que ordena el reparto FIFO de los pagos.
      const primera = nuevas[0];
      const historial = (Array.isArray(item.cambios) ? item.cambios.slice() : []);
      historial.push({
        fecha,
        modo: p.modo || "cuenta",
        diferencia: Number(p.diferencia) || 0,
        antes: {
          codigo: item.codigo, marca: item.marca, talle: String(item.talle),
          color: item.color, cantidad: item.cantidad || 1, precio: item.precio || 0,
        },
      });
      const ru = await this.actualizarItemCuenta(item.id, {
        codigo: primera.codigo, marca: primera.marca, talle: primera.talle,
        color: primera.color, cantidad: primera.cantidad, precio: precioEnCuenta(primera) / (primera.cantidad || 1),
        inicioCambio: fechaLocalISO(fecha),
        cambios: historial,
      });
      if (!ru.ok) {
        for (const d of reservadas) {
          await this.ajustarStockPorVariante(d.codigo, d.talle, d.color, d.cantidad);
        }
        return { ok: false, error: ru.error };
      }

      // 3) si se lleva mas de una, las demas entran como prendas nuevas de la cuenta
      if (nuevas.length > 1) {
        const extra = nuevas.slice(1).map((l) => ({
          codigo: l.codigo, marca: l.marca, talle: l.talle, color: l.color,
          cantidad: l.cantidad, precio: precioEnCuenta(l) / (l.cantidad || 1),
        }));
        const re = await this.agregarItemsCuenta(item.cuentaId, extra, { sinStock: true, fecha: item.fecha });
        if (!re.ok) return { ok: false, error: re.error, parcial: true };
      }

      // 4) la prenda que trae vuelve al stock
      await this.ajustarStockPorVariante(item.codigo, item.talle, item.color, item.cantidad || 1);

      // 5) la diferencia cobrada: baja la deuda lo mismo que la subio el cambio,
      //    asi la cuenta queda como estaba y la plata cuenta como ingreso del dia
      let idPago = null;
      if (p.modo === "pagar" && p.cobrado > 0) {
        const rp = await this.registrarPagoCuenta(
          item.cuentaId, p.cobrado, p.metodoPago || "Efectivo", p.diferencia, fecha
        );
        if (!rp.ok) return { ok: false, error: rp.error, parcial: true };
        idPago = rp.idPago || null;
      }

      // 6) voucher por la diferencia a favor
      if (p.voucher) {
        const rv = await this.crearVoucher(p.voucher);
        if (!rv || !rv.ok) return { ok: false, error: "No se pudo crear el voucher", parcial: true };
      }

      return { ok: true, idPago };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  async quitarItemCuenta(itemId, item) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      // reponer stock al quitar la prenda de la cuenta. Una diferencia de cambio
      // no es una prenda: la que se llevó el cliente ya salió del stock como
      // venta, así que reponerla acá inventaría una unidad que no existe.
      if (item && !item.esDiferencia) await this.ajustarStockPorVariante(item.codigo, item.talle, item.color, item.cantidad);
      await SB.remove("cuenta_items", "id=eq." + enc(itemId));
      return { ok: true };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  // registrar un pago (baja deuda, ES ingreso con método de pago)
  // monto = lo cobrado al cliente (con recargo si es tarjeta); salda = cuánto baja la deuda base
  async registrarPagoCuenta(cuentaId, monto, metodoPago, salda, fecha) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try {
      const id = "CP-" + Date.now();
      await SB.insert("cuenta_pagos", [{
        id, cuenta_id: cuentaId, monto, metodo_pago: metodoPago,
        salda: salda != null ? salda : monto,
        fecha: fecha || new Date().toISOString(),
      }]);
      // el id vuelve para poder enganchar la factura a este cobro
      return { ok: true, idPago: id };
    } catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },
  // eliminar un pago (revierte: la deuda vuelve a subir)
  async eliminarPagoCuenta(pagoId) {
    if (CONFIG.MODO_PRUEBA) return { ok: true };
    try { await SB.remove("cuenta_pagos", "id=eq." + enc(pagoId)); return { ok: true }; }
    catch (e) { return { ok: false, error: mensajeDeError(e) }; }
  },

  // ---------- MOCK (datos de ejemplo si MODO_PRUEBA) ----------
  _mock(action, payload) {
    return new Promise((resolve) => {
      setTimeout(() => {
        if (action === "getStock") resolve({ ok: true, stock: JSON.parse(JSON.stringify(STOCK_DEMO)) });
        else if (action === "getVentas") resolve({ ok: true, ventas: JSON.parse(JSON.stringify(VENTAS_DEMO)) });
        else if (action === "getVouchers") resolve({ ok: true, vouchers: JSON.parse(JSON.stringify(VOUCHERS_DEMO)) });
        else if (action === "registrarVenta") resolve({ ok: true, idVenta: "V-DEMO-" + Date.now() });
        else resolve({ ok: true });
      }, 150);
    });
  },
};

// codifica un valor para usarlo en un filtro de URL de PostgREST
function enc(v) { return encodeURIComponent(String(v)); }

// texto del método de pago (soporta pago simple, dividido o string)
function textoMetodo(pago) {
  if (!pago) return "";
  if (typeof pago === "string") return pago;
  if (pago.tipo === "dividido") return pago.partes.map((x) => x.metodo).join(" + ");
  return pago.metodo || "";
}

function sumarDias(fechaStr, dias) {
  const d = fechaStr ? new Date(fechaStr + "T00:00:00") : new Date();
  d.setDate(d.getDate() + dias);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}
function hoyISO() {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
}

// ---------- Datos de ejemplo (solo se usan si MODO_PRUEBA = true) ----------
const STOCK_DEMO = [
  { codigo: "FOW0101", categoria: "Remeras", marca: "Fort Worth", talle: "M", color: "Verde", precio: 18500, costo: 9250, cantidad: 5 },
  { codigo: "FOW0201", categoria: "Buzos", marca: "Fort Worth", talle: "M", color: "Gris", precio: 42000, costo: 21000, cantidad: 6 },
];
function _fechaRel(dias) { const d = new Date(); d.setDate(d.getDate() + dias); return d.toISOString(); }
function _fechaRelDate(dias) { const d = new Date(); d.setDate(d.getDate() + dias); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); }
function _vencEnDias(dias) { const d = new Date(); d.setDate(d.getDate() + dias); return d.toISOString().slice(0, 10); }
let VENTAS_DEMO = [
  { id: "V-D1", fechaHora: _fechaRel(-3), codigo: "FOW0101", marca: "Fort Worth", talle: "M", color: "Verde", oferta: 0, cantidad: 1, precioBase: 18500, metodoPago: "Efectivo", inicioCambio: _fechaRelDate(-3), limiteCambio: _fechaRelDate(12) },
];
let VOUCHERS_DEMO = [
  { id: "VCH-1001", tipo: "monto", fecha: _fechaRel(-31), vencimiento: _vencEnDias(4), monto: 8000, nombre: "Lucía Gómez", telefono: "2915551234", origen: "Cambio de FOW0101", avisado: false, usado: false },
];

// Helpers de dominio
function categoriaDeCodigo(codigo) {
  const num = codigo.substring(3, 5);
  const cat = CATEGORIAS.find((c) => c.num === num);
  return cat ? cat.nombre : "—";
}
function formatPrecio(n) {
  return "$" + Number(n).toLocaleString("es-AR");
}

/* ============================================================
   RESUMEN ECONÓMICO DE UN PERÍODO
   ============================================================
   Una sola cuenta, compartida por Informes y Gastos. Antes cada vista hacía
   la suya y mostraban números distintos con el mismo nombre ("Ganancia neta"):
   Informes restaba el costo de la mercadería pero no los gastos, y Gastos
   restaba los gastos pero no el costo. Ninguna daba la ganancia real.

   Devuelve DOS medidas. No son intercambiables, responden preguntas distintas:

     caja         = ingresos − TODOS los gastos (incluida la compra de mercadería)
                    → "cuánta plata me quedó este mes"
     rentabilidad = ingresos − costo de lo VENDIDO − gastos operativos
                    → "cuánto gané con lo que vendí"

   La compra de mercadería sale de la rentabilidad a propósito: ese costo ya
   entra por "costo de lo vendido" cuando la prenda se vende. Restarla de los
   dos lados contaría la mercadería dos veces. La diferencia entre las dos
   medidas es, justamente, el stock comprado y todavía no vendido.

   Recibe las listas YA filtradas por período.
   ============================================================ */
function resumenEconomico(ventas, cobros, gastos) {
  const vs = ventas || [], cs = cobros || [], gs = gastos || [];

  // precioFinal = lo que REALMENTE se cobró (con descuento/recargo ya aplicados)
  const ingresosVentas = vs.reduce((a, v) => a + (v.precioFinal != null ? v.precioFinal : (v.precioBase || 0)), 0);
  // cobros de cuenta corriente, señas y vouchers comprados: plata que entró
  // sin ser una venta de prenda del período
  const ingresosCobros = cs.reduce((a, c) => a + (c.monto || 0), 0);
  const ingresos = ingresosVentas + ingresosCobros;

  const costoVendido = vs.reduce((a, v) => a + costoDeVenta(v), 0);

  const gastosTotales = gs.reduce((a, g) => a + (g.monto || 0), 0);
  const gastosMercaderia = gs.filter((g) => g.categoria === GASTO_MERCADERIA)
    .reduce((a, g) => a + (g.monto || 0), 0);
  const gastosOperativos = gastosTotales - gastosMercaderia;

  const rentabilidad = ingresos - costoVendido - gastosOperativos;

  // ventas sin costo guardado: son anteriores a la columna precio_costo. Para
  // esas se cae al costo actual del stock y, si la prenda ya no está, se asume
  // costo cero — o sea, el margen queda inflado. Se informa para no presentar
  // un número irreal como si fuera exacto.
  const dePrenda = vs.filter(esVentaDePrenda);
  const sinCosto = dePrenda.filter((v) => v.precioCosto == null);

  return {
    ingresosVentas, ingresosCobros, ingresos,
    costoVendido,
    gastosTotales, gastosMercaderia, gastosOperativos,
    caja: ingresos - gastosTotales,
    rentabilidad,
    margen: ingresos > 0 ? Math.round((rentabilidad / ingresos) * 100) : 0,
    ventasSinCosto: sinCosto.length,
    ventasDePrenda: dePrenda.length,
    brutoSinCosto: sinCosto.reduce((a, v) => a + (v.precioFinal || 0), 0),
  };
}

// costo de una venta, al momento en que se vendió.
// Vive acá (y no en una vista) porque lo usan Informes y el resumen económico.
function costoDeVenta(v) {
  // una venta "cambiada": la prenda se devolvió y volvió al stock, así que su costo
  // NO cuenta (sino se descontaría dos veces: acá y cuando la prenda se revenda).
  // una venta de seña: la plata ya se contó en los pagos; esta venta es solo para
  // habilitar el cambio, no debe sumar costo ni margen.
  if (v.cambiada || v.esSena) return 0;
  // costo guardado al vender (fijo, no cambia si se repone o se borra la prenda).
  // Ventas viejas no lo tienen (null): para esas se cae al costo actual del stock.
  let costoUnit;
  if (v.precioCosto != null) {
    costoUnit = v.precioCosto;
  } else {
    const s = (typeof State !== "undefined" && State.stock) ? State.stock.find((x) => x.codigo === v.codigo) : null;
    costoUnit = s ? s.costo : 0;
  }
  return costoUnit * v.cantidad;
}

// ¿esta venta representa una prenda realmente entregada? (para contar unidades)
// Una venta cambiada NO: su prenda volvió al stock. Su plata sí sigue en el bruto.
function esVentaDePrenda(v) { return !v.cambiada && !v.esSena; }

// URL de la imagen de una prenda según su código.
// Usa Supabase Storage si está configurado; si no, cae al repo local (img/).
// nombre del archivo de imagen: {codigo}_{categoria}.png (así cada categoría tiene su foto).
// Sin categoría, cae al nombre viejo {codigo}.png (compatibilidad con imágenes ya subidas).
function nombreImagen(codigo, categoria) {
  const cod = String(codigo || "").toLowerCase();
  if (!categoria) return cod;
  // normalizar la categoría: minúsculas, sin espacios ni acentos
  const cat = String(categoria).toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
  return cod + "_" + cat;
}

// deduce la categoría de un código buscándolo en el stock actual (para historial/cambios/cuentas,
// que no guardan la categoría). Si no lo encuentra, devuelve null (cae a imagen vieja por código).
function categoriaDeStock(codigo) {
  const f = (typeof State !== "undefined" && State.stock) ? State.stock.find((s) => s.codigo === codigo) : null;
  return f ? f.categoria : null;
}

function imgPrenda(codigo, categoria) {
  if (!codigo) return "";
  const nombre = nombreImagen(codigo, categoria);
  if (!CONFIG.MODO_PRUEBA && CONFIG.SUPABASE_URL) {
    return CONFIG.SUPABASE_URL + "/storage/v1/object/public/prendas/" + nombre + ".png";
  }
  return "img/" + nombre + ".png";
}
