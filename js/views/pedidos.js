/* ============================================================
   VISTA PEDIDOS — prendas que la gente pide y no tenemos
   ============================================================
   Cada vez que un cliente pregunta por algo que el local no
   trae, se anota acá. Lo que importa no es el pedido suelto
   sino la REPETICIÓN: si en diciembre pidieron camisa bordó
   diez veces, el año que viene hay que traerla.

   Por eso la base guarda UNA FILA POR PEDIDO con su fecha
   (tabla `prendas_pedidas`), no un contador: con un contador
   único se perdería en qué temporada se pidió cada cosa, que
   es justamente para lo que sirve la sección.
   Agrupar es cosa de esta vista.
   ============================================================ */

let _pedidos = [];   // un pedido por fila, como viene de la base
let _grupos = [];    // lo agrupado que se está mostrando
let _filas = [];     // todas las filas de todos los grupos, planas (índice = data-i)

function renderPedidos(root) {
  root.innerHTML = `
    <p class="view-title">PRENDAS QUE NOS PIDEN Y NO TENEMOS</p>
    <p class="ped-sub">Anotá lo que la gente pregunta y el local no trae. Lo que se repite es lo que conviene traer la próxima temporada.</p>
    <div id="pedResumen"></div>
    <div class="gastos-top">
      <button class="btn-primary v-new-btn" id="pedNewBtn"><i class="ti ti-plus"></i> Anotar prenda faltante</button>
    </div>
    <div id="pedFiltros"></div>
    <div class="cambios-list" id="pedList"><div class="soon"><i class="ti ti-loader"></i><p>Cargando...</p></div></div>`;
  document.getElementById("pedNewBtn").onclick = () => abrirNuevoPedido();
  cargarPedidos();
}

async function cargarPedidos() {
  const res = await API.getPedidos();
  const list = document.getElementById("pedList");
  if (!list) return; // se cambió de sección mientras cargaba
  if (!res.ok) {
    list.innerHTML = `<div class="soon"><i class="ti ti-alert-triangle"></i><p>No se pudieron cargar las prendas faltantes.</p></div>`;
    toast("No se pudo leer la lista de faltantes. Revisá la conexión.");
    return;
  }
  _pedidos = res.pedidos;

  // meses que realmente tienen pedidos (fecha es date: ya es local, no pasa por mesLocalDe)
  const meses = [...new Set(_pedidos.map((p) => (p.fecha || "").slice(0, 7)).filter(Boolean))]
    .sort().reverse();

  const fcont = document.getElementById("pedFiltros");
  if (!fcont) return;
  fcont.innerHTML = "";
  fcont.appendChild(crearBarraFiltros({
    placeholder: "Buscar prenda...",
    campos: [
      { id: "color", label: "Color", tipo: "select", opciones: coloresPedidos() },
      { id: "talle", label: "Talle", tipo: "select", opciones: tallesPedidos() },
      { id: "mes", label: "Mes", tipo: "select", opciones: meses, texto: (m) => mesLegible(m) },
      { id: "min", label: "Repetición", tipo: "select", opciones: ["3 o más", "5 o más", "10 o más"] },
    ],
    onChange: (f) => pintarPedidos(f),
  }));

  pintarPedidos(filtrosPedido());
}

// colores y talles que aparecen en los pedidos cargados, más las listas fijas:
// la prenda puede no existir en el local (un saco), pero los colores y talles
// son los mismos que maneja el negocio.
function coloresPedidos() {
  const usados = _pedidos.map((p) => p.color).filter(Boolean);
  return [...new Set(COLORES.concat(usados))];
}
function tallesPedidos() {
  const usados = _pedidos.map((p) => p.talle).filter(Boolean);
  return ordenarTalles([...new Set(TALLES.concat(usados))]);
}

function filtrosPedido() {
  const f = {};
  document.querySelectorAll("#pedFiltros [data-filter]").forEach((el) => { f[el.dataset.filter] = el.value.trim(); });
  return f;
}

/* ---------- agrupación ----------
   "Camisas" y "camisa" son la misma prenda. Si se agrupara por el texto
   exacto, el plural abriría una fila aparte y la cuenta quedaría partida
   justo donde importa que se sume. */

// ¿dos nombres son la misma prenda, ignorando el plural?
// Se comparan las raíces posibles de cada uno porque el plural castellano es
// "-s" después de vocal (traje → trajes) y "-es" después de consonante
// (pantalón → pantalones): con una sola regla, una de las dos cae mal.
function mismaPrenda(a, b) {
  const raices = (s) => {
    const n = normaliza(s).trim().replace(/\s+/g, " ");
    return [n, n.replace(/s$/, ""), n.replace(/es$/, "")];
  };
  const ra = raices(a), rb = raices(b);
  return ra.some((x) => rb.includes(x));
}

// Nombre con el que se muestra cada prenda: el que se escribió la PRIMERA vez.
// Devuelve { normalizado -> nombre a mostrar }.
function canonizarPrendas(lista) {
  const porAntiguedad = [...lista].sort((a, b) =>
    String(a.fecha || "").localeCompare(String(b.fecha || "")) || String(a.id).localeCompare(String(b.id)));
  const nombres = [];
  const mapa = {};
  porAntiguedad.forEach((p) => {
    const n = normaliza(p.prenda).trim();
    if (mapa[n]) return;
    const previo = nombres.find((nom) => mismaPrenda(nom, p.prenda));
    if (previo) { mapa[n] = previo; return; }
    const nombre = String(p.prenda || "").trim();
    nombres.push(nombre);
    mapa[n] = nombre;
  });
  return mapa;
}

// nombre a mostrar para una prenda ya guardada
function nombrePrenda(mapa, prenda) {
  return mapa[normaliza(prenda).trim()] || String(prenda || "").trim();
}

// Arma los grupos: una fila por combinación exacta (prenda + talle + color),
// y todas las filas de la misma prenda juntas bajo un título con el total.
function agruparPedidos(lista) {
  const mapa = canonizarPrendas(lista);
  const grupos = new Map();

  lista.forEach((p) => {
    const prenda = nombrePrenda(mapa, p.prenda);
    const kg = normaliza(prenda);
    if (!grupos.has(kg)) grupos.set(kg, { prenda, total: 0, filas: new Map() });
    const g = grupos.get(kg);
    g.total += p.cantidad;

    const kf = normaliza(p.talle) + "|" + normaliza(p.color);
    if (!g.filas.has(kf)) {
      g.filas.set(kf, { prenda, talle: p.talle || "", color: p.color || "", cantidad: 0, pedidos: [] });
    }
    const f = g.filas.get(kf);
    f.cantidad += p.cantidad;
    f.pedidos.push(p);
  });

  const salida = [...grupos.values()].map((g) => {
    const filas = [...g.filas.values()].map((f) => {
      // del más nuevo al más viejo: el "−" saca el último pedido anotado
      f.pedidos.sort((a, b) => String(b.fecha || "").localeCompare(String(a.fecha || ""))
        || String(b.id).localeCompare(String(a.id)));
      f.ultima = f.pedidos.length ? f.pedidos[0].fecha : null;
      return f;
    }).sort((a, b) => b.cantidad - a.cantidad || String(b.ultima || "").localeCompare(String(a.ultima || "")));
    const ultima = filas.reduce((u, f) => (String(f.ultima || "") > String(u || "") ? f.ultima : u), null);
    return { prenda: g.prenda, total: g.total, filas, ultima };
  });

  // lo más pedido primero; a igual cantidad, lo más reciente
  return salida.sort((a, b) => b.total - a.total || String(b.ultima || "").localeCompare(String(a.ultima || "")));
}

/* ---------- pintado ---------- */

function pintarPedidos(f) {
  f = f || {};
  const list = document.getElementById("pedList");
  if (!list) return;

  // los filtros de texto, color, talle y mes son por PEDIDO
  let lista = _pedidos;
  if (f.q) lista = lista.filter((p) => coincideTexto(p, f.q, ["prenda", "color", "talle"]));
  if (f.color) lista = lista.filter((p) => p.color === f.color);
  if (f.talle) lista = lista.filter((p) => String(p.talle) === String(f.talle));
  if (f.mes) lista = lista.filter((p) => (p.fecha || "").slice(0, 7) === f.mes);

  let grupos = agruparPedidos(lista);

  // la repetición se mide sobre la fila ya sumada: un pedido suelto no dice
  // nada, lo que vale para decidir una compra es lo que se repite
  const min = f.min ? parseInt(f.min, 10) : 0;
  if (min) {
    grupos = grupos
      .map((g) => {
        const filas = g.filas.filter((x) => x.cantidad >= min);
        return { ...g, filas, total: filas.reduce((a, x) => a + x.cantidad, 0) };
      })
      .filter((g) => g.filas.length);
  }

  _grupos = grupos;
  _filas = [];
  grupos.forEach((g) => g.filas.forEach((x) => _filas.push(x)));

  pintarResumenPedidos(grupos, f);

  if (!grupos.length) {
    const hayFiltro = f.q || f.color || f.talle || f.mes || f.min;
    list.innerHTML = `<div class="soon"><i class="ti ti-hanger-off"></i><p>${
      hayFiltro ? "Ninguna prenda coincide con el filtro." : "Todavía no hay prendas faltantes anotadas.<br>Cuando alguien pregunte por algo que no tenemos, anotalo acá."
    }</p></div>`;
    return;
  }

  let i = 0;
  list.innerHTML = grupos.map((g, gi) => {
    const filas = g.filas.map((x) => filaPedidoHTML(x, i++)).join("");
    return `
      <div class="ped-grupo">
        <div class="ped-grupo-head">
          <span class="ped-grupo-nombre">${escAttr(g.prenda).toUpperCase()}</span>
          <span class="ped-grupo-total ${nivelPedido(g.total)}">${g.total} ${g.total === 1 ? "vez" : "veces"}</span>
          <button class="v-icon" data-grupo="${gi}" title="Anotar esta prenda en otro color o talle"><i class="ti ti-plus"></i></button>
        </div>
        ${filas}
      </div>`;
  }).join("");

  bindPedidos(list);
}

// cuánto pesa una cantidad para decidir una compra
function nivelPedido(n) {
  if (n >= 10) return "ped-alto";
  if (n >= 3) return "ped-medio";
  return "ped-bajo";
}

function filaPedidoHTML(x, i) {
  const detalle = [x.color, x.talle ? "Talle " + x.talle : ""].filter(Boolean).join(" · ");
  return `
    <div class="crow ped-row" data-i="${i}">
      <div class="c-meta">
        <span class="c-vars"><strong>${detalle ? escAttr(detalle) : "Sin color ni talle"}</strong></span>
        <span class="c-fecha">Última vez: ${fmtFecha(x.ultima)}${x.cantidad > 1 ? " · " + resumenMesesPedido(x) : ""}</span>
      </div>
      <div class="ped-count ${nivelPedido(x.cantidad)}">
        <strong>${x.cantidad}</strong>
        <span>${x.cantidad === 1 ? "vez" : "veces"}</span>
      </div>
      <div class="v-actions">
        <button class="v-icon" data-act="menos" title="Restar una (saca la última anotada)"><i class="ti ti-minus"></i></button>
        <button class="v-icon ok" data-act="mas" title="Sumar una (se anota con la fecha de hoy)"><i class="ti ti-plus"></i></button>
        <button class="v-icon danger" data-act="del" title="Borrar la fila entera"><i class="ti ti-trash"></i></button>
      </div>
    </div>`;
}

// "5 en diciembre, 3 en noviembre" — para ver de un saque si es de temporada
function resumenMesesPedido(x) {
  const porMes = {};
  x.pedidos.forEach((p) => {
    const m = (p.fecha || "").slice(0, 7);
    porMes[m] = (porMes[m] || 0) + p.cantidad;
  });
  const claves = Object.keys(porMes).sort().reverse().slice(0, 3);
  return claves.map((m) => porMes[m] + " en " + mesLegible(m).toLowerCase()).join(", ");
}

function pintarResumenPedidos(grupos, f) {
  const cont = document.getElementById("pedResumen");
  if (!cont) return;
  const total = grupos.reduce((a, g) => a + g.total, 0);
  const top = grupos[0];
  const topFila = top && top.filas[0];
  const topTexto = top
    ? escAttr(top.prenda) + (topFila && (topFila.color || topFila.talle)
      ? " " + escAttr([topFila.color, topFila.talle].filter(Boolean).join(" "))
      : "")
    : "—";
  const periodo = f && f.mes ? mesLegible(f.mes) : "Todo el historial";
  const repetidas = grupos.filter((g) => g.total >= 3).length;

  cont.innerHTML = `
    <div class="resumen-cards">
      <div class="rcard">
        <span class="rc-label">Faltantes anotados</span>
        <span class="rc-val">${total}</span>
        <span class="ped-rc-pie">${escAttr(periodo)}</span>
      </div>
      <div class="rcard">
        <span class="rc-label">Prendas distintas</span>
        <span class="rc-val">${grupos.length}</span>
        <span class="ped-rc-pie">${repetidas} ${repetidas === 1 ? "pedida" : "pedidas"} 3 veces o más</span>
      </div>
      <div class="rcard rc-net">
        <span class="rc-label">La más pedida</span>
        <span class="rc-val ped-rc-top">${topTexto}</span>
        <span class="ped-rc-pie">${top ? top.total + (top.total === 1 ? " vez" : " veces") : ""}</span>
      </div>
    </div>`;
}

function bindPedidos(list) {
  list.querySelectorAll("[data-grupo]").forEach((btn) => {
    btn.onclick = () => {
      const g = _grupos[Number(btn.dataset.grupo)];
      if (g) abrirNuevoPedido({ prenda: g.prenda });
    };
  });

  list.querySelectorAll(".ped-row").forEach((row) => {
    const x = _filas[Number(row.dataset.i)];
    if (!x) return;
    row.querySelector('[data-act="mas"]').onclick = () => sumarPedido(x);
    row.querySelector('[data-act="menos"]').onclick = () => restarPedido(x);
    row.querySelector('[data-act="del"]').onclick = () => borrarFilaPedido(x);
  });
}

function hoyLocalISO() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
}

// Suma un pedido a una combinación que ya existe.
// Si ya se anotó algo igual HOY, se le suma a esa fila en vez de crear otra:
// así tres consultas del mismo día no dejan tres filas en la base.
async function sumarPedido(x) {
  const hoy = hoyLocalISO();
  const deHoy = x.pedidos.find((p) => p.fecha === hoy);
  const res = deHoy
    ? await API.actualizarPedido(deHoy.id, { cantidad: deHoy.cantidad + 1 })
    : await API.crearPedido({ prenda: x.prenda, talle: x.talle, color: x.color, cantidad: 1, fecha: hoy });
  if (!res || !res.ok) return toast("No se pudo sumar. Revisá la conexión.");
  toast("Sumada · la pidieron " + (x.cantidad + 1) + " veces");
  cargarPedidos();
}

// Resta un pedido: saca el ÚLTIMO anotado, para no borrar el registro viejo
// (que es el que dice en qué temporada se pedía).
async function restarPedido(x) {
  const ultimo = x.pedidos[0];
  if (!ultimo) return;
  const res = ultimo.cantidad > 1
    ? await API.actualizarPedido(ultimo.id, { cantidad: ultimo.cantidad - 1 })
    : await API.eliminarPedido(ultimo.id);
  if (!res || !res.ok) return toast("No se pudo restar. Revisá la conexión.");
  const quedan = x.cantidad - 1;
  toast(quedan > 0 ? "Restada · quedan " + quedan + (quedan === 1 ? " vez" : " veces") : "Fila vacía: se quitó de la lista");
  cargarPedidos();
}

async function borrarFilaPedido(x) {
  const detalle = [x.color, x.talle ? "talle " + x.talle : ""].filter(Boolean).join(" ");
  dobleConfirmacion({
    titulo: "Borrar la fila",
    mensaje1: `Vas a borrar las ${x.cantidad} veces que pidieron ${x.prenda}${detalle ? " " + detalle : ""}.`,
    mensaje2: "Se pierde el registro de cuándo se pidió. ¿Confirmás?",
    textoBoton: "Borrar",
    onOk: async () => {
      for (const p of x.pedidos) {
        const r = await API.eliminarPedido(p.id);
        if (!r || !r.ok) { toast("No se pudo borrar todo. Revisá la conexión."); break; }
      }
      toast("Fila borrada");
      cargarPedidos();
    },
  });
}

/* ---------- alta ---------- */

function abrirNuevoPedido(pre) {
  const p = pre || {};
  const hoy = hoyLocalISO();
  // nombres ya usados, para reusar el mismo y no partir la cuenta en dos filas.
  // Se suman las categorías del local: a veces lo que falta es un color o un
  // talle de algo que sí vendemos.
  const sugeridas = [...new Set(
    canonizarNombresExistentes().concat(CATEGORIAS.map((c) => c.nombre))
  )];
  const talles = ordenarTalles([...new Set(TALLES)])
    .map((t) => `<option value="${escAttr(t)}"${p.talle === t ? " selected" : ""}>${escAttr(t)}</option>`).join("");

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="ov"></div>
    <div class="modal">
      <h2>Anotar prenda faltante</h2>
      <p class="ped-modal-sub">Algo que preguntaron y no había en el local.</p>
      <div class="field">
        <label>Prenda</label>
        <input class="sinput" id="pdPrenda" list="listaPrendasPedidas" placeholder="Ej. Saco, Camisa, Corbata" value="${escAttr(p.prenda || "")}" autocomplete="off">
        <datalist id="listaPrendasPedidas">${sugeridas.map((s) => `<option value="${escAttr(s)}">`).join("")}</datalist>
      </div>
      <div class="ped-form-2">
        <div class="field">
          <label>Color <span class="ped-opt">(opcional)</span></label>
          <input class="sinput" id="pdColor" list="listaColoresPedidos" placeholder="Sin color" value="${escAttr(p.color || "")}" autocomplete="off">
          <datalist id="listaColoresPedidos">${coloresPedidos().map((c) => `<option value="${escAttr(c)}">`).join("")}</datalist>
        </div>
        <div class="field">
          <label>Talle <span class="ped-opt">(opcional)</span></label>
          <select class="sinput" id="pdTalle"><option value="">Sin talle</option>${talles}</select>
        </div>
      </div>
      <div class="ped-form-2">
        <div class="field">
          <label>¿Cuántos lo pidieron?</label>
          <input class="sinput" type="number" min="1" step="1" id="pdCant" value="${p.cantidad || 1}">
        </div>
        <div class="field">
          <label>Fecha</label>
          <input class="sinput" type="date" id="pdFecha" value="${hoy}" max="${hoy}">
        </div>
      </div>
      <div class="modal-actions">
        <button class="btn-ghost" id="pdCancel">Cancelar</button>
        <button class="btn-primary" id="pdSave">Anotar</button>
      </div>
    </div>`;

  document.getElementById("ov").onclick = cerrarModal;
  document.getElementById("pdCancel").onclick = cerrarModal;
  const foco = document.getElementById(p.prenda ? "pdColor" : "pdPrenda");
  if (foco) foco.focus();

  unaVez(document.getElementById("pdSave"), async () => {
    let prenda = document.getElementById("pdPrenda").value.trim();
    const color = document.getElementById("pdColor").value.trim();
    const talle = document.getElementById("pdTalle").value;
    const cantidad = Math.max(1, Math.floor(Number(document.getElementById("pdCant").value) || 1));
    const fecha = document.getElementById("pdFecha").value;
    if (!prenda) return toast("Falta el nombre de la prenda");
    if (!fecha) return toast("Falta la fecha");

    // si ya existe la misma prenda escrita distinto ("camisas" vs "camisa"),
    // se guarda con el nombre que ya está para que sume en la misma fila
    const previa = canonizarNombresExistentes().find((n) => mismaPrenda(n, prenda));
    if (previa) prenda = previa;

    const res = await API.crearPedido({ prenda, talle, color, cantidad, fecha });
    if (!res || !res.ok) return toast("No se pudo anotar. Revisá la conexión.");
    cerrarModal();
    toast(cantidad > 1 ? `Anotado: ${prenda}, ${cantidad} veces` : `Anotado: ${prenda}`);
    cargarPedidos();
  }, "Guardando...");
}

// nombres de prenda ya cargados, uno por prenda (sin los plurales repetidos)
function canonizarNombresExistentes() {
  const mapa = canonizarPrendas(_pedidos);
  return [...new Set(Object.values(mapa))];
}
