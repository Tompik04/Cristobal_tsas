/* ============================================================
   VISTA CAMBIOS — ventas de los últimos 30 días con su estado
   ============================================================ */

function renderCambios(root) {
  root.innerHTML = `
    <p class="view-title">CAMBIOS</p>
    <div id="cambiosFiltros"></div>
    <div class="cambios-list" id="cambiosList"><div class="soon"><i class="ti ti-loader"></i><p>Cargando ventas...</p></div></div>
    <div id="cambiosBarra"></div>`;
  cargarCambios();
}

let _ventasCambios = [];
// fecha en que se realiza el cambio (elegible: puede ser un día anterior)
let _fechaCambio = null;
// ids de ventas seleccionadas para un cambio de VARIAS prendas
let _cambiosSel = new Set();

/* ===== DEVOLUCIONES PARCIALES =====
   Una línea de venta puede tener VARIAS unidades de la misma prenda (x2, x3):
   es una sola fila de `ventas` con `cantidad` y el precio de todas juntas.
   La fila se trataba como un bloque, así que si el cliente volvía con una sola
   igual se le acreditaba el valor de las dos, volvían las dos al stock y la
   línea entera quedaba "cambiada" (la que se quedaba perdía su derecho a
   cambio). Por eso ahora cada fila dice cuántas unidades está devolviendo. */
let _devolver = {}; // idVenta -> unidades que devuelve el cliente

function unidadesDevueltas(v) {
  const total = v.cantidad || 1;
  // una prenda de cuenta corriente tiene su propio cierre: va entera
  if (total <= 1 || v.esItemCuenta) return total;
  // ya decidido (el objeto viaja hasta el popup de intercambio)
  if (v.cantidadDevuelta != null) return Math.min(total, Math.max(1, v.cantidadDevuelta));
  const n = Number(_devolver[v.id]);
  return (n >= 1 && n <= total) ? n : 1; // por defecto vuelve UNA sola
}
// lo que pagó la línea completa (todas sus unidades)
function valorLinea(v) {
  return (v.precioProducto != null ? v.precioProducto : v.precioBase) || 0;
}
// lo que se le acredita por lo que realmente devuelve
function valorDevueltoDe(v) {
  return valorLinea(v) * (unidadesDevueltas(v) / (v.cantidad || 1));
}
// la venta tal como entra al cambio, con las unidades ya fijadas
function ventaParaCambio(v) {
  return Object.assign({}, v, { cantidadDevuelta: unidadesDevueltas(v) });
}

async function cargarCambios() {
  const list = document.getElementById("cambiosList");
  _cambiosSel = new Set(); // limpiar selección al recargar
  _devolver = {};            // y volver a 'devuelve una' en cada fila
  const res = await API.getVentas();
  if (!res.ok) { list.innerHTML = `<div class="soon"><i class="ti ti-alert-triangle"></i><p>No se pudieron cargar las ventas.</p></div>`; return; }

  const limiteDias = CONFIG.DIAS_HISTORIAL_CAMBIOS;
  const desde = new Date(); desde.setDate(desde.getDate() - limiteDias);

  // Las prendas de cuenta corriente no son ventas (viven en cuenta_items), por
  // eso antes no aparecian aca y no se podian cambiar desde ningun lado. Se
  // normalizan a la forma de una venta para poder mostrarlas en la misma lista.
  const rc = await API.getCuentas();
  const itemsCuenta = (rc && rc.ok && rc.items ? rc.items : [])
    // una diferencia de cambio anotada en la cuenta no es una prenda que se
    // llevó el cliente: suma deuda, pero no hay nada que cambiar
    .filter((i) => !i.esDiferencia)
    .map((i) => {
      // si la prenda entró por un cambio, el cliente la tiene desde ESE día, no
      // desde la compra original: la fecha que se muestra y la ventana de
      // cambio salen del cambio. `i.fecha` no se mueve porque es la que ordena
      // el reparto FIFO de los pagos de la cuenta.
      const ultimo = (i.cambios && i.cambios.length) ? i.cambios[i.cambios.length - 1] : null;
      const cuando = (ultimo && ultimo.fecha) || i.fecha;
      const inicio = i.inicioCambio || fechaLocalISO(i.fecha);
      const credito = (i.precio || 0) * (i.cantidad || 1);
      const cta = (rc.cuentas || []).find((c) => c.id === i.cuentaId);
      return {
        id: i.id, codigo: i.codigo, marca: i.marca, talle: i.talle, color: i.color,
        cantidad: i.cantidad || 1, oferta: 0,
        precioBase: credito, precioProducto: credito,
        fechaHora: cuando,
        inicioCambio: inicio, limiteCambio: sumarDias(inicio, CONFIG.DIAS_CAMBIO),
        esItemCuenta: true, cuentaId: i.cuentaId, itemCuenta: i,
        nombreCuenta: cta ? `${cta.nombre} ${cta.apellido || ""}`.trim() : "Cuenta corriente",
      };
    })
    .filter((v) => v.fechaHora && new Date(v.fechaHora) >= desde);

  _ventasCambios = res.ventas
    .filter((v) => !v.restaurada && !v.cambiada && !v.voucherGenerado && new Date(v.fechaHora) >= desde)
    .concat(itemsCuenta)
    .sort((a, b) => new Date(b.fechaHora) - new Date(a.fechaHora));

  // barra de filtros
  const fcont = document.getElementById("cambiosFiltros");
  // si se cambió de sección mientras cargaba, el contenedor ya no está
  if (!fcont) return;
  fcont.innerHTML = "";
  const tallesDisp = ordenarTalles(new Set(_ventasCambios.map((v) => v.talle)));
  const coloresDisp = [...new Set(_ventasCambios.map((v) => v.color))];
  const barra = crearBarraFiltros({
    placeholder: "Buscar por marca o código...",
    campos: [
      { id: "talle", label: "Talle", tipo: "select", opciones: tallesDisp },
      { id: "color", label: "Color", tipo: "select", opciones: coloresDisp },
      { id: "fecha", label: "Fecha de compra", tipo: "date" },
    ],
    onChange: (f) => pintarCambios(f),
  });
  fcont.appendChild(barra);

  pintarCambios({});
}

function pintarCambios(f) {
  const list = document.getElementById("cambiosList");
  let lista = _ventasCambios.slice();
  // nombreCuenta: la fila de una prenda de cuenta corriente muestra el nombre
  // del cliente, así que buscar por ese nombre tiene que encontrarla.
  if (f.q) lista = lista.filter((v) => coincideTexto(v, f.q, ["marca", "codigo", "nombreCuenta"]));
  if (f.talle) lista = lista.filter((v) => v.talle === f.talle);
  if (f.color) lista = lista.filter((v) => v.color === f.color);
  if (f.fecha) lista = lista.filter((v) => fechaLocalISO(v.fechaHora) === f.fecha);

  if (!lista.length) {
    list.innerHTML = `<div class="soon"><i class="ti ti-receipt-off"></i><p>Sin ventas que coincidan.</p></div>`;
    actualizarBarraCambios();
    return;
  }
  list.innerHTML = lista.map(crowHTML).join("");
  lista.forEach((v) => bindCrow(list, v));
  actualizarBarraCambios();
}

// barra inferior para el cambio de VARIAS prendas (aparece con 1+ seleccionadas)
function actualizarBarraCambios() {
  const cont = document.getElementById("cambiosBarra");
  if (!cont) return;
  const ids = [..._cambiosSel].filter((id) => _ventasCambios.some((v) => v.id === id));
  _cambiosSel = new Set(ids); // descartar ids que ya no están en la lista
  if (!ids.length) { cont.innerHTML = ""; return; }
  cont.innerHTML = `
    <div class="cambios-actionbar">
      <span><i class="ti ti-checkbox"></i> ${ids.length} seleccionada${ids.length === 1 ? "" : "s"}</span>
      <div class="cab-btns">
        <button class="btn-ghost" id="cambSelLimpiar">Limpiar</button>
        <button class="btn-primary" id="cambSelIr">Elegir prendas nuevas</button>
      </div>
    </div>`;
  document.getElementById("cambSelLimpiar").onclick = () => {
    _cambiosSel.clear();
    document.querySelectorAll('.crow [data-act="selc"]').forEach((c) => (c.checked = false));
    actualizarBarraCambios();
  };
  document.getElementById("cambSelIr").onclick = () => {
    const ventas = _ventasCambios.filter((v) => _cambiosSel.has(v.id)).map(ventaParaCambio);
    if (ventas.length) empezarCambio(ventas);
  };
}

// límite que le correspondería a la venta por defecto (inicio + DIAS_CAMBIO).
// A diferencia del vencimiento de cuenta corriente, acá la columna siempre tiene
// valor, así que "corrido a mano" se deduce comparando contra este cálculo.
function limiteCambioPorDefecto(v) {
  return v.inicioCambio ? sumarDias(v.inicioCambio, CONFIG.DIAS_CAMBIO) : null;
}
function limiteCambioCorrido(v) {
  const def = limiteCambioPorDefecto(v);
  return !!(def && v.limiteCambio && v.limiteCambio !== def);
}

// estado de la ventana de cambio de una venta
function estadoCambio(v) {
  const hoy = new Date(); hoy.setHours(0,0,0,0);
  const inicio = v.inicioCambio ? new Date(v.inicioCambio + "T00:00:00") : null;
  const limite = v.limiteCambio ? new Date(v.limiteCambio + "T00:00:00") : null;
  if (!inicio || !limite) return { tipo: "no", label: "Sin datos de cambio" };
  if (hoy < inicio) return { tipo: "espera", label: `Cambio desde ${fmtFecha(v.inicioCambio)}` };
  if (hoy > limite) return { tipo: "vencido", label: "Vencido" };
  return { tipo: "ok", label: `Cambio hasta ${fmtFecha(v.limiteCambio)}` };
}

function fmtFecha(iso) {
  if (!iso) return "—";
  const d = new Date(iso.length <= 10 ? iso + "T00:00:00" : iso);
  return d.toLocaleDateString("es-AR", { day: "2-digit", month: "2-digit", year: "2-digit", timeZone: "America/Argentina/Buenos_Aires" });
}
function fmtFechaHora(iso) {
  const d = new Date(iso);
  const tz = { timeZone: "America/Argentina/Buenos_Aires" };
  return d.toLocaleDateString("es-AR", Object.assign({ day: "2-digit", month: "2-digit" }, tz)) + " " +
         d.toLocaleTimeString("es-AR", Object.assign({ hour: "2-digit", minute: "2-digit" }, tz));
}

function crowHTML(v) {
  const est = estadoCambio(v);
  // ahora el intercambio se habilita SIEMPRE
  const claseFila = est.tipo === "vencido" ? "expirado" : (est.tipo === "espera" ? "pendiente-ventana" : "");
  const claseEstado = est.tipo === "vencido" ? "vencido" : est.tipo;
  const ofertaTxt = v.oferta ? ` · ${v.oferta}% off` : "";
  // con varias unidades hay que poder devolver solo algunas: el precio grande
  // es lo que se acredita por lo que trae, no el total de la línea
  const unidades = v.cantidad || 1;
  const varias = unidades > 1 && !v.esItemCuenta;
  const dev = unidadesDevueltas(v);
  const precioHTML = varias
    ? `<div class="c-precio">
        <span class="c-precio-parcial" data-rol="credito">${formatPrecio(valorLinea(v) * dev / unidades)}</span>
        <span class="c-precio-total">${formatPrecio(valorLinea(v) / unidades)} c/u · ${formatPrecio(valorLinea(v))} las ${unidades}</span>
      </div>`
    : `<div class="c-precio">${formatPrecio(valorLinea(v))}</div>`;
  const selDev = varias
    ? `<span class="c-devuelve">Devuelve
        <select data-act="devcant">${Array.from({ length: unidades }, (_, i) => i + 1)
          .map((n) => `<option value="${n}"${n === dev ? " selected" : ""}>${n}</option>`).join("")}</select>
        de ${unidades}</span>`
    : "";
  return `
    <div class="crow ${claseFila}${v.esItemCuenta ? " crow-cuenta" : ""}" data-id="${v.id}">
      <label class="crow-sel">${v.esItemCuenta ? "" : `<input type="checkbox" data-act="selc">`}</label>
      <div class="pcell">
        <img class="pimg" src="${imgPrenda(v.codigo, categoriaDeStock(v.codigo))}" alt="" onerror="this.style.opacity=0.3">
        <div class="pinfo"><span class="pmarca">${v.marca}</span><span class="pcod">${v.codigo}</span></div>
      </div>
      <div class="c-meta">
        <span class="c-vars">Talle <strong>${talleLegiblePorCodigo(v.talle, v.codigo)}</strong> · Color <strong>${v.color}</strong> · x${v.cantidad}${ofertaTxt}</span>
        <span class="c-fecha">${fmtFechaHora(v.fechaHora)}${v.esItemCuenta ? ` · <span class="c-cta-tag"><i class="ti ti-user-dollar"></i> ${escAttr(v.nombreCuenta)}</span>` : ""}</span>
        <span class="c-estado ${claseEstado}">${est.label}${limiteCambioCorrido(v) ? ` <i class="ti ti-calendar-check" title="Fecha corrida a mano"></i>` : ""}</span>
        ${selDev}
      </div>
      ${precioHTML}
      <div class="c-acts">
        ${v.esItemCuenta ? "" : `
        <button class="c-swap c-fecha-btn" data-act="editlimite" title="Corregir la fecha límite de cambio">
          <i class="ti ti-calendar"></i>
        </button>
        <button class="c-swap c-voucher" data-act="voucher" title="Cambiar por un voucher">
          <i class="ti ti-ticket"></i>
        </button>`}
        <button class="c-swap" data-act="swap" title="Realizar cambio">
          <i class="ti ti-arrows-exchange"></i>
        </button>
      </div>
    </div>`;
}

// Arranca el cambio por el lado correcto: primero lo que DEVUELVE el cliente.
// Si el carrito ya tiene prendas (venías del flujo viejo), se va derecho a
// confirmar en vez de hacerte elegir de nuevo.
function empezarCambio(ventas) {
  if (State.carrito.length) return abrirIntercambio(ventas);
  iniciarCambio(ventas);
}

function bindCrow(list, v) {
  const row = list.querySelector(`.crow[data-id="${v.id}"]`);
  const swap = row.querySelector('[data-act="swap"]');
  // cuántas unidades devuelve (solo en líneas de más de una)
  const selDev = row.querySelector('[data-act="devcant"]');
  if (selDev) selDev.onchange = () => {
    _devolver[v.id] = Number(selDev.value) || 1;
    // refrescar el crédito de ESTA fila, sin repintar la lista entera
    const el = row.querySelector('[data-rol="credito"]');
    if (el) el.textContent = formatPrecio(valorDevueltoDe(v));
  };
  // una prenda de cuenta corriente arranca su propio flujo: no es una venta y
  // el cierre tiene que ofrecer que la diferencia vaya a la deuda o se cobre
  if (v.esItemCuenta) {
    if (swap) swap.onclick = () => iniciarCambio([v]);
    return;
  }
  if (swap) swap.onclick = () => {
    const est = estadoCambio(v);
    if (est.tipo === "vencido") {
      dobleConfirmacion({
        titulo: "Cambio fuera de fecha",
        mensaje1: `La venta de ${v.codigo} está fuera del período de cambio (vencido).`,
        mensaje2: "Vas a hacer un cambio de forma excepcional sobre una venta vencida. ¿Confirmás?",
        textoBoton: "Hacer cambio igual",
        onOk: () => empezarCambio([ventaParaCambio(v)]),
      });
    } else {
      empezarCambio([ventaParaCambio(v)]);
    }
  };
  // cambiar la prenda por un voucher en vez de por otra prenda.
  // Misma implementación que usa Historial (vive en vouchers.js): la prenda vuelve
  // al stock, la venta sigue contando el día que se cobró y queda marcada como que
  // ya generó voucher, así no se puede cambiar ni restaurar después.
  const vou = row.querySelector('[data-act="voucher"]');
  if (vou) vou.onclick = () => {
    const abrir = () => abrirVoucherDesdeVenta(v, { unidades: unidadesDevueltas(v), onListo: cargarCambios });
    const est = estadoCambio(v);
    if (est.tipo === "vencido") {
      dobleConfirmacion({
        titulo: "Cambio fuera de fecha",
        mensaje1: `La venta de ${v.codigo} está fuera del período de cambio (vencido).`,
        mensaje2: "Vas a generar un voucher de forma excepcional sobre una venta vencida. ¿Confirmás?",
        textoBoton: "Generar voucher igual",
        onOk: abrir,
      });
    } else {
      abrir();
    }
  };
  // corregir la fecha límite de cambio (excepción manual)
  const lim = row.querySelector('[data-act="editlimite"]');
  if (lim) lim.onclick = (e) => { e.stopPropagation(); abrirEditarLimiteCambio(v); };
  // checkbox de selección para cambio de VARIAS prendas
  const chk = row.querySelector('[data-act="selc"]');
  if (chk) {
    chk.checked = _cambiosSel.has(v.id);
    chk.onclick = (e) => {
      e.stopPropagation();
      if (chk.checked) _cambiosSel.add(v.id); else _cambiosSel.delete(v.id);
      actualizarBarraCambios();
    };
  }
}

// ---- Corregir la fecha límite de cambio de una venta ----
// Caso de uso: la ventana de cambio se pasó de fecha pero se le quiere dar unos
// días más al cliente. Antes solo se podía forzar el cambio con doble
// confirmación, que quedaba como excepción forzada en vez de fecha corregida.
function abrirEditarLimiteCambio(v) {
  const pordef = limiteCambioPorDefecto(v);
  const corrido = limiteCambioCorrido(v);
  const est = estadoCambio(v);

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="elOv"></div>
    <div class="modal">
      <h2>Corregir fecha de cambio</h2>
      <p class="dc-msg"><strong>${escAttr(v.marca || v.codigo)}</strong> · ${escAttr(talleLegiblePorCodigo(v.talle, v.codigo))}/${escAttr(v.color)}</p>
      <div class="field">
        <label>Se puede cambiar hasta el</label>
        <input class="sinput" type="date" id="elFecha" value="${v.limiteCambio || ""}" min="${v.inicioCambio || ""}">
      </div>
      <p class="ev-nota">
        Vendida el <strong>${fmtFecha(v.fechaHora)}</strong> · estado actual: <strong>${est.label}</strong>.
        ${pordef ? `<br>Por defecto vencía el <strong>${fmtFecha(pordef)}</strong> (${CONFIG.DIAS_CAMBIO} días desde la venta).` : ""}
        ${corrido ? `<br>Hoy tiene una corrección manual cargada.` : ""}
      </p>
      <p class="gv-aviso"><i class="ti ti-info-circle"></i> Corriendo la fecha, la venta vuelve a estar en período de cambio y deja de pedir confirmación por vencida.</p>
      <div class="modal-actions">
        ${corrido && pordef ? `<button class="btn-ghost" id="elReset">Volver al de siempre</button>` : ""}
        <button class="btn-ghost" id="elCancel">Cancelar</button>
        <button class="btn-primary" id="elSave">Guardar</button>
      </div>
    </div>`;

  document.getElementById("elOv").onclick = cerrarModal;
  document.getElementById("elCancel").onclick = cerrarModal;

  const guardar = async (fecha, btn, msg) => {
    btn.disabled = true; btn.textContent = "Guardando...";
    const r = await API.actualizarLimiteCambio(v.id, fecha);
    if (!r.ok) { btn.disabled = false; btn.textContent = "Guardar"; return toast("No se pudo guardar la fecha"); }
    v.limiteCambio = fecha;
    cerrarModal();
    toast(msg);
    cargarCambios();
  };

  const btnReset = document.getElementById("elReset");
  if (btnReset) btnReset.onclick = () => guardar(pordef, btnReset, `Vuelto al límite de siempre (${fmtFecha(pordef)})`);

  unaVez(document.getElementById("elSave"), () => {
    const nueva = document.getElementById("elFecha").value;
    if (!nueva) return toast("Elegí una fecha");
    if (v.inicioCambio && nueva < v.inicioCambio) return toast("La fecha no puede ser anterior a la venta");
    guardar(nueva, document.getElementById("elSave"), `Se puede cambiar hasta el ${fmtFecha(nueva)}`);
  });
}

// " · x1 de 2" cuando la línea tenía varias unidades y vuelve solo una parte
function detalleUnidades(v) {
  const total = v.cantidad || 1;
  if (total <= 1) return "";
  const dev = unidadesDevueltas(v);
  return dev < total ? ` · x${dev} de ${total}` : ` · x${total}`;
}

// ---- Popup de intercambio ----
function abrirIntercambio(ventas) {
  const lista = Array.isArray(ventas) ? ventas : [ventas];
  if (!lista.length) return;
  if (!State.carrito.length) {
    // no debería pasar (el flujo arranca en Cambios y la barra pide las prendas),
    // pero si el carrito quedó vacío se vuelve a elegir en vez de dejar un cartel
    return iniciarCambio(lista);
  }

  const totalNuevas = State.carrito.reduce((a, l) => a + precioLinea(l), 0);

  // valor que realmente pagó lo que el cliente trae (con su descuento).
  // Si la línea tenía varias unidades y vuelve con una, acredita la parte.
  const valorPagado = (v) => valorDevueltoDe(v);

  // ===== Valor que se le acredita al cliente por lo que devuelve =====
  let valorDevuelto, descuentoPersiste = false, pagoConDescuento = 0;
  if (lista.length === 1) {
    // Cambio de 1 prenda: el descuento "persiste" (se acredita el precio PLENO de lista)
    // si la prenda nueva es del mismo modelo o vale lo mismo de lista. Así, cambiar una
    // prenda con descuento por otra equivalente no le cuesta nada al cliente.
    const venta = lista[0];
    const propDev = unidadesDevueltas(venta) / (venta.cantidad || 1);
    pagoConDescuento = valorPagado(venta);
    // el precio de lista también es por lo que trae, no por la línea entera
    const precioListaOriginal = (venta.precioBase || 0) * propDev;
    const tuvoDescuento = pagoConDescuento < precioListaOriginal - 0.5;
    const hayEquivalente = State.carrito.some((l) => {
      const listaNueva = precioListaDeLinea(l);
      return l.codigo === venta.codigo || Math.abs(listaNueva - precioListaOriginal) < 0.5;
    });
    descuentoPersiste = tuvoDescuento && hayEquivalente;
    valorDevuelto = descuentoPersiste ? precioListaOriginal : pagoConDescuento;
  } else {
    // Cambio de VARIAS prendas: se acredita lo que pagó por cada una, sumado.
    valorDevuelto = lista.reduce((a, v) => a + valorPagado(v), 0);
  }
  const diferencia = totalNuevas - valorDevuelto; // + cliente paga / - voucher

  // tarjeta(s) de lo que devuelve
  const cardDevuelta = (lista.length === 1)
    ? `<div class="swap-card">
        <img src="${imgPrenda(lista[0].codigo, categoriaDeStock(lista[0].codigo))}" onerror="this.style.opacity=0.3">
        <div class="sc-info">
          <strong>${lista[0].marca}</strong>
          <span class="sc-cod">${lista[0].codigo} · ${talleLegiblePorCodigo(lista[0].talle, lista[0].codigo)}/${lista[0].color}${detalleUnidades(lista[0])}</span>
          <span class="sc-price">${formatPrecio(valorDevuelto)}</span>
          ${descuentoPersiste ? `<span class="sc-desc-persiste"><i class="ti ti-discount-check"></i> Descuento trasladado (pagó ${formatPrecio(pagoConDescuento)})</span>` : ""}
        </div>
      </div>`
    : lista.map((venta) => `
      <div class="swap-card">
        <img src="${imgPrenda(venta.codigo, categoriaDeStock(venta.codigo))}" onerror="this.style.opacity=0.3">
        <div class="sc-info">
          <strong>${venta.marca}</strong>
          <span class="sc-cod">${venta.codigo} · ${talleLegiblePorCodigo(venta.talle, venta.codigo)}/${venta.color}${detalleUnidades(venta)}</span>
          <span class="sc-price">${formatPrecio(valorPagado(venta))}</span>
        </div>
      </div>`).join("");

  const cardsNuevas = State.carrito.map((l) => `
    <div class="swap-card">
      <img src="${imgPrenda(l.codigo, categoriaDeStock(l.codigo))}" onerror="this.style.opacity=0.3">
      <div class="sc-info">
        <strong>${l.marca}</strong>
        <span class="sc-cod">${l.codigo} · ${talleLegiblePorCodigo(l.talle, l.codigo)}/${l.color} · x${l.cantidad}</span>
        <span class="sc-price">${formatPrecio(precioLinea(l))}</span>
      </div>
    </div>`).join("");

  let diffHTML;
  if (diferencia > 0) {
    diffHTML = `<div class="modal-total"><span>El cliente paga</span><span class="pay">${formatPrecio(diferencia)}</span></div>
      <p class="swap-note">Se pedirá método de pago al confirmar.</p>`;
  } else if (diferencia < 0) {
    diffHTML = `<div class="modal-total"><span>Saldo a favor (voucher)</span><span class="credit">${formatPrecio(-diferencia)}</span></div>
      <p class="swap-note">Se generará un voucher por la diferencia.</p>`;
  } else {
    diffHTML = `<div class="modal-total"><span>Diferencia</span><span>$0</span></div>
      <p class="swap-note">El cambio es exacto.</p>`;
  }

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="ov"></div>
    <div class="modal swap-modal">
      <h2>Intercambio</h2>
      <div class="swap-cols">
        <div class="swap-side">
          <h3>Devuelve (${lista.length})</h3>
          <div class="swap-list">${cardDevuelta}</div>
        </div>
        <div class="swap-arrow"><i class="ti ti-arrows-exchange"></i></div>
        <div class="swap-side">
          <h3>Se lleva (${State.carrito.length})</h3>
          <div class="swap-list">${cardsNuevas || '<p class="swap-empty">Carrito vacío</p>'}</div>
        </div>
      </div>
      <div class="swap-diff">${diffHTML}</div>
      <div class="field swap-fecha">
        <label>Fecha del cambio</label>
        <input class="sinput" type="datetime-local" id="swapFecha" value="${ahoraLocalInput()}">
      </div>
      <div class="modal-actions">
        <button class="btn-ghost" id="swapCancel">Cancelar</button>
        <button class="btn-primary" id="swapNext">${diferencia > 0 ? "Continuar al pago" : "Confirmar cambio"}</button>
      </div>
    </div>`;

  document.getElementById("ov").onclick = cerrarModal;
  document.getElementById("swapCancel").onclick = cerrarModal;
  unaVez(document.getElementById("swapNext"), () => {
    // guardar la fecha elegida (el popup siguiente reemplaza el HTML)
    const fv = document.getElementById("swapFecha").value;
    _fechaCambio = fv ? new Date(fv).toISOString() : new Date().toISOString();
    if (diferencia > 0) {
      abrirPagoDiferencia(lista, diferencia);
    } else if (diferencia < 0) {
      abrirDatosVoucher(lista, -diferencia);
    } else {
      confirmarIntercambio(lista, { diferencia, voucher: 0, metodoPago: null, datosVoucher: null });
    }
  });
}

// pedir nombre + teléfono para el voucher del saldo a favor
function abrirDatosVoucher(ventas, monto) {
  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="ov"></div>
    <div class="modal">
      <h2>Voucher por saldo a favor</h2>
      <div class="modal-total"><span>Saldo a favor</span><span class="credit">${formatPrecio(monto)}</span></div>
      <p class="login-sub" style="text-align:center">Datos del cliente para el voucher</p>
      <div class="field"><label>Nombre</label><input class="sinput" id="vName" placeholder="Nombre y apellido"></div>
      <div class="field"><label>Teléfono</label><input class="sinput" id="vPhone" placeholder="Ej. 2915551234" inputmode="numeric"></div>
      <div class="modal-actions">
        <button class="btn-ghost" id="vCancel">Volver</button>
        <button class="btn-primary" id="vConfirm">Generar y confirmar</button>
      </div>
    </div>`;
  document.getElementById("ov").onclick = cerrarModal;
  document.getElementById("vCancel").onclick = () => abrirIntercambio(ventas);
  document.getElementById("vConfirm").onclick = () => {
    const nombre = document.getElementById("vName").value.trim();
    const telefono = document.getElementById("vPhone").value.trim();
    if (!nombre) return toast("Falta el nombre");
    if (!telefono) return toast("Falta el teléfono");
    confirmarIntercambio(ventas, {
      diferencia: -monto, voucher: monto, metodoPago: null,
      datosVoucher: { nombre, telefono },
    });
  };
}

// si el cliente debe pagar, pedir método de pago (simple o dividido, con vuelto y voucher)
async function abrirPagoDiferencia(ventas, diferencia) {
  let modoDividido = false;
  let modoCuenta = false; // la diferencia no se cobra: se anota en una cuenta corriente
  let metodo1 = null;
  let voucherSel = null;
  const diferenciaOriginal = diferencia;
  let base = diferencia; // puede cambiar si se aplica descuento/adicional a la diferencia

  // cargar vouchers disponibles para aplicar
  const rv = await API.getVouchers();
  const vouchersDisp = rv.ok
    ? rv.vouchers.filter((v) => !v.usado && diasParaVencer(v.vencimiento) >= 0)
    : [];

  // cuentas corrientes, para poder anotarle la diferencia a un cliente en vez
  // de cobrarsela
  const rCtas = await API.getCuentas();
  const cuentasDisp = (rCtas && rCtas.ok ? rCtas.cuentas : [])
    .slice()
    .sort((a, b) => `${a.nombre} ${a.apellido}`.localeCompare(`${b.nombre} ${b.apellido}`, "es"));
  const opcCuentas = `<option value="">Elegí la cuenta…</option>`
    + cuentasDisp.map((c) => `<option value="${c.id}">${escAttr(`${c.nombre} ${c.apellido || ""}`.trim())}</option>`).join("")
    + `<option value="__nueva">+ Cuenta nueva</option>`;

  const opcVouchers = `<option value="">Sin voucher</option>` +
    vouchersDisp.map((v) => {
      const val = v.tipo === "descuento" ? `${v.descuento}% off` : formatPrecio(v.monto);
      return `<option value="${v.id}">${v.nombre || v.id} · ${val}</option>`;
    }).join("");

  const pagos1 = MEDIOS_PAGO.map((m) => `<button class="pay-opt" data-m1="${m}">${m}</button>`).join("");

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="ov"></div>
    <div class="modal">
      <h2>Pago de diferencia</h2>
      <div class="modal-line"><span>Diferencia a pagar</span><strong>${formatPrecio(base)}</strong></div>

      <div class="pay-mode pay-mode-3">
        <button class="pay-mode-btn selected" id="modoSimple">Pago simple</button>
        <button class="pay-mode-btn" id="modoDiv">Dividido</button>
        <button class="pay-mode-btn" id="modoCta">A cuenta</button>
      </div>

      <button class="btn-factura-manual" id="btnFacturaManual"><i class="ti ti-file-invoice"></i> Hacer factura</button>

      <div id="paySimple">
        <p class="login-sub" style="text-align:center">Método de pago</p>
        <div class="pay-grid">${pagos1}</div>
      </div>

      <div id="payDividido" style="display:none">
        <div class="split-row">
          <div class="field"><label>Método 1</label><select id="selM1">${MEDIOS_PAGO.map((m) => `<option value="${m}">${m}</option>`).join("")}</select></div>
          <div class="field"><label>Monto en método 1</label><input type="number" id="montoM1" min="0" placeholder="$"></div>
        </div>
        <div class="split-row">
          <div class="field"><label>Método 2 (resto)</label><select id="selM2">${MEDIOS_PAGO.map((m, i) => `<option value="${m}"${i === 1 ? " selected" : ""}>${m}</option>`).join("")}</select></div>
          <div class="field"><label>Monto en método 2</label><input type="text" id="montoM2" disabled value="—"></div>
        </div>
      </div>

      <div id="payCuenta" style="display:none">
        <p class="login-sub" style="text-align:center">La diferencia queda anotada como deuda del cliente. Hoy no entra plata.</p>
        <div class="field"><label>Cuenta corriente</label><select id="selCuenta" class="sinput">${opcCuentas}</select></div>
        <div id="ctaNuevaCampos" style="display:none">
          <div class="split-row">
            <div class="field"><label>Nombre</label><input type="text" id="ctaNuevoNom" class="sinput" placeholder="Nombre"></div>
            <div class="field"><label>Apellido</label><input type="text" id="ctaNuevoApe" class="sinput" placeholder="Apellido"></div>
          </div>
          <div class="field"><label>Teléfono</label><input type="tel" id="ctaNuevoTel" class="sinput" placeholder="Opcional"></div>
        </div>
      </div>

      <div class="desc-pago-box" style="margin-top:0.6rem">
        <label class="desc-check-row">
          <input type="checkbox" id="difAjusCheck" class="evar-chk">
          <span>Aplicar desc/adic a la diferencia</span>
        </label>
        <div id="difAjusCampos" class="desc-campos" style="display:none">
          <div class="split-row">
            <div class="field"><label>Nueva diferencia ($)</label><input type="number" id="difAjusMonto" class="sinput" min="0" placeholder="$"></div>
            <div class="field"><label>Variación (%)</label><input type="number" id="difAjusPct" class="sinput" placeholder="-20 / +10"></div>
          </div>
          <p class="desc-info" id="difAjusInfo"></p>
        </div>
      </div>

      <div class="field" style="margin-top:0.5rem">
        <label>Aplicar voucher</label>
        <select id="selVoucher" class="sinput">${opcVouchers}</select>
      </div>

      <div class="swap-diff" style="border-top:1px solid var(--oak-20);padding-top:1rem">
        <div class="modal-line descuento-line" id="descLine" style="display:none"><span id="descLabel">Voucher</span><strong id="descVal">$0</strong></div>
        <div class="modal-line" id="recLine" style="display:none"><span>Recargo tarjeta (${Math.round(CONFIG.RECARGO_TARJETA * 100)}%)</span><strong id="recVal">$0</strong></div>
        <div class="modal-total"><span id="difTotalLabel">Total a cobrar</span><span id="difTotal">${formatPrecio(base)}</span></div>
      </div>

      <div class="vuelto-box" id="vueltoBox" style="display:none">
        <div class="field"><label>Paga con</label><input type="number" id="pagaCon" class="sinput" min="0" placeholder="$ que entrega el cliente"></div>
        <div class="modal-total"><span>Vuelto</span><span id="vueltoVal">$0</span></div>
      </div>

      <div class="modal-actions">
        <button class="btn-ghost" id="payCancel">Volver</button>
        <button class="btn-primary" id="payConfirm" disabled>Confirmar cambio</button>
      </div>
    </div>`;

  const btn = document.getElementById("payConfirm");
  const recLine = document.getElementById("recLine");
  const recVal = document.getElementById("recVal");
  const difTotal = document.getElementById("difTotal");
  const paySimple = document.getElementById("paySimple");
  const payDividido = document.getElementById("payDividido");
  const selM1 = document.getElementById("selM1");
  const selM2 = document.getElementById("selM2");
  const montoM1 = document.getElementById("montoM1");
  const montoM2 = document.getElementById("montoM2");

  const payCuenta = document.getElementById("payCuenta");
  const selCuenta = document.getElementById("selCuenta");
  const ctaNuevaCampos = document.getElementById("ctaNuevaCampos");
  const difTotalLabel = document.getElementById("difTotalLabel");

  const selVoucher = document.getElementById("selVoucher");
  const descLine = document.getElementById("descLine");
  const descVal = document.getElementById("descVal");
  const descLabel = document.getElementById("descLabel");

  document.getElementById("ov").onclick = cerrarModal;
  document.getElementById("payCancel").onclick = () => abrirIntercambio(ventas);

  // --- descuento / adicional sobre la diferencia a pagar ---
  const difAjusCheck = document.getElementById("difAjusCheck");
  const difAjusCampos = document.getElementById("difAjusCampos");
  const difAjusMonto = document.getElementById("difAjusMonto");
  const difAjusPct = document.getElementById("difAjusPct");
  const difAjusInfo = document.getElementById("difAjusInfo");

  function refrescarDifInfo() {
    if (!difAjusCheck.checked) { difAjusInfo.textContent = ""; return; }
    const d = base - diferenciaOriginal;
    if (Math.abs(d) < 1) { difAjusInfo.textContent = "Sin cambios sobre la diferencia."; difAjusInfo.className = "desc-info"; return; }
    const pct = diferenciaOriginal > 0 ? Math.abs(Math.round((d / diferenciaOriginal) * 100)) : 0;
    if (d < 0) { difAjusInfo.className = "desc-info"; difAjusInfo.innerHTML = `<strong>Descuento</strong> de ${formatPrecio(-d)} (−${pct}%)`; }
    else { difAjusInfo.className = "desc-info adic-info"; difAjusInfo.innerHTML = `<strong>Adicional</strong> de ${formatPrecio(d)} (+${pct}%)`; }
  }

  difAjusCheck.onchange = () => {
    difAjusCampos.style.display = difAjusCheck.checked ? "block" : "none";
    if (!difAjusCheck.checked) { base = diferenciaOriginal; difAjusMonto.value = ""; difAjusPct.value = ""; difAjusInfo.textContent = ""; }
    recalcular();
  };
  difAjusMonto.oninput = () => {
    let m = Number(difAjusMonto.value);
    if (isNaN(m) || difAjusMonto.value === "") { base = diferenciaOriginal; difAjusPct.value = ""; refrescarDifInfo(); recalcular(); return; }
    if (m < 0) m = 0;
    base = m;
    difAjusPct.value = diferenciaOriginal > 0 ? Math.round(((m - diferenciaOriginal) / diferenciaOriginal) * 10000) / 100 : 0;
    refrescarDifInfo(); recalcular();
  };
  difAjusPct.oninput = () => {
    let p = Number(difAjusPct.value);
    if (isNaN(p) || difAjusPct.value === "" || difAjusPct.value === "-") { base = diferenciaOriginal; difAjusMonto.value = ""; refrescarDifInfo(); recalcular(); return; }
    if (p < -100) p = -100;
    base = diferenciaOriginal * (1 + p / 100);
    difAjusMonto.value = Math.round(base);
    refrescarDifInfo(); recalcular();
  };

  function recargoDe(monto, met) { return MEDIOS_CON_RECARGO.includes(met) ? monto * CONFIG.RECARGO_TARJETA : 0; }

  // base con el voucher aplicado (voucher primero, recargo después)
  function calcularBase() {
    let desc = 0;
    if (voucherSel) {
      if (voucherSel.tipo === "descuento") desc = base * (voucherSel.descuento / 100);
      else desc = Math.min(voucherSel.monto, base);
    }
    return { baseConDesc: Math.max(0, base - desc), desc };
  }

  function recalcular() {
    const { baseConDesc, desc } = calcularBase();
    if (desc > 0) {
      descLine.style.display = "flex";
      descLabel.textContent = voucherSel && voucherSel.tipo === "descuento" ? `Voucher ${voucherSel.descuento}%` : "Voucher";
      descVal.textContent = "− " + formatPrecio(desc);
    } else descLine.style.display = "none";

    let recargo = 0, valido = false;
    if (modoCuenta) {
      // no se cobra nada hoy: no hay recargo de tarjeta ni vuelto
      recLine.style.display = "none";
      difTotalLabel.textContent = "Se anota en la cuenta";
      difTotal.textContent = formatPrecio(baseConDesc);
      document.getElementById("vueltoBox").style.display = "none";
      const sel = selCuenta.value;
      valido = baseConDesc <= 0 || (sel === "__nueva"
        ? !!document.getElementById("ctaNuevoNom").value.trim()
        : !!sel);
      btn.disabled = !valido;
      return { recargo: 0, baseConDesc };
    }
    difTotalLabel.textContent = "Total a cobrar";
    if (!modoDividido) {
      if (metodo1) { recargo = recargoDe(baseConDesc, metodo1); valido = true; }
    } else {
      const m1 = selM1.value, m2 = selM2.value;
      const cobra1 = Number(montoM1.value) || 0;
      const factor1 = MEDIOS_CON_RECARGO.includes(m1) ? (1 + CONFIG.RECARGO_TARJETA) : 1;
      const productoM1 = cobra1 / factor1;
      const productoM2 = baseConDesc - productoM1;
      const cobra2 = productoM2 + recargoDe(productoM2, m2);
      montoM2.value = productoM2 >= 0 ? formatPrecio(cobra2) : "—";
      if (productoM1 > 0 && productoM1 < baseConDesc && combinacionPagoValida(m1, m2)) {
        recargo = recargoDe(productoM1, m1) + recargoDe(productoM2, m2);
        valido = true;
      }
    }
    // si el voucher cubre todo, no hace falta pagar
    if (baseConDesc <= 0) { valido = true; }
    if (recargo > 0) { recLine.style.display = "flex"; recVal.textContent = formatPrecio(recargo); }
    else recLine.style.display = "none";
    difTotal.textContent = formatPrecio(baseConDesc + recargo);
    btn.disabled = !valido;
    actualizarVuelto(baseConDesc, recargo);
    return { recargo, baseConDesc };
  }

  function efectivoACobrar(baseConDesc, recargo) {
    if (!modoDividido) return metodo1 === "Efectivo" ? baseConDesc + recargo : 0;
    const cobra1 = Number(montoM1.value) || 0;
    const cobra2 = (baseConDesc + recargo) - cobra1;
    let ef = 0;
    if (selM1.value === "Efectivo") ef += cobra1;
    if (selM2.value === "Efectivo") ef += cobra2;
    return ef;
  }
  function actualizarVuelto(baseConDesc, recargo) {
    const box = document.getElementById("vueltoBox");
    // el segundo argumento faltaba: `efectivoACobrar` recibia el recargo como
    // base y nada como recargo, la suma daba NaN y el vuelto no salia nunca
    const ef = modoCuenta ? 0 : efectivoACobrar(baseConDesc, recargo);
    if (ef > 0) {
      box.style.display = "";
      const paga = Number(document.getElementById("pagaCon").value) || 0;
      const vuelto = paga - ef;
      const el = document.getElementById("vueltoVal");
      if (paga > 0 && vuelto < 0) { el.textContent = "Falta " + formatPrecio(-vuelto); el.style.color = "var(--danger)"; }
      else { el.textContent = formatPrecio(vuelto >= 0 ? vuelto : 0); el.style.color = ""; }
    } else box.style.display = "none";
  }

  function elegirModo(cual) {
    modoDividido = cual === "dividido";
    modoCuenta = cual === "cuenta";
    [["modoSimple", "simple"], ["modoDiv", "dividido"], ["modoCta", "cuenta"]].forEach(([id, k]) => {
      document.getElementById(id).classList.toggle("selected", k === cual);
    });
    paySimple.style.display = cual === "simple" ? "" : "none";
    payDividido.style.display = cual === "dividido" ? "" : "none";
    payCuenta.style.display = cual === "cuenta" ? "" : "none";
    // a cuenta corriente no entra plata hoy: no hay factura que emitir
    if (modoCuenta) PanelFactura.cerrar(); else chequearFactura();
    recalcular();
  }
  document.getElementById("modoSimple").onclick = () => elegirModo("simple");
  document.getElementById("modoDiv").onclick = () => elegirModo("dividido");
  document.getElementById("modoCta").onclick = () => elegirModo("cuenta");
  selCuenta.addEventListener("change", () => {
    ctaNuevaCampos.style.display = selCuenta.value === "__nueva" ? "" : "none";
    recalcular();
  });
  ["ctaNuevoNom", "ctaNuevoApe", "ctaNuevoTel"].forEach((id) => {
    document.getElementById(id).addEventListener("input", recalcular);
  });
  // ---- factura ----
  // Antes este popup no la pedia: un cambio cobrado con tarjeta no generaba la
  // fila en `facturas` y, como la pestana Facturas lee esa tabla, la operacion
  // no aparecia en ningun lado. Mismo panel que usa la venta (js/factura.js).
  function metodosEnUso() {
    return modoDividido ? [selM1.value, selM2.value] : [metodo1];
  }
  function chequearFactura() {
    const usados = metodosEnUso().filter(Boolean);
    const conTarjeta = usados.find((m) => m === "Débito" || m === "Crédito");
    const conTransfer = usados.find((m) => m === "Transferencia");
    if (conTarjeta) return PanelFactura.abrir(conTarjeta, {
      alCerrar: () => {
        if (PanelFactura.exigeFactura(metodosEnUso())) {
          toast("La factura es obligatoria para débito y crédito");
          return false;
        }
        return true;
      },
    });
    if (conTransfer) return PanelFactura.abrir(conTransfer, {});
    PanelFactura.cerrar();
  }

  // Salida de emergencia: el panel se abre solo al elegir tarjeta, pero si por
  // lo que sea no aparecio, desde acá se abre a mano.
  const btnFacMan = document.getElementById("btnFacturaManual");
  if (btnFacMan) btnFacMan.onclick = () => {
    const usados = metodosEnUso().filter(Boolean);
    const metodo = usados.find((m) => m === "Débito" || m === "Crédito")
      || usados.find((m) => m === "Transferencia") || usados[0] || "Efectivo";
    // cerrarlo desde acá respeta la misma regla que la X del panel
    if (PanelFactura.abierto) {
      if (PanelFactura.exigeFactura(metodosEnUso())) return toast("La factura es obligatoria para débito y crédito");
      return PanelFactura.cerrar();
    }
    PanelFactura.abrir(metodo, {
      alCerrar: () => {
        if (PanelFactura.exigeFactura(metodosEnUso())) {
          toast("La factura es obligatoria para débito y crédito");
          return false;
        }
        return true;
      },
    });
  };

  document.querySelectorAll("[data-m1]").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll(".pay-opt").forEach((x) => x.classList.remove("selected"));
      b.classList.add("selected");
      metodo1 = b.dataset.m1;
      chequearFactura();
      recalcular();
    };
  });
  [selM1, selM2, montoM1].forEach((el) => el.addEventListener("input", recalcular));
  [selM1, selM2].forEach((el) => el.addEventListener("change", () => { chequearFactura(); recalcular(); }));
  document.getElementById("pagaCon").addEventListener("input", () => recalcular());
  selVoucher.addEventListener("change", () => {
    voucherSel = vouchersDisp.find((v) => v.id === selVoucher.value) || null;
    recalcular();
  });

  btn.onclick = async () => {
    const { recargo, baseConDesc } = recalcular();
    const totalCobrar = baseConDesc + recargo;

    // ---- la diferencia se anota en una cuenta corriente ----
    if (modoCuenta && baseConDesc > 0) {
      let cuentaId = selCuenta.value;
      if (cuentaId === "__nueva") {
        const nombre = document.getElementById("ctaNuevoNom").value.trim();
        if (!nombre) return toast("Falta el nombre de la cuenta");
        cuentaId = "CC-" + Date.now();
        const rn = await API.crearCuenta({
          id: cuentaId, nombre,
          apellido: document.getElementById("ctaNuevoApe").value.trim(),
          telefono: document.getElementById("ctaNuevoTel").value.trim(),
        });
        if (!rn.ok) return toast("No se pudo crear la cuenta: " + (rn.error || ""), 8000);
      }
      if (!cuentaId) return toast("Elegí la cuenta donde anotar la diferencia");
      return confirmarIntercambio(ventas, {
        diferencia: baseConDesc, voucher: 0, metodoPago: "Cuenta corriente", pagos: [],
        voucherUsado: voucherSel ? voucherSel.id : null,
        cuentaDiferencia: { cuentaId, monto: baseConDesc },
      });
    }

    const datosFac = PanelFactura.leer();
    if (PanelFactura.exigeFactura(metodosEnUso()) && !PanelFactura.incompleto()) {
      const falta = PanelFactura.queFalta(datosFac);
      if (falta) return toast(falta);
    }
    let partes;
    if (totalCobrar <= 0) {
      // el voucher cubrió todo, no entra plata
      partes = [];
    } else if (!modoDividido) {
      partes = [{ metodo: metodo1, monto: totalCobrar }];
    } else {
      const cobra1 = Number(montoM1.value) || 0;
      partes = [
        { metodo: selM1.value, monto: cobra1 },
        { metodo: selM2.value, monto: totalCobrar - cobra1 },
      ];
    }
    const metodoTxt = partes.length ? partes.map((p) => p.metodo).join(" + ") : "Voucher";

    // si el voucher de monto vale más que la diferencia, generar voucher por el sobrante
    let sobranteVoucher = null;
    if (voucherSel && voucherSel.tipo === "monto" && voucherSel.monto > base) {
      const remanente = voucherSel.monto - base;
      const vence = new Date(); vence.setDate(vence.getDate() + CONFIG.DIAS_VENCIMIENTO_VOUCHER);
      sobranteVoucher = {
        id: "VCH-" + Date.now(),
        tipo: "monto", monto: remanente,
        fecha: _fechaCambio || new Date().toISOString(),
        vencimiento: fechaLocalISO(vence),
        nombre: voucherSel.nombre || "", telefono: voucherSel.telefono || "",
        origen: "Saldo de " + voucherSel.id, avisado: false, usado: false,
        // el remanente hereda el tipo contable del voucher original
        comprado: !!voucherSel.comprado, metodoPago: voucherSel.metodoPago || null,
      };
    }

    confirmarIntercambio(ventas, {
      diferencia: base, voucher: 0, metodoPago: metodoTxt, pagos: partes,
      voucherUsado: voucherSel ? voucherSel.id : null,
      sobranteVoucher,
      factura: datosFac, facturaMonto: totalCobrar, facturaMetodo: metodoTxt,
    });
  };
}

async function confirmarIntercambio(ventas, info) {
  // construir voucher si corresponde
  let voucher = null;
  if (info.voucher > 0) {
    const dv = info.datosVoucher || {};
    const vence = new Date(); vence.setDate(vence.getDate() + CONFIG.DIAS_VENCIMIENTO_VOUCHER);
    voucher = {
      id: "VCH-" + Date.now(),
      tipo: "monto",
      fecha: _fechaCambio || new Date().toISOString(),
      vencimiento: fechaLocalISO(vence),
      monto: info.voucher,
      nombre: dv.nombre || "",
      telefono: dv.telefono || "",
      origen: `Cambio de ${ventas.map((v) => v.codigo).join(", ")}`,
      avisado: false,
      usado: false,
    };
  }

  const res = await API.registrarIntercambio({
    ventasDevueltas: ventas,
    lineasNuevas: State.carrito.slice(),
    diferencia: info.diferencia,
    fecha: _fechaCambio || new Date().toISOString(),
    metodoPago: info.metodoPago,
    pagos: info.pagos || null,
    voucherUsado: info.voucherUsado || null,
    sobranteVoucher: info.sobranteVoucher || null,
    cuentaDiferencia: info.cuentaDiferencia || null,
    voucher,
  });

  if (res.ok) {
    // la factura va despues, enganchada a la venta nueva que genero el cambio
    if (info.factura && res.idVenta) {
      const rf = await PanelFactura.guardar(info.factura, {
        ventaId: res.idVenta,
        monto: info.facturaMonto,
        metodoPago: info.facturaMetodo,
        fecha: _fechaCambio || new Date().toISOString(),
      });
      if (!rf.ok) toast("El cambio se registró, pero falló la factura. Cargala a mano.", 8000);
    }
    // descontar stock de las prendas nuevas
    State.carrito.forEach((l) => {
      const v = State.stock.find((s) => s.codigo === l.codigo && s.talle === l.talle && s.color === l.color);
      if (v) v.cantidad -= l.cantidad;
    });
    // reponer stock de cada prenda devuelta
    ventas.forEach((venta) => {
      const dev = State.stock.find((s) => s.codigo === venta.codigo && s.talle === venta.talle && s.color === venta.color);
      if (dev) dev.cantidad += unidadesDevueltas(venta);
    });
    // vaciar carrito (mismo patron que ventas.js: sin sync el carrito revive
    // desde Carritos.lista/localStorage al cambiar de pestana o recargar)
    State.carrito = [];
    State.descuentoCarrito = 0;
    State.cambioEnCurso = null; // el cambio terminó: se baja la barra
    PanelFactura.cerrar();
    Carritos.sync();
    actualizarBadge();
    renderCartFab();
    cerrarModal();
    if (info.cuentaDiferencia) toast(`Cambio hecho · ${formatPrecio(info.cuentaDiferencia.monto)} anotados en la cuenta`);
    else if (info.sobranteVoucher) toast(`Cambio hecho · Voucher de saldo ${formatPrecio(info.sobranteVoucher.monto)}`);
    else if (voucher) toast(`Cambio hecho · Voucher de ${formatPrecio(voucher.monto)}`);
    else toast("Cambio realizado");
    cargarCambios();
  } else {
    // el detalle importa: si el cambio se cortó a la mitad hay que mirar la venta
    toast(res.error ? "No se pudo registrar el cambio: " + res.error : "Error al registrar el cambio", 9000);
  }
}
