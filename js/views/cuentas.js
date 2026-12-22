/* ============================================================
   VISTA CUENTA CORRIENTE — cuentas de clientes con deuda
   ============================================================ */

let _cuentas = [];
let _ccItems = [];
let _ccPagos = [];
let _cuentaAbierta = null; // id de la cuenta cuyo detalle se ve

function renderCuentas(root) {
  root.innerHTML = `
    <p class="view-title">CUENTA CORRIENTE / SEÑAS</p>
    <div class="cc-tabs">
      <button class="cc-tab selected" id="tabCuentas"><i class="ti ti-users"></i> Cuenta corriente</button>
      <button class="cc-tab" id="tabSenas"><i class="ti ti-bookmark"></i> Señas</button>
    </div>
    <div id="paneCuentas">
      <div class="vouchers-top">
        <button class="btn-primary v-new-btn" id="ccNewBtn"><i class="ti ti-user-plus"></i> Nueva cuenta</button>
      </div>
      <div id="ccFiltros"></div>
      <div class="cambios-list" id="ccList"><div class="soon"><i class="ti ti-loader"></i><p>Cargando...</p></div></div>
    </div>
    <div id="paneSenas" style="display:none">
      <div id="senaFiltros"></div>
      <div class="cambios-list" id="senaList"><div class="soon"><i class="ti ti-loader"></i><p>Cargando...</p></div></div>
    </div>`;
  document.getElementById("ccNewBtn").onclick = abrirNuevaCuenta;

  const tabC = document.getElementById("tabCuentas");
  const tabS = document.getElementById("tabSenas");
  const paneC = document.getElementById("paneCuentas");
  const paneS = document.getElementById("paneSenas");
  tabC.onclick = () => {
    tabC.classList.add("selected"); tabS.classList.remove("selected");
    paneC.style.display = ""; paneS.style.display = "none";
  };
  tabS.onclick = () => {
    tabS.classList.add("selected"); tabC.classList.remove("selected");
    paneS.style.display = ""; paneC.style.display = "none";
    cargarSenas();
  };

  cargarCuentas();
}

async function cargarCuentas() {
  const res = await API.getCuentas();
  if (!res.ok) {
    document.getElementById("ccList").innerHTML = `<div class="soon"><i class="ti ti-alert-triangle"></i><p>No se pudieron cargar las cuentas.</p></div>`;
    return;
  }
  _cuentas = res.cuentas;
  _ccItems = res.items;
  _ccPagos = res.pagos;

  // barra de búsqueda
  const fcont = document.getElementById("ccFiltros");
  // si se cambió de sección mientras cargaba, el contenedor ya no está
  if (!fcont) return;
  fcont.innerHTML = "";
  const barra = crearBarraFiltros({
    placeholder: "Buscar por nombre, apellido o teléfono...",
    campos: [{ id: "estado", label: "Estado", tipo: "select", opciones: ["Con deuda", "Saldadas"] }],
    onChange: (f) => pintarCuentas(f),
  });
  fcont.appendChild(barra);

  pintarCuentas({});
}

// fecha de vencimiento de una prenda.
// Por defecto son 35 días desde que se la llevó, pero si tiene un vencimiento
// cargado a mano (excepción: se pasó de fecha y se le perdonó el recargo),
// ese manda. Como es una fecha SIN hora (yyyy-mm-dd) se arma con T00:00:00
// para que no se corra un día por zona horaria.
function vencimientoItem(item) {
  if (item.vencimiento) return new Date(item.vencimiento + "T00:00:00");
  if (!item.fecha) return null;
  const limite = new Date(item.fecha);
  limite.setDate(limite.getDate() + CONFIG.DIAS_VENCIMIENTO_VOUCHER);
  return limite;
}
// ¿esta prenda tiene el vencimiento corrido a mano?
function tieneVencimientoManual(item) {
  return !!item.vencimiento;
}
// vencimiento por defecto (el que tendría sin la excepción), en yyyy-mm-dd
function vencimientoPorDefecto(item) {
  if (!item.fecha) return "";
  const d = new Date(item.fecha);
  d.setDate(d.getDate() + CONFIG.DIAS_VENCIMIENTO_VOUCHER);
  return fechaLocalISO(d);
}
// ¿la prenda ya estaba vencida en una fecha dada?
function itemVencidoEn(item, fecha) {
  const limite = vencimientoItem(item);
  return limite ? fecha > limite : false;
}
// ¿está vencida hoy? (solo para el cartelito de las prendas pendientes)
function itemVencido(item) {
  return itemVencidoEn(item, new Date());
}
// precio de una prenda valuado a una fecha: si a esa fecha ya había vencido,
// corresponde el precio de lista (+recargo); si no, el precio base.
function precioItemEnFecha(item, fecha) {
  const base = item.precio * item.cantidad;
  return itemVencidoEn(item, fecha) ? base * (1 + CONFIG.RECARGO_TARJETA) : base;
}

// Reparte los pagos (en orden cronológico) sobre las prendas, de la más vieja a la más nueva.
//
// La clave: una prenda se CONGELA apenas queda cubierta. El precio con el que se saldó no
// se vuelve a recalcular nunca más, y deja de sumar a la deuda.
// Antes el precio se recomputaba en cada render según si la prenda estaba vencida HOY, sin
// mirar si ya estaba paga: al cumplirse el vencimiento se le agregaba el recargo a una prenda
// ya saldada y la cuenta volvía a figurar con deuda de la nada.
//
// Cada pago se valúa al día en que se hizo: si cuando se pagó la prenda ya estaba vencida,
// se cobra el precio de lista; si se pagó en fecha, el precio base. Las prendas que siguen
// sin cubrir se valúan a hoy, así el recargo por vencimiento sigue corriendo solo para esas.
function itemsConEstadoPago(cuentaId) {
  const items = _ccItems.filter((i) => i.cuentaId === cuentaId)
    .slice()
    .sort((a, b) => new Date(a.fecha) - new Date(b.fecha)); // más vieja primero
  const pagos = _ccPagos.filter((p) => p.cuentaId === cuentaId)
    .slice()
    .sort((a, b) => new Date(a.fecha) - new Date(b.fecha));

  const estado = items.map((i) => ({ item: i, abonado: 0, pagada: false, precioFinal: 0, fechaSaldada: null }));

  let idx = 0; // prenda más vieja que todavía no quedó cubierta
  for (const p of pagos) {
    let restante = p.salda != null ? p.salda : p.monto;
    const fechaPago = new Date(p.fecha);
    while (restante > 0.5 && idx < estado.length) {
      const e = estado[idx];
      const precio = precioItemEnFecha(e.item, fechaPago);
      const falta = precio - e.abonado;
      if (restante >= falta - 0.5) {
        // alcanza para cubrirla: se congela acá y no se recalcula más
        e.abonado = precio;
        e.precioFinal = precio;
        e.pagada = true;
        e.fechaSaldada = p.fecha;
        restante -= falta;
        idx++;
      } else {
        e.abonado += restante;
        restante = 0;
      }
    }
  }

  return estado.map((e) => {
    // saldada → precio congelado; pendiente → se valúa a hoy
    const precio = e.pagada ? e.precioFinal : precioItemEnFecha(e.item, new Date());
    return Object.assign({}, e.item, {
      precioActual: precio,
      abonado: e.abonado,
      falta: Math.max(0, precio - e.abonado),
      pagada: e.pagada,
      fechaSaldada: e.fechaSaldada,
    });
  });
}

// deuda total: solo lo que falta de las prendas NO saldadas.
// Una prenda saldada aporta 0 y ya no vuelve a contar, pase lo que pase con su vencimiento.
function deudaCuenta(cuentaId) {
  return itemsConEstadoPago(cuentaId).reduce((a, i) => a + (i.pagada ? 0 : i.falta), 0);
}

// total saldado (suma de lo que bajó la deuda con todos los pagos)
function totalSaldado(cuentaId) {
  return _ccPagos.filter((p) => p.cuentaId === cuentaId)
    .reduce((a, p) => a + (p.salda != null ? p.salda : p.monto), 0);
}

function pintarCuentas(f) {
  const list = document.getElementById("ccList");
  let lista = _cuentas.slice();
  if (f.q) lista = lista.filter((c) => coincideTexto(c, f.q, ["nombre", "apellido", "telefono"]));
  if (f.estado === "Con deuda") lista = lista.filter((c) => deudaCuenta(c.id) > 0.5);
  if (f.estado === "Saldadas") lista = lista.filter((c) => deudaCuenta(c.id) <= 0.5);

  if (!lista.length) {
    list.innerHTML = `<div class="soon"><i class="ti ti-user-off"></i><p>Sin cuentas que coincidan.</p></div>`;
    return;
  }
  list.innerHTML = lista.map(cuentaHTML).join("");
  lista.forEach((c) => bindCuenta(list, c));
}

// próxima prenda pendiente en vencer: devuelve { fecha, dias } o null.
// Solo mira las NO saldadas: una prenda ya paga no vuelve a vencer para nadie.
function proximoVencimientoCuenta(cuentaId) {
  const pendientes = itemsConEstadoPago(cuentaId).filter((i) => !i.pagada);
  const fechas = pendientes.map((i) => vencimientoItem(i)).filter(Boolean).sort((a, b) => a - b);
  if (!fechas.length) return null;
  const f = fechas[0];
  return { fecha: f, dias: Math.ceil((f - new Date()) / 86400000) };
}

function cuentaHTML(c) {
  const deuda = deudaCuenta(c.id);
  const saldada = deuda <= 0.5;
  const pendientes = itemsConEstadoPago(c.id).filter((i) => !i.pagada);
  const unidades = pendientes.reduce((a, i) => a + (i.cantidad || 0), 0);
  const prox = saldada ? null : proximoVencimientoCuenta(c.id);

  // alarma con el mismo criterio que los vouchers: roja si ya venció,
  // ámbar si le quedan DIAS_ALARMA_VOUCHER días o menos.
  let badge = "", claseFila = "";
  if (prox) {
    if (prox.dias < 0) {
      badge = `<span class="v-badge red">Vencida hace ${-prox.dias}d</span>`;
      claseFila = "alarm-row-red";
    } else if (prox.dias <= CONFIG.DIAS_ALARMA_VOUCHER) {
      badge = `<span class="v-badge yellow">Vence en ${prox.dias}d · ${fmtFecha(prox.fecha.toISOString())}</span>`;
      claseFila = "alarm-row-yellow";
    } else {
      badge = `<span class="v-badge ok">Vence ${fmtFecha(prox.fecha.toISOString())}</span>`;
    }
  }
  // botón de compartir: arma una tarjeta con el resumen para mandarle al cliente.
  // Mismo criterio que el compartir de Vouchers. Solo tiene sentido si debe algo.
  const alerta = saldada ? "" :
    `<button class="v-icon ${prox && prox.dias <= CONFIG.DIAS_ALARMA_VOUCHER ? (prox.dias < 0 ? "alerta" : "alerta pronto") : ""}" data-act="avisar" title="Compartir resumen para avisarle al cliente"><i class="ti ti-share"></i></button>`;

  // una celda por dato, en línea: nombre | teléfono | prendas | vencimiento | saldo | acciones
  return `
    <div class="crow cuenta-row ${claseFila}" data-id="${c.id}">
      <span class="cc-c-nombre">${c.nombre} ${c.apellido || ""}</span>
      <span class="cc-c-tel">${c.telefono || "—"}</span>
      <span class="cc-c-prendas">${saldada
        ? `<i class="ti ti-check"></i> Sin pendientes`
        : `<i class="ti ti-hanger"></i> ${unidades} prenda${unidades === 1 ? "" : "s"}`}</span>
      <span class="cc-c-venc">${badge || `<span class="v-badge gray">—</span>`}</span>
      <span class="v-value ${saldada ? "" : "neg"}">${saldada ? "Saldada" : "Debe " + formatPrecio(deuda)}</span>
      <div class="v-actions">
        ${alerta}
        <button class="c-swap" data-act="ver" title="Ver detalle"><i class="ti ti-chevron-right"></i></button>
      </div>
    </div>`;
}

function bindCuenta(list, c) {
  const row = list.querySelector(`.cuenta-row[data-id="${c.id}"]`);
  row.querySelector('[data-act="ver"]').onclick = () => abrirDetalleCuenta(c.id);
  const avisar = row.querySelector('[data-act="avisar"]');
  if (avisar) avisar.onclick = (e) => { e.stopPropagation(); compartirCuenta(c); };
  row.onclick = (e) => { if (!e.target.closest("button")) abrirDetalleCuenta(c.id); };
}

// ---- Compartir el resumen de la cuenta como imagen ----
// Misma idea que compartirVoucher: una tarjeta lista para mandarle al cliente
// por WhatsApp con lo que debe y cuándo le vence la próxima prenda.
function compartirCuenta(c) {
  const deuda = deudaCuenta(c.id);
  const pendientes = itemsConEstadoPago(c.id).filter((i) => !i.pagada);
  const unidades = pendientes.reduce((a, i) => a + (i.cantidad || 0), 0);
  const prox = proximoVencimientoCuenta(c.id);

  const canvas = document.createElement("canvas");
  const W = 600, H = 380;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#041F1E"; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "#DCCAAC"; ctx.lineWidth = 3;
  ctx.strokeRect(16, 16, W - 32, H - 32);

  ctx.fillStyle = "#DCCAAC";
  ctx.textAlign = "center";
  ctx.font = "bold 34px Georgia";
  ctx.fillText("CRISTOBAL", W / 2, 70);
  ctx.font = "16px Georgia";
  ctx.fillStyle = "#C9A24B";
  ctx.fillText("CUENTA CORRIENTE", W / 2, 100);

  ctx.fillStyle = "#DCCAAC";
  ctx.font = "20px Georgia";
  ctx.fillText(`${c.nombre} ${c.apellido || ""}`.trim(), W / 2, 145);

  ctx.font = "bold 54px Georgia";
  ctx.fillText(formatPrecio(Math.max(0, deuda)), W / 2, 215);
  ctx.font = "15px Georgia";
  ctx.fillStyle = "rgba(220,202,172,0.7)";
  ctx.fillText("Saldo adeudado", W / 2, 240);

  ctx.font = "16px Georgia";
  ctx.fillStyle = "#DCCAAC";
  ctx.fillText(`${unidades} prenda${unidades === 1 ? "" : "s"} pendiente${unidades === 1 ? "" : "s"}`, W / 2, 285);

  if (prox) {
    // si ya venció, se avisa que rige el precio de lista (es lo que cambia el monto)
    ctx.font = "15px Georgia";
    ctx.fillStyle = prox.dias < 0 ? "#C97A6D" : "rgba(220,202,172,0.7)";
    ctx.fillText(prox.dias < 0
      ? `Vencida hace ${-prox.dias} días · rige precio de lista`
      : `Próximo vencimiento: ${fmtFecha(prox.fecha.toISOString())} (${prox.dias} días)`, W / 2, 315);
  }

  canvas.toBlob(async (blob) => {
    const file = new File([blob], `cuenta-${c.nombre}.png`, { type: "image/png" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "Cuenta corriente CRISTOBAL" });
        return;
      } catch (e) { /* canceló, cae a descarga */ }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `cuenta-${c.nombre}.png`;
    a.click();
    URL.revokeObjectURL(url);
    toast("Imagen del resumen descargada");
  }, "image/png");
}

// ---- Nueva cuenta ----
function abrirNuevaCuenta() {
  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="ov"></div>
    <div class="modal">
      <h2>Nueva cuenta corriente</h2>
      <div class="field"><label>Nombre</label><input class="sinput" id="ccNom" placeholder="Nombre"></div>
      <div class="field"><label>Apellido</label><input class="sinput" id="ccApe" placeholder="Apellido"></div>
      <div class="field"><label>Teléfono</label><input class="sinput" id="ccTel" placeholder="Teléfono"></div>
      <div class="modal-actions">
        <button class="btn-ghost" id="ccCancel">Cancelar</button>
        <button class="btn-primary" id="ccSave">Crear cuenta</button>
      </div>
    </div>`;
  document.getElementById("ov").onclick = cerrarModal;
  document.getElementById("ccCancel").onclick = cerrarModal;
  unaVez(document.getElementById("ccSave"), async () => {
    const nombre = document.getElementById("ccNom").value.trim();
    const apellido = document.getElementById("ccApe").value.trim();
    const telefono = document.getElementById("ccTel").value.trim();
    if (!nombre) return toast("Falta el nombre");
    const rNew = await API.crearCuenta({ id: "CC-" + Date.now(), nombre, apellido, telefono });
    if (!rNew || !rNew.ok) return toast("No se pudo crear la cuenta. Revisá la conexión.");
    toast("Cuenta creada");
    cerrarModal();
    cargarCuentas();
  });
}

// ---- Detalle de cuenta ----
// Un item de cuenta corriente disfrazado de "venta" para poder reusar la barra
// de cambio y el carrito. El credito es el precio BASE (sin el recargo por
// vencimiento): el recargo es un castigo por demorarse en pagar, no algo que la
// prenda valga al devolverla.
// Rastro de los cambios de una prenda de la cuenta. Al cambiarla se REESCRIBE
// la fila con la prenda nueva, asi que sin esto la vieja desaparecia como si
// nunca hubiera estado y no quedaba registro de que hubo un cambio.
function cambiosItemHTML(i) {
  if (!i.cambios || !i.cambios.length) return "";
  return i.cambios.map((c) => {
    const a = c.antes || {};
    const dif = Number(c.diferencia) || 0;
    let detalle;
    if (Math.abs(dif) < 1) detalle = "sin diferencia";
    else if (dif > 0) {
      detalle = "+" + formatPrecio(dif) + (c.modo === "pagar" ? " cobrados" : c.modo === "voucher" ? " en voucher" : " a la cuenta");
    } else {
      detalle = formatPrecio(-dif) + " a favor" + (c.modo === "voucher" ? " (voucher)" : " (bajo la cuenta)");
    }
    const antes = `${a.marca || ""} ${a.codigo || ""}`.trim()
      + ` talle ${talleLegiblePorCodigo(a.talle, a.codigo)} · ${a.color || ""}`
      + ` (${formatPrecio((a.precio || 0) * (a.cantidad || 1))})`;
    return `<span class="cc-item-cambio"><i class="ti ti-arrows-exchange"></i> Cambiada el ${fmtFecha(c.fecha)} · antes era ${escAttr(antes)} · ${detalle}</span>`;
  }).join("");
}

function itemCuentaComoVenta(item) {
  const credito = (item.precio || 0) * (item.cantidad || 1);
  return {
    id: item.id,
    codigo: item.codigo, marca: item.marca, talle: item.talle, color: item.color,
    cantidad: item.cantidad || 1,
    precioBase: credito, precioProducto: credito,
    esItemCuenta: true,
    cuentaId: item.cuentaId,
    itemCuenta: item,
  };
}

// Arranca el cambio de una prenda de cuenta corriente: manda a elegir lo que se
// lleva el cliente, igual que un cambio de venta.
function empezarCambioItemCuenta(cuentaId, itemId) {
  const item = _ccItems.find((i) => i.id === itemId);
  if (!item) return toast("No se encontró la prenda");
  cerrarModal();
  iniciarCambio([itemCuentaComoVenta(Object.assign({}, item, { cuentaId }))]);
}

function abrirDetalleCuenta(cuentaId) {
  _cuentaAbierta = cuentaId;
  const c = _cuentas.find((x) => x.id === cuentaId);
  if (!c) return;
  const items = _ccItems.filter((i) => i.cuentaId === cuentaId);
  const pagos = _ccPagos.filter((p) => p.cuentaId === cuentaId);
  const deuda = deudaCuenta(cuentaId);
  const deudaCredito = deuda * (1 + CONFIG.RECARGO_TARJETA); // referencia con recargo

  // prendas con su estado de pago (FIFO): las saldadas van aparte, en un desplegable
  const itemsEstado = itemsConEstadoPago(cuentaId);
  const itemsPendientes = itemsEstado.filter((i) => !i.pagada);
  const itemsSaldados = itemsEstado.filter((i) => i.pagada);
  const cantPagadas = itemsSaldados.length;

  const itemsHTML = itemsPendientes.length
    ? itemsPendientes.map((i) => {
        const vencido = itemVencido(i);
        const venc = vencimientoItem(i);
        const dias = venc ? Math.ceil((venc - new Date()) / 86400000) : null;
        const parcial = i.abonado > 0.5;
        return `
        <div class="cc-item ${vencido ? "cc-item-vencido" : ""}">
          <img class="cc-item-img" src="${imgPrenda(i.codigo, categoriaDeStock(i.codigo))}" onerror="this.style.opacity=0.3">
          <div class="cc-item-info">
            <span>${i.marca} · ${i.codigo}</span>
            <span class="cc-item-var">Talle ${talleLegiblePorCodigo(i.talle, i.codigo)} · ${i.color} · x${i.cantidad}</span>
            ${vencido
              ? `<span class="cc-item-venc vencido">Vencida · precio de lista (+${Math.round(CONFIG.RECARGO_TARJETA * 100)}%)</span>`
              : `<span class="cc-item-venc">Vence en ${dias}d · ${fmtFecha(venc.toISOString())}</span>`}
            ${tieneVencimientoManual(i) ? `<span class="cc-item-venc-manual"><i class="ti ti-calendar-check"></i> Vencimiento corregido a mano</span>` : ""}
            ${parcial ? `<span class="cc-item-parcial">Abonado ${formatPrecio(i.abonado)} · falta ${formatPrecio(i.falta)}</span>` : ""}
            ${cambiosItemHTML(i)}
          </div>
          <div class="cc-item-precios">
            ${vencido ? `<span class="cc-item-precio-old">${formatPrecio(i.precio * i.cantidad)}</span>` : ""}
            <span class="cc-item-precio">${formatPrecio(i.precioActual)}</span>
          </div>
          <div class="cc-item-acts">
            <button class="v-icon" data-venc="${i.id}" title="Corregir vencimiento"><i class="ti ti-calendar"></i></button>
            ${i.esDiferencia ? "" : `<button class="v-icon" data-cambiar="${i.id}" title="Cambiar esta prenda"><i class="ti ti-arrows-exchange"></i></button>`}
            <button class="v-icon danger" data-quitar="${i.id}" title="${i.esDiferencia ? "Quitar de la cuenta" : "Quitar (repone stock)"}"><i class="ti ti-x"></i></button>
          </div>
        </div>`;
      }).join("")
    : `<p class="cc-vacio">${cantPagadas > 0 ? "Todas las prendas están saldadas." : "Sin prendas cargadas."}</p>`;

  // desplegable con las prendas ya saldadas (antes solo se veía el contador "N saldadas")
  const saldadosHTML = itemsSaldados.length
    ? `<details class="cc-saldadas">
        <summary>
          <i class="ti ti-chevron-right cc-saldadas-chev"></i>
          <span>Prendas saldadas</span>
          <span class="cc-pagadas-tag">${itemsSaldados.length}</span>
        </summary>
        <div class="cc-items cc-saldadas-body">
          ${itemsSaldados.map((i) => `
            <div class="cc-item cc-item-saldado">
              <img class="cc-item-img" src="${imgPrenda(i.codigo, categoriaDeStock(i.codigo))}" onerror="this.style.opacity=0.3">
              <div class="cc-item-info">
                <span>${i.marca} · ${i.codigo}</span>
                <span class="cc-item-var">Talle ${talleLegiblePorCodigo(i.talle, i.codigo)} · ${i.color} · x${i.cantidad}</span>
                <span class="cc-item-saldada-tag"><i class="ti ti-check"></i> Saldada${i.fechaSaldada ? " el " + fmtFecha(i.fechaSaldada) : ""}</span>
                ${cambiosItemHTML(i)}
              </div>
              <div class="cc-item-precios">
                <span class="cc-item-precio">${formatPrecio(i.precioActual)}</span>
              </div>
              <div class="cc-item-acts">
                ${i.esDiferencia ? "" : `<button class="v-icon" data-cambiar="${i.id}" title="Cambiar esta prenda"><i class="ti ti-arrows-exchange"></i></button>`}
              </div>
            </div>`).join("")}
        </div>
      </details>`
    : "";

  const pagosHTML = pagos.length
    ? pagos.map((p) => {
        const salda = p.salda != null ? p.salda : p.monto;
        const conRecargo = p.monto > salda + 0.5;  // pagó con recargo (crédito)
        const conDescuento = p.monto < salda - 0.5; // se le hizo descuento al cobrar
        const pctDesc = conDescuento && salda > 0 ? Math.round((1 - p.monto / salda) * 100) : 0;
        const detalle = conRecargo
          ? ` <span class="cc-pago-cobrado">(cobró ${formatPrecio(p.monto)})</span>`
          : conDescuento
            ? ` <span class="cc-pago-cobrado">(cobró ${formatPrecio(p.monto)} · ${pctDesc}% desc)</span>`
            : "";
        return `
        <div class="cc-pago">
          <span>${fmtFecha(p.fecha)} · ${metodoColoreado(p.metodoPago)}</span>
          <div class="cc-pago-der">
            <span class="cc-pago-monto">− ${formatPrecio(salda)}${detalle}</span>
            <button class="v-icon danger" data-quitarpago="${p.id}" title="Eliminar pago"><i class="ti ti-x"></i></button>
          </div>
        </div>`;
      }).join("")
    : `<p class="cc-vacio">Sin pagos registrados.</p>`;

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="ov"></div>
    <div class="modal modal-wide">
      <div class="cc-head">
        <h2>${c.nombre} ${c.apellido || ""}</h2>
        <span class="cc-tel">${c.telefono || "—"}</span>
      </div>
      <div class="cc-saldo ${deuda <= 0.5 ? "saldada" : ""}">
        <span>${deuda <= 0.5 ? "Cuenta saldada" : "Saldo adeudado"}</span>
        <strong>${formatPrecio(Math.max(0, deuda))}</strong>
        ${deuda > 0.5 ? `<span class="cc-saldo-credito">Con recargo crédito: <strong>${formatPrecio(deudaCredito)}</strong></span>` : ""}
      </div>

      <div class="cc-section">
        <div class="cc-section-head">
          <p class="chk-title">Prendas${cantPagadas > 0 ? ` <span class="cc-pagadas-tag">${cantPagadas} saldada${cantPagadas > 1 ? "s" : ""}</span>` : ""}</p>
          <button class="btn-mini" id="ccAddItem"><i class="ti ti-plus"></i> Agregar del stock</button>
        </div>
        <div class="cc-items">${itemsHTML}</div>
        ${saldadosHTML}
      </div>

      <div class="cc-section">
        <div class="cc-section-head">
          <p class="chk-title">Pagos</p>
          <button class="btn-mini" id="ccAddPago" ${deuda <= 0.5 ? "disabled" : ""}><i class="ti ti-cash"></i> Registrar pago</button>
        </div>
        <div class="cc-pagos">${pagosHTML}</div>
      </div>

      <div class="modal-actions">
        <button class="btn-ghost" id="ccEliminar">Eliminar cuenta</button>
        <button class="btn-primary" id="ccCerrar">Cerrar</button>
      </div>
    </div>`;

  document.getElementById("ov").onclick = cerrarModal;
  document.getElementById("ccCerrar").onclick = cerrarModal;
  document.getElementById("ccAddItem").onclick = () => agregarPrendasACuenta(cuentaId);
  const btnPago = document.getElementById("ccAddPago");
  if (btnPago) btnPago.onclick = () => abrirPagoCuenta(cuentaId, deuda);

  // corregir el vencimiento de una prenda pendiente (excepción manual)
  itemsPendientes.forEach((i) => {
    const b = document.querySelector(`[data-venc="${i.id}"]`);
    if (b) b.onclick = () => abrirEditarVencimiento(cuentaId, i, itemsPendientes);
  });

  // cambiar una prenda por otra. Anda este la cuenta saldada, a medias o en cero:
  // el cambio es de la prenda, no del estado de la deuda.
  items.forEach((i) => {
    const b = document.querySelector(`[data-cambiar="${i.id}"]`);
    if (b) b.onclick = () => empezarCambioItemCuenta(cuentaId, i.id);
  });

  items.forEach((i) => {
    const b = document.querySelector(`[data-quitar="${i.id}"]`);
    if (b) b.onclick = () => {
      dobleConfirmacion({
        titulo: "Quitar prenda",
        mensaje1: `Vas a quitar ${i.marca} ${i.codigo} de la cuenta.`,
        mensaje2: i.esDiferencia
          ? "Baja la deuda. No toca el stock: es una diferencia, no una prenda. ¿Confirmás?"
          : "Se repone al stock y baja la deuda. ¿Confirmás?",
        textoBoton: "Quitar",
        onOk: async () => {
          const rQ = await API.quitarItemCuenta(i.id, i);
          if (!rQ || !rQ.ok) return toast("No se pudo quitar la prenda. Revisá la conexión.");
          toast("Prenda quitada");
          await recargarYReabrir(cuentaId);
        },
      });
    };
  });

  pagos.forEach((p) => {
    const b = document.querySelector(`[data-quitarpago="${p.id}"]`);
    if (b) b.onclick = () => {
      dobleConfirmacion({
        titulo: "Eliminar pago",
        mensaje1: `Vas a eliminar el pago de ${formatPrecio(p.monto)} (${p.metodoPago || "—"}).`,
        mensaje2: "La deuda vuelve a subir por ese monto. ¿Confirmás?",
        textoBoton: "Eliminar",
        onOk: async () => {
          const rP = await API.eliminarPagoCuenta(p.id);
          if (!rP || !rP.ok) return toast("No se pudo eliminar el pago. Revisá la conexión.");
          toast("Pago eliminado");
          await recargarYReabrir(cuentaId);
        },
      });
    };
  });

  document.getElementById("ccEliminar").onclick = () => {
    dobleConfirmacion({
      titulo: "Eliminar cuenta",
      mensaje1: `Vas a eliminar la cuenta de ${c.nombre} ${c.apellido || ""}.`,
      mensaje2: "Se borran sus prendas y pagos. El stock de las prendas pendientes se repone. ¿Confirmás?",
      textoBoton: "Eliminar",
      onOk: async () => {
        // reponer stock de las prendas pendientes antes de borrar
        for (const i of items) {
          const fila = State.stock.find((s) => s.codigo === i.codigo && s.talle === i.talle && s.color === i.color);
          if (fila) { fila.cantidad += i.cantidad; await API.ajustarStock(fila.id, i.cantidad); }
        }
        const rDel = await API.eliminarCuenta(cuentaId);
        if (!rDel || !rDel.ok) return toast("No se pudo eliminar la cuenta. Revisá la conexión.");
        toast("Cuenta eliminada");
        cerrarModal();
        cargarCuentas();
      },
    });
  };
}

// ---- Corregir el vencimiento de una prenda ----
// Caso de uso: la prenda se pasó de fecha pero el cliente pagó al día siguiente,
// y no se le quiere cobrar el recargo por vencida. Al correr el vencimiento más
// allá de la fecha del pago, itemsConEstadoPago() la valúa a precio base y el
// recargo desaparece solo (los pagos se valúan al día en que se hicieron).
function abrirEditarVencimiento(cuentaId, item, pendientes) {
  const actual = vencimientoItem(item);
  const actualISO = actual ? fechaLocalISO(actual) : "";
  const pordef = vencimientoPorDefecto(item);
  const manual = tieneVencimientoManual(item);
  const otras = pendientes.filter((p) => p.id !== item.id).length;

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="evOv"></div>
    <div class="modal">
      <h2>Corregir vencimiento</h2>
      <p class="dc-msg"><strong>${escAttr(item.marca || item.codigo)}</strong> · ${escAttr(talleLegiblePorCodigo(item.talle, item.codigo))}/${escAttr(item.color)}</p>
      <div class="field">
        <label>Vence el</label>
        <input class="sinput" type="date" id="evFecha" value="${actualISO}">
      </div>
      <p class="ev-nota">
        Por defecto vencía el <strong>${fmtFecha(pordef)}</strong> (${CONFIG.DIAS_VENCIMIENTO_VOUCHER} días desde que se la llevó).
        ${manual ? `<br>Hoy tiene una corrección manual cargada.` : ""}
      </p>
      ${otras ? `<label class="g-check"><input type="checkbox" id="evTodas"> Aplicar la misma fecha a las otras ${otras} prenda${otras === 1 ? "" : "s"} pendiente${otras === 1 ? "" : "s"}</label>` : ""}
      <p class="gv-aviso"><i class="ti ti-info-circle"></i> Si la nueva fecha es posterior al pago, la prenda deja de contar el recargo por vencida.</p>
      <div class="modal-actions">
        ${manual ? `<button class="btn-ghost" id="evReset">Volver al de siempre</button>` : ""}
        <button class="btn-ghost" id="evCancel">Cancelar</button>
        <button class="btn-primary" id="evSave">Guardar</button>
      </div>
    </div>`;

  document.getElementById("evOv").onclick = cerrarModal;
  document.getElementById("evCancel").onclick = cerrarModal;

  // quitar la excepción: vuelve al vencimiento derivado de la fecha
  const btnReset = document.getElementById("evReset");
  if (btnReset) btnReset.onclick = async () => {
    btnReset.disabled = true;
    const r = await API.actualizarVencimientoItem(item.id, null);
    if (!r.ok) { btnReset.disabled = false; return toast("No se pudo quitar la corrección"); }
    cerrarModal();
    toast("Vencimiento vuelto al de siempre");
    await recargarYReabrir(cuentaId);
  };

  unaVez(document.getElementById("evSave"), async () => {
    const nueva = document.getElementById("evFecha").value;
    if (!nueva) return toast("Elegí una fecha");
    const chkTodas = document.getElementById("evTodas");
    const objetivo = (chkTodas && chkTodas.checked) ? pendientes : [item];

    const btn = document.getElementById("evSave");
    btn.disabled = true; btn.textContent = "Guardando...";

    const fallaron = [];
    for (const p of objetivo) {
      const r = await API.actualizarVencimientoItem(p.id, nueva);
      if (!r.ok) fallaron.push(p.codigo);
    }
    if (fallaron.length) {
      btn.disabled = false; btn.textContent = "Guardar";
      return toast(`No se pudo actualizar: ${fallaron.join(", ")}`);
    }

    cerrarModal();
    toast(objetivo.length > 1
      ? `Vencimiento corregido en ${objetivo.length} prendas`
      : `Vence el ${fmtFecha(nueva)}`);
    await recargarYReabrir(cuentaId);
  });
}

async function recargarYReabrir(cuentaId) {
  const res = await API.getCuentas();
  if (res.ok) { _cuentas = res.cuentas; _ccItems = res.items; _ccPagos = res.pagos; }
  // re-pintar la lista de fondo para que muestre el saldo actualizado al cerrar el detalle
  const listEl = document.getElementById("ccList");
  if (listEl) pintarCuentas(filtrosCuenta());
  abrirDetalleCuenta(cuentaId);
}

// lee los filtros actuales de la barra (para re-pintar sin perderlos)
function filtrosCuenta() {
  const f = {};
  document.querySelectorAll("#ccFiltros [data-filter]").forEach((el) => { f[el.dataset.filter] = el.value.trim(); });
  return f;
}

// ---- Agregar prendas del stock a la cuenta (usa el carrito) ----
function agregarPrendasACuenta(cuentaId) {
  // reutiliza el flujo de stock: abrimos la vista de stock en modo "a cuenta"
  State.cuentaDestino = cuentaId;
  cerrarModal();
  toast("Elegí prendas y tocá 'Agregar a cuenta' en el carrito");
  Router.ir("ventas");
  renderCartFab();
}

// ---- Registrar pago ----
function abrirPagoCuenta(cuentaId, deuda) {
  const pagos1 = MEDIOS_PAGO.map((m) => `<button class="pay-opt" data-m="${m}">${m}</button>`).join("");
  let metodo = null;
  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="ov"></div>
    <div class="modal">
      <h2>Registrar pago</h2>
      <div class="modal-line"><span>Saldo adeudado</span><strong>${formatPrecio(deuda)}</strong></div>
      <div class="field">
        <label>Cuánto de la deuda salda</label>
        <input class="sinput" type="number" id="ccSalda" min="0" max="${Math.ceil(deuda)}" placeholder="$">
      </div>
      <div class="field" id="ccPagaWrap" style="display:none">
        <label>O cuánto paga con recargo</label>
        <input class="sinput" type="number" id="ccPaga" min="0" placeholder="$ con recargo incluido">
      </div>
      <div class="cta-desc">
        <label for="ccDesc">Descuento</label>
        <div class="cta-desc-campo">
          <input type="number" id="ccDesc" class="sinput" min="0" max="100" step="1" placeholder="0">
          <span>%</span>
        </div>
        <span class="cta-desc-hint">Para conocidos y familia</span>
      </div>
      <p class="login-sub" style="text-align:center">Método de pago</p>
      <div class="pay-grid">${pagos1}</div>
      <button class="btn-factura-manual" id="btnFacturaManual"><i class="ti ti-file-invoice"></i> Hacer factura</button>
      <div class="field">
        <label>Fecha del pago</label>
        <input class="sinput" type="datetime-local" id="ccFecha" value="${ahoraLocalInput()}">
      </div>
      <div class="modal-line" id="ccDescLine" style="display:none"><span>Descuento</span><strong id="ccDescVal">$0</strong></div>
      <div class="modal-line" id="ccRecargoLine" style="display:none"><span>Recargo tarjeta (${Math.round(CONFIG.RECARGO_TARJETA * 100)}%)</span><strong id="ccRecargoVal">$0</strong></div>
      <div class="modal-line"><span>Salda de deuda</span><strong id="ccSaldaVal">$0</strong></div>
      <div class="modal-total"><span>Se cobra al cliente</span><span id="ccCobra">$0</span></div>
      <div class="modal-actions">
        <button class="btn-ghost" id="ccPagoCancel">Volver</button>
        <button class="btn-primary" id="ccPagoConfirm" disabled>Confirmar pago</button>
      </div>
    </div>`;
  document.getElementById("ov").onclick = cerrarModal;
  document.getElementById("ccPagoCancel").onclick = () => abrirDetalleCuenta(cuentaId);
  const btn = document.getElementById("ccPagoConfirm");
  const inSalda = document.getElementById("ccSalda");
  const inPaga = document.getElementById("ccPaga");
  const pagaWrap = document.getElementById("ccPagaWrap");
  const inDesc = document.getElementById("ccDesc");
  const descLine = document.getElementById("ccDescLine");
  const descVal = document.getElementById("ccDescVal");
  const recargoLine = document.getElementById("ccRecargoLine");
  const recargoVal = document.getElementById("ccRecargoVal");
  const saldaVal = document.getElementById("ccSaldaVal");
  const cobraEl = document.getElementById("ccCobra");

  // valores finales que se confirman
  let saldaFinal = 0, cobradoFinal = 0;

  function tieneRecargo() { return metodo && MEDIOS_CON_RECARGO.includes(metodo); }
  // Descuento de conocidos y familia, aplicado al cobrar. La deuda baja por el
  // total (salda) pero entra menos plata (monto): es el mismo desdoble que ya
  // usaba el recargo de tarjeta, al revés. Sirve para las cuentas viejas, donde
  // las prendas se cargaron a precio de lista y el descuento nunca se aplicó.
  function descuentoPct() {
    const d = Number(inDesc ? inDesc.value : 0) || 0;
    return Math.min(100, Math.max(0, d));
  }

  function recalcular() {
    const pct = descuentoPct();
    // primero el descuento sobre lo que se salda, después el recargo de tarjeta
    // sobre lo que queda. Mismo orden que en una venta.
    const fDesc = 1 - pct / 100;
    const fRec = tieneRecargo() ? (1 + CONFIG.RECARGO_TARJETA) : 1;
    const f = fDesc * fRec;

    const usaPaga = tieneRecargo() && inPaga.value !== "" && Number(inPaga.value) > 0;
    if (usaPaga) {
      // ingresó lo que paga de verdad → calcular cuánto salda
      cobradoFinal = Number(inPaga.value) || 0;
      saldaFinal = f > 0 ? cobradoFinal / f : 0;
      inSalda.disabled = true;
    } else {
      // ingresó cuánto salda → calcular cuánto se cobra
      saldaFinal = Number(inSalda.value) || 0;
      cobradoFinal = saldaFinal * f;
      inPaga.disabled = inSalda.value !== "" && Number(inSalda.value) > 0;
    }
    // si ambos vacíos, rehabilitar los dos
    if ((inSalda.value === "" || Number(inSalda.value) === 0) && (inPaga.value === "" || Number(inPaga.value) === 0)) {
      inSalda.disabled = false; inPaga.disabled = false;
    }

    const conDescuento = saldaFinal * fDesc;
    const ahorro = saldaFinal - conDescuento;
    if (ahorro > 0.5) { descLine.style.display = "flex"; descVal.textContent = "− " + formatPrecio(ahorro); }
    else descLine.style.display = "none";

    const recargo = cobradoFinal - conDescuento;
    if (tieneRecargo() && recargo > 0.5) { recargoLine.style.display = "flex"; recargoVal.textContent = formatPrecio(recargo); }
    else recargoLine.style.display = "none";

    saldaVal.textContent = formatPrecio(saldaFinal);
    cobraEl.textContent = formatPrecio(cobradoFinal);
    btn.disabled = !(saldaFinal > 0 && metodo && saldaFinal <= deuda + 0.5);
  }

  // Cobrar una cuenta con tarjeta mueve plata con tarjeta igual que una venta,
  // así que también va a `facturas`. Antes este popup no pedía nada y el cobro
  // no aparecía en la pestaña Facturas. Mismo panel compartido (js/factura.js).
  function chequearFactura() {
    if (metodo === "Débito" || metodo === "Crédito") {
      return PanelFactura.abrir(metodo, {
        alCerrar: () => {
          if (PanelFactura.exigeFactura([metodo])) {
            toast("La factura es obligatoria para débito y crédito");
            return false;
          }
          return true;
        },
      });
    }
    // transferencia y efectivo no exigen factura: el panel no se abre solo para
    // no llenar la pestaña Facturas de filas vacías. Está el botón de abajo.
    PanelFactura.cerrar();
  }

  // abrir la factura a mano: para una transferencia que sí hay que facturar, o
  // por si con tarjeta no se abrió solo
  const btnFacMan = document.getElementById("btnFacturaManual");
  if (btnFacMan) btnFacMan.onclick = () => {
    if (PanelFactura.abierto) {
      if (PanelFactura.exigeFactura([metodo])) return toast("La factura es obligatoria para débito y crédito");
      return PanelFactura.cerrar();
    }
    PanelFactura.abrir(metodo || "Efectivo", {
      alCerrar: () => {
        if (PanelFactura.exigeFactura([metodo])) {
          toast("La factura es obligatoria para débito y crédito");
          return false;
        }
        return true;
      },
    });
  };

  document.querySelectorAll("[data-m]").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll(".pay-opt").forEach((x) => x.classList.remove("selected"));
      b.classList.add("selected");
      metodo = b.dataset.m;
      // mostrar segundo input solo si el método tiene recargo
      pagaWrap.style.display = tieneRecargo() ? "" : "none";
      if (!tieneRecargo()) { inPaga.value = ""; inPaga.disabled = false; inSalda.disabled = false; }
      chequearFactura();
      recalcular();
    };
  });
  inSalda.addEventListener("input", recalcular);
  inPaga.addEventListener("input", recalcular);
  if (inDesc) inDesc.addEventListener("input", recalcular);

  btn.onclick = async () => {
    if (saldaFinal <= 0) return toast("Ingresá cuánto salda");
    if (saldaFinal > deuda + 0.5) return toast("El monto supera la deuda");
    if (!metodo) return toast("Elegí un método de pago");
    const datosFac = PanelFactura.leer();
    if (PanelFactura.exigeFactura([metodo]) && !PanelFactura.incompleto()) {
      const falta = PanelFactura.queFalta(datosFac);
      if (falta) return toast(falta);
    }
    // usar la fecha elegida (puede ser de un día anterior)
    const fVal = document.getElementById("ccFecha").value;
    const fecha = fVal ? new Date(fVal).toISOString() : new Date().toISOString();
    const res = await API.registrarPagoCuenta(cuentaId, Math.round(cobradoFinal), metodo, Math.round(saldaFinal), fecha);
    if (!res || !res.ok) return toast("No se pudo registrar el pago. Revisá la conexión e intentá de nuevo.");

    // la factura va despues, enganchada al cobro que acaba de quedar grabado
    if (datosFac) {
      const rf = await PanelFactura.guardar(datosFac, {
        ventaId: res.idPago || cuentaId,
        monto: Math.round(cobradoFinal),
        metodoPago: metodo,
        fecha,
      });
      if (!rf.ok) toast("El pago se registró, pero falló la factura. Cargala a mano.", 8000);
    }
    PanelFactura.cerrar();
    const pct = descuentoPct();
    toast(pct > 0
      ? `Pago registrado · saldó ${formatPrecio(Math.round(saldaFinal))} cobrando ${formatPrecio(Math.round(cobradoFinal))} (${pct}% desc)`
      : `Pago registrado · saldó ${formatPrecio(Math.round(saldaFinal))}`, pct > 0 ? 5000 : undefined);
    await recargarYReabrir(cuentaId);
  };
}

/* ============================================================
   SEÑAS
   Prendas reservadas: salen del stock al señar y el cliente
   paga en cuotas hasta completar. Si no retira, se cancela y
   las prendas vuelven al stock.
   ============================================================ */

let _senas = [], _senaItems = [], _senaPagos = [], _senasHabilitadas = new Set();

async function cargarSenas() {
  const [res, rh] = await Promise.all([API.getSenas(), API.getSenasHabilitadas()]);
  if (!res.ok) {
    document.getElementById("senaList").innerHTML = `<div class="soon"><i class="ti ti-alert-triangle"></i><p>No se pudieron cargar las señas.</p></div>`;
    return;
  }
  _senas = res.senas; _senaItems = res.items; _senaPagos = res.pagos;
  _senasHabilitadas = new Set(rh && rh.ok ? rh.ids : []);

  const fcont = document.getElementById("senaFiltros");
  // si se cambió de sección mientras cargaba, el contenedor ya no está
  if (!fcont) return;
  fcont.innerHTML = "";
  const barra = crearBarraFiltros({
    placeholder: "Buscar por nombre o teléfono...",
    campos: [{ id: "estado", label: "Estado", tipo: "select", opciones: ["Activas", "Completadas", "Canceladas"], porDefecto: "Activas" }],
    onChange: (f) => pintarSenas(f),
  });
  fcont.appendChild(barra);

  pintarSenas({ estado: "Activas" });
}

// pagado y saldo de una seña
function pagadoSena(senaId) {
  return _senaPagos.filter((p) => p.senaId === senaId).reduce((a, p) => a + p.monto, 0);
}
function saldoSena(s) {
  return Math.max(0, s.total - pagadoSena(s.id));
}

function pintarSenas(f) {
  const list = document.getElementById("senaList");
  let lista = _senas.slice();

  if (f.q) {
    const q = f.q.toLowerCase();
    lista = lista.filter((s) => (s.nombre || "").toLowerCase().includes(q) || (s.telefono || "").includes(q));
  }
  const mapa = { Activas: "activa", Completadas: "completada", Canceladas: "cancelada" };
  const estadoBuscado = mapa[f.estado] || "activa";
  lista = lista.filter((s) => s.estado === estadoBuscado);

  if (!lista.length) {
    list.innerHTML = `<div class="soon"><i class="ti ti-bookmark-off"></i><p>No hay señas ${(f.estado || "activas").toLowerCase()}.</p></div>`;
    return;
  }

  list.innerHTML = lista.map(senaHTML).join("");
  lista.forEach((s) => {
    const row = list.querySelector(`.sena-card[data-id="${s.id}"]`);
    if (row) row.onclick = () => abrirDetalleSena(s.id);
  });
}

function senaHTML(s) {
  const items = _senaItems.filter((i) => i.senaId === s.id);
  const pagado = pagadoSena(s.id);
  const saldo = saldoSena(s);
  const pct = s.total > 0 ? Math.min(100, Math.round((pagado / s.total) * 100)) : 0;
  const prendas = items.map((i) => `${escAttr(i.marca || i.codigo)} (${talleLegiblePorCodigo(i.talle, i.codigo)}/${i.color})`).join(", ");

  return `
    <div class="sena-card estado-${s.estado}" data-id="${s.id}">
      <div class="sena-head">
        <div>
          <span class="sena-nombre">${escAttr(s.nombre || "—")}</span>
          <span class="sena-tel">${escAttr(s.telefono || "")}</span>
        </div>
        <span class="sena-estado sena-${s.estado}">${s.estado}</span>
      </div>
      <p class="sena-prendas">${prendas || "—"}</p>
      <div class="sena-barra"><div class="sena-barra-fill" style="width:${pct}%"></div></div>
      <div class="sena-montos">
        <span>Pagó <strong>${formatPrecio(pagado)}</strong> de ${formatPrecio(s.total)}</span>
        ${s.estado === "activa" ? `<span class="sena-saldo">Debe ${formatPrecio(saldo)}</span>` : ""}
      </div>
    </div>`;
}

function abrirDetalleSena(senaId) {
  const s = _senas.find((x) => x.id === senaId);
  if (!s) return;
  const items = _senaItems.filter((i) => i.senaId === senaId);
  const pagos = _senaPagos.filter((p) => p.senaId === senaId);
  const pagado = pagadoSena(senaId);
  const saldo = saldoSena(s);

  // botón de acción para señas completadas: habilitar el cambio, o mostrar que ya está.
  const yaHabilitada = _senasHabilitadas.has(s.id);
  const btnCompletada = s.estado !== "completada" ? "" : (yaHabilitada
    ? `<button class="btn-ghost" disabled>Cambio habilitado ✓</button>`
    : `<button class="btn-primary" id="sdHabilitarCambio">Habilitar cambio</button>`);

  const itemsHTML = items.map((i) => `
    <div class="sd-item">
      <span>${escAttr(i.marca || i.codigo)} · ${talleLegiblePorCodigo(i.talle, i.codigo)}/${i.color} · x${i.cantidad}</span>
      <strong>${formatPrecio(i.precio * i.cantidad * (1 - (i.oferta || 0) / 100))}</strong>
    </div>`).join("");

  const pagosHTML = pagos.length
    ? pagos.map((p) => `
      <div class="sd-pago">
        <span>${new Date(p.fecha).toLocaleDateString("es-AR")} · ${escAttr(p.metodoPago)}</span>
        <strong>${formatPrecio(p.monto)}</strong>
      </div>`).join("")
    : `<p class="sd-vacio">Sin pagos registrados.</p>`;

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="sdOv"></div>
    <div class="modal modal-wide">
      <h2>Seña de ${escAttr(s.nombre || "—")}</h2>
      <p class="dc-msg">${escAttr(s.telefono || "")} · ${new Date(s.fecha).toLocaleDateString("es-AR")}</p>

      <p class="sd-titulo">Prendas reservadas</p>
      <div class="sd-lista">${itemsHTML}</div>

      <p class="sd-titulo">Pagos</p>
      <div class="sd-lista">${pagosHTML}</div>

      <div class="sd-resumen">
        <div><span>Total</span><strong>${formatPrecio(s.total)}</strong></div>
        <div><span>Pagado</span><strong class="sd-ok">${formatPrecio(pagado)}</strong></div>
        <div><span>Saldo</span><strong class="sd-deuda">${formatPrecio(saldo)}</strong></div>
      </div>

      <div class="modal-actions sd-acts">
        <button class="btn-ghost" id="sdCerrar">Cerrar</button>
        ${s.estado === "activa" ? `
          <button class="btn-ghost sd-cancelar" id="sdCancelar">Cancelar seña</button>
          <button class="btn-primary" id="sdPagar">Registrar pago</button>` : ""}
        ${s.estado === "completada" ? btnCompletada : ""}
      </div>
    </div>`;

  document.getElementById("sdOv").onclick = cerrarModal;
  document.getElementById("sdCerrar").onclick = cerrarModal;

  // habilitar el cambio de una seña YA completada (viejas, o para volver a habilitar).
  // Crea la venta de cambio con plazo desde hoy. Es idempotente: si ya existe, no duplica.
  const btnHab = document.getElementById("sdHabilitarCambio");
  if (btnHab) btnHab.onclick = async () => {
    btnHab.disabled = true; btnHab.textContent = "Habilitando...";
    const res = await API.registrarVentasDeSena(s, items, new Date().toISOString());
    if (!res || !res.ok) {
      btnHab.disabled = false; btnHab.textContent = "Habilitar cambio";
      return toast("No se pudo habilitar el cambio. Revisá la conexión.");
    }
    cerrarModal();
    if (!res.yaExistia) _senasHabilitadas.add(s.id);
    toast(res.yaExistia
      ? "El cambio ya estaba habilitado para esta seña"
      : `Cambio habilitado · ${CONFIG.DIAS_CAMBIO} días para cambiar la prenda`);
    cargarSenas();
  };

  if (s.estado !== "activa") return;

  // registrar un pago (si completa el total, la seña se completa y el cliente se lleva la prenda)
  document.getElementById("sdPagar").onclick = () => abrirPagoSena(s, saldo);

  // cancelar: las prendas vuelven al stock. Dos opciones con la plata cobrada.
  document.getElementById("sdCancelar").onclick = () => {
    document.getElementById("modalRoot").innerHTML = `
      <div class="modal-overlay" id="scOv"></div>
      <div class="modal">
        <h2>Cancelar seña</h2>
        <p class="dc-msg">Las ${items.length} prenda${items.length === 1 ? "" : "s"} vuelven al stock.</p>
        <p class="sd-titulo">¿Qué hacés con lo que ya pagó (${formatPrecio(pagado)})?</p>
        <div class="sc-ops">
          <button class="sc-op" id="scMantener">
            <i class="ti ti-cash"></i>
            <span class="sc-op-t">La plata queda registrada</span>
            <span class="sc-op-s">El local se queda con ${formatPrecio(pagado)}. Sigue contando como ingreso en los días que se cobró.</span>
          </button>
          <button class="sc-op sc-op-danger" id="scBorrar">
            <i class="ti ti-cash-off"></i>
            <span class="sc-op-t">La plata NO queda registrada</span>
            <span class="sc-op-s">Se borran los pagos (se le devolvió al cliente). Deja de contar como ingreso.</span>
          </button>
        </div>
        <div class="modal-actions">
          <button class="btn-ghost" id="scVolver">Volver</button>
        </div>
      </div>`;

    document.getElementById("scOv").onclick = cerrarModal;
    document.getElementById("scVolver").onclick = () => abrirDetalleSena(s.id);

    const cancelar = async (borrarPagos) => {
      const rCan = await API.cancelarSena(s.id, items, borrarPagos);
      if (!rCan || !rCan.ok) return toast("No se pudo cancelar la seña. Revisá la conexión.");
      items.forEach((i) => {
        const st = State.stock.find((x) => x.codigo === i.codigo && x.talle === i.talle && x.color === i.color);
        if (st) st.cantidad += i.cantidad;
      });
      cerrarModal();
      toast(borrarPagos
        ? "Seña cancelada · Prendas repuestas · Pagos borrados"
        : "Seña cancelada · Prendas repuestas · La plata queda registrada");
      cargarSenas();
    };

    document.getElementById("scMantener").onclick = () => cancelar(false);
    document.getElementById("scBorrar").onclick = () => {
      dobleConfirmacion({
        titulo: "Borrar los pagos",
        mensaje1: `Se van a borrar ${formatPrecio(pagado)} en pagos. Dejan de contar como ingreso en el historial.`,
        mensaje2: "Esto no se puede deshacer. ¿Confirmás?",
        textoBoton: "Borrar pagos",
        onOk: () => cancelar(true),
      });
    };
  };
}

function abrirPagoSena(s, saldo) {
  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="spOv"></div>
    <div class="modal">
      <h2>Registrar pago</h2>
      <p class="dc-msg">Saldo pendiente: <strong>${formatPrecio(saldo)}</strong></p>
      <div class="field">
        <label>Monto que paga ($)</label>
        <input class="sinput" type="number" id="spMonto" min="0" value="${Math.round(saldo)}">
      </div>
      <div class="field">
        <label>Método de pago</label>
        <select class="sinput" id="spMetodo">${MEDIOS_PAGO.map((m) => `<option value="${m}">${m}</option>`).join("")}</select>
      </div>
      <div class="field">
        <label>Fecha del pago</label>
        <input class="sinput" type="datetime-local" id="spFecha" value="${ahoraLocalInput()}">
      </div>
      <p class="sena-info" id="spInfo"></p>
      <div class="modal-actions">
        <button class="btn-ghost" id="spCancel">Cancelar</button>
        <button class="btn-primary" id="spSave">Registrar pago</button>
      </div>
    </div>`;

  const inp = document.getElementById("spMonto");
  const info = document.getElementById("spInfo");
  const refrescar = () => {
    const m = Number(inp.value) || 0;
    if (m >= saldo && saldo > 0) info.innerHTML = `<i class="ti ti-circle-check"></i> Completa la seña: el cliente se lleva la prenda.`;
    else if (m > 0) info.innerHTML = `Quedaría debiendo ${formatPrecio(saldo - m)}`;
    else info.textContent = "";
  };
  inp.oninput = refrescar;
  refrescar();

  document.getElementById("spOv").onclick = cerrarModal;
  document.getElementById("spCancel").onclick = () => abrirDetalleSena(s.id);

  unaVez(document.getElementById("spSave"), async () => {
    const monto = Number(inp.value) || 0;
    const metodo = document.getElementById("spMetodo").value;
    if (monto <= 0) return toast("Monto inválido");
    if (monto > saldo) return toast(`El saldo es ${formatPrecio(saldo)}`);

    const btn = document.getElementById("spSave");
    btn.disabled = true; btn.textContent = "Guardando...";

    // usar la fecha elegida (puede ser de un día anterior)
    const fVal = document.getElementById("spFecha").value;
    const fecha = fVal ? new Date(fVal).toISOString() : new Date().toISOString();

    const resPago = await API.pagarSena(s.id, monto, metodo, fecha);
    if (!resPago || !resPago.ok) {
      btn.disabled = false; btn.textContent = "Guardar";
      return toast("No se pudo registrar el pago. Revisá la conexión e intentá de nuevo.");
    }
    // si completó el total, la seña queda completada (la prenda ya salió del stock al señar)
    const completa = (monto >= saldo);
    let avisoCambio = "";
    if (completa) {
      const rEst = await API.actualizarEstadoSena(s.id, "completada");
      if (!rEst || !rEst.ok) return toast("No se pudo marcar la seña como completada. Revisá la conexión.");
      // crear una venta por cada prenda para que se pueda cambiar (el plazo arranca hoy)
      const itemsSena = _senaItems.filter((i) => i.senaId === s.id);
      const resVta = await API.registrarVentasDeSena(s, itemsSena, fecha);
      if (!resVta || !resVta.ok) avisoCambio = " (no se pudo habilitar el cambio, revisalo)";
    }

    cerrarModal();
    toast(completa ? `Seña completada · El cliente se lleva la prenda${avisoCambio}` : `Pago registrado · ${formatPrecio(monto)}`);
    cargarSenas();
  });
}

/* ============================================================
   CAMBIO DE UNA PRENDA DE CUENTA CORRIENTE
   ============================================================
   La prenda no es una venta, así que el cierre es propio. Lo que
   cambia respecto de un cambio normal es que hay tres destinos
   posibles para la diferencia, según de quién sea la cuenta y
   quién esté trayendo la prenda. Ver registrarCambioItemCuenta()
   en api.js para qué hace cada uno con la deuda.
   ============================================================ */

// Asegura que esten cargadas las cuentas en memoria. El cambio puede arrancar
// desde la pestana Cambios, donde cuentas.js nunca se renderizo y _cuentas esta
// vacio: sin esto el popup salia sin el nombre del cliente y sin el estado de
// pago de la prenda.
async function asegurarCuentasCargadas() {
  if (_cuentas.length || _ccItems.length) return true;
  const res = await API.getCuentas();
  if (!res.ok) return false;
  _cuentas = res.cuentas; _ccItems = res.items; _ccPagos = res.pagos;
  return true;
}

async function abrirIntercambioCuenta(devuelta) {
  if (!(await asegurarCuentasCargadas())) return toast("No se pudieron cargar las cuentas. Revisá la conexión.");
  const item = devuelta.itemCuenta;
  const cuenta = _cuentas.find((c) => c.id === devuelta.cuentaId);
  const nuevas = State.carrito.slice();
  if (!nuevas.length) return toast("Agregá las prendas que se lleva el cliente");

  const credito = devuelta.precioProducto || 0;
  const totalNuevas = nuevas.reduce((a, l) => a + precioLinea(l), 0);
  const diferencia = totalNuevas - credito; // + paga el cliente / − queda a favor
  const falta = diferencia > 0.5;
  const aFavor = diferencia < -0.5;
  const nombreCuenta = cuenta ? `${cuenta.nombre} ${cuenta.apellido || ""}`.trim() : "La cuenta";

  // El recargo por vencimiento no se acredita (es un castigo por demorarse en
  // pagar, no algo que la prenda valga al devolverla), pero si estaba vencida
  // conviene decirlo: el cliente debe más de lo que se le acredita.
  const estado = itemsConEstadoPago(devuelta.cuentaId).find((i) => i.id === item.id);
  const recargoVencida = estado && !estado.pagada ? Math.max(0, estado.precioActual - credito) : 0;

  const card = (img, titulo, sub, precio, extra) => `
    <div class="swap-card">
      <img src="${img}" onerror="this.style.opacity=0.3">
      <div class="sc-info">
        <strong>${escAttr(titulo)}</strong>
        <span class="sc-cod">${escAttr(sub)}</span>
        <span class="sc-price">${formatPrecio(precio)}</span>
        ${extra || ""}
      </div>
    </div>`;

  const cardDevuelta = card(
    imgPrenda(devuelta.codigo, categoriaDeStock(devuelta.codigo)),
    devuelta.marca || devuelta.codigo,
    `${devuelta.codigo} · ${talleLegiblePorCodigo(devuelta.talle, devuelta.codigo)}/${devuelta.color}`,
    credito,
    recargoVencida > 0.5
      ? `<span class="sc-desc-persiste"><i class="ti ti-alert-triangle"></i> Vencida: se acredita el precio base, sin el +${Math.round(CONFIG.RECARGO_TARJETA * 100)}%</span>`
      : ""
  );

  const cardsNuevas = nuevas.map((l) => card(
    imgPrenda(l.codigo, categoriaDeStock(l.codigo)),
    l.marca || l.codigo,
    `${l.codigo} · ${talleLegiblePorCodigo(l.talle, l.codigo)}/${l.color} · x${l.cantidad}`,
    precioLinea(l)
  )).join("");

  // ---- destinos posibles para la diferencia ----
  const opciones = [];
  if (falta) {
    opciones.push({
      id: "cuenta",
      titulo: "Sumarlo a la cuenta",
      detalle: `${nombreCuenta} pasa a deber ${formatPrecio(diferencia)} más.`,
    });
    opciones.push({
      id: "pagar",
      titulo: "Cobrar la diferencia ahora",
      detalle: `Entran ${formatPrecio(diferencia)} hoy y la deuda queda igual que antes. Para cuando la prenda fue un regalo.`,
    });
  } else if (aFavor) {
    opciones.push({
      id: "cuenta",
      titulo: "Bajarle la deuda",
      detalle: `${nombreCuenta} pasa a deber ${formatPrecio(-diferencia)} menos.`,
    });
    opciones.push({
      id: "voucher",
      titulo: "Dar un voucher",
      detalle: `Voucher de ${formatPrecio(-diferencia)} y la deuda queda igual que antes.`,
    });
  } else {
    opciones.push({ id: "cuenta", titulo: "Cambio parejo", detalle: "No hay diferencia: la deuda no se mueve." });
  }

  const opcionesHTML = opciones.map((o, n) => `
    <label class="ccx-opt${n === 0 ? " activa" : ""}" data-modo="${o.id}">
      <input type="radio" name="ccxModo" value="${o.id}"${n === 0 ? " checked" : ""}>
      <span class="ccx-opt-txt"><strong>${o.titulo}</strong><span>${o.detalle}</span></span>
    </label>`).join("");

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="ov"></div>
    <div class="modal swap-modal">
      <h2>Cambio de prenda · cuenta corriente</h2>
      <p class="ccx-sub">${escAttr(nombreCuenta)}</p>

      <div class="swap-cols">
        <div class="swap-side">
          <h3>Trae</h3>
          <div class="swap-list">${cardDevuelta}</div>
        </div>
        <div class="swap-arrow"><i class="ti ti-arrows-exchange"></i></div>
        <div class="swap-side">
          <h3>Se lleva (${nuevas.length})</h3>
          <div class="swap-list">${cardsNuevas}</div>
        </div>
      </div>

      <div class="swap-diff">
        ${falta
          ? `<div class="modal-total"><span>Falta pagar</span><span class="pay">${formatPrecio(diferencia)}</span></div>`
          : aFavor
            ? `<div class="modal-total"><span>A favor</span><span class="credit">${formatPrecio(-diferencia)}</span></div>`
            : `<div class="modal-total"><span>Diferencia</span><span>$0</span></div>`}
      </div>

      <div class="ccx-opts">${opcionesHTML}</div>
      <div id="ccxPago"></div>

      <div class="modal-actions">
        <button class="btn-ghost" id="ccxCancel">Cancelar</button>
        <button class="btn-primary" id="ccxOk">Confirmar cambio</button>
      </div>
    </div>`;

  // el método de pago solo aplica si se cobra la diferencia ahora
  function pintarPago() {
    const cont = document.getElementById("ccxPago");
    if (!cont) return;
    const modo = (document.querySelector('input[name="ccxModo"]:checked') || {}).value;
    if (modo !== "pagar") { cont.innerHTML = ""; return; }
    cont.innerHTML = `
      <p class="ccx-metodo-lbl">¿Cómo paga la diferencia?</p>
      <div class="ccx-metodos">
        ${MEDIOS_PAGO.map((m, n) => `<button class="pay-btn${n === 0 ? " activo" : ""}" data-metodo="${m}">${m}</button>`).join("")}
      </div>
      <p class="ccx-total" id="ccxTotal"></p>
      <button class="btn-factura-manual" id="btnFacturaManual"><i class="ti ti-file-invoice"></i> Hacer factura</button>`;
    const refrescar = () => {
      const el = document.querySelector(".ccx-metodos .pay-btn.activo");
      const metodo = el ? el.dataset.metodo : MEDIOS_PAGO[0];
      const conRecargo = MEDIOS_CON_RECARGO.includes(metodo);
      const cobra = diferencia * (conRecargo ? (1 + CONFIG.RECARGO_TARJETA) : 1);
      document.getElementById("ccxTotal").textContent = conRecargo
        ? `Cobrás ${formatPrecio(cobra)} (${formatPrecio(diferencia)} + ${Math.round(CONFIG.RECARGO_TARJETA * 100)}% de recargo)`
        : `Cobrás ${formatPrecio(cobra)}`;
    };
    cont.querySelectorAll(".pay-btn").forEach((b) => {
      b.onclick = () => {
        cont.querySelectorAll(".pay-btn").forEach((x) => x.classList.remove("activo"));
        b.classList.add("activo");
        chequearFactura();
        refrescar();
      };
    });
    // salida de emergencia por si el panel no se abrió solo
    const btnFacMan = document.getElementById("btnFacturaManual");
    if (btnFacMan) btnFacMan.onclick = () => {
      if (PanelFactura.abierto) {
        if (cobraAhora() && PanelFactura.exigeFactura([metodoElegido()])) {
          return toast("La factura es obligatoria para débito y crédito");
        }
        return PanelFactura.cerrar();
      }
      PanelFactura.abrir(metodoElegido(), {
        alCerrar: () => {
          if (cobraAhora() && PanelFactura.exigeFactura([metodoElegido()])) {
            toast("La factura es obligatoria para débito y crédito");
            return false;
          }
          return true;
        },
      });
    };
    chequearFactura();
    refrescar();
  }

  // Si la diferencia se cobra con tarjeta hay que facturarla, igual que una
  // venta. Mismo panel compartido (js/factura.js).
  function metodoElegido() {
    const el = document.querySelector(".ccx-metodos .pay-btn.activo");
    return el ? el.dataset.metodo : MEDIOS_PAGO[0];
  }
  function cobraAhora() {
    return (document.querySelector('input[name="ccxModo"]:checked') || {}).value === "pagar";
  }
  function chequearFactura() {
    if (!cobraAhora()) return PanelFactura.cerrar();
    const m = metodoElegido();
    if (m === "Débito" || m === "Crédito") {
      return PanelFactura.abrir(m, {
        alCerrar: () => {
          if (cobraAhora() && PanelFactura.exigeFactura([metodoElegido()])) {
            toast("La factura es obligatoria para débito y crédito");
            return false;
          }
          return true;
        },
      });
    }
    if (m === "Transferencia") return PanelFactura.abrir(m, {});
    PanelFactura.cerrar();
  }

  document.querySelectorAll('input[name="ccxModo"]').forEach((r) => {
    r.onchange = () => {
      document.querySelectorAll(".ccx-opt").forEach((l) => l.classList.toggle("activa", l.dataset.modo === r.value));
      pintarPago();
      chequearFactura();
    };
  });
  pintarPago();

  document.getElementById("ov").onclick = cerrarModal;
  document.getElementById("ccxCancel").onclick = cerrarModal;

  unaVez(document.getElementById("ccxOk"), async () => {
    const modo = (document.querySelector('input[name="ccxModo"]:checked') || {}).value || "cuenta";
    const metodoEl = document.querySelector(".ccx-metodos .pay-btn.activo");
    const metodo = metodoEl ? metodoEl.dataset.metodo : "Efectivo";
    const cobrado = modo === "pagar"
      ? diferencia * (MEDIOS_CON_RECARGO.includes(metodo) ? (1 + CONFIG.RECARGO_TARJETA) : 1)
      : 0;

    const datosFac = PanelFactura.leer();
    if (modo === "pagar" && PanelFactura.exigeFactura([metodo]) && !PanelFactura.incompleto()) {
      const falta = PanelFactura.queFalta(datosFac);
      if (falta) return toast(falta);
    }

    let voucher = null;
    if (modo === "voucher") {
      const vence = new Date(); vence.setDate(vence.getDate() + CONFIG.DIAS_VENCIMIENTO_VOUCHER);
      voucher = {
        id: "VCH-" + Date.now(), tipo: "monto", fecha: new Date().toISOString(),
        vencimiento: fechaLocalISO(vence), monto: -diferencia,
        nombre: cuenta ? nombreCuenta : "",
        telefono: cuenta ? cuenta.telefono || "" : "",
        origen: `Cambio de ${devuelta.codigo}`, avisado: false, usado: false,
      };
    }

    const res = await API.registrarCambioItemCuenta({
      item: Object.assign({}, item, { cuentaId: devuelta.cuentaId }),
      lineasNuevas: nuevas,
      modo,
      diferencia,
      cobrado,
      metodoPago: metodo,
      voucher,
    });

    if (!res.ok) {
      if (res.sinStock) {
        toast(res.error, 8000);
        const rs = await API.getStock();
        if (rs.ok) State.stock = consolidarStock(rs.stock);
        return;
      }
      return toast((res.parcial ? "El cambio quedó a medias: " : "No se pudo hacer el cambio: ") + (res.error || ""), 9000);
    }

    // la factura va enganchada al cobro de la diferencia (no hay venta: la
    // prenda sigue siendo un item de la cuenta)
    if (datosFac && modo === "pagar" && cobrado > 0) {
      const rf = await PanelFactura.guardar(datosFac, {
        ventaId: res.idPago || item.id,
        monto: cobrado,
        metodoPago: metodo,
        fecha: new Date().toISOString(),
      });
      if (!rf.ok) toast("El cambio se registró, pero falló la factura. Cargala a mano.", 8000);
    }

    // reflejar el stock en memoria: sale lo nuevo, vuelve lo viejo
    nuevas.forEach((l) => {
      const v = State.stock.find((s) => s.codigo === l.codigo && s.talle === l.talle && s.color === l.color);
      if (v) v.cantidad -= l.cantidad;
    });
    const dev = State.stock.find((s) => s.codigo === item.codigo && s.talle === item.talle && s.color === item.color);
    if (dev) dev.cantidad += item.cantidad || 1;

    State.carrito = [];
    State.descuentoCarrito = 0;
    State.cambioEnCurso = null;
    PanelFactura.cerrar();
    Carritos.sync();
    actualizarBadge();
    renderCartFab();
    renderBarraCambio();
    cerrarModal();
    toast(voucher ? `Cambio hecho · Voucher de ${formatPrecio(voucher.monto)}` : "Cambio realizado");
    Router.ir("cuentas");
  }, "Cambiando...");
}
