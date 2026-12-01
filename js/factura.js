/* ============================================================
   PANEL DE FACTURA — compartido
   ============================================================
   El panel lateral para cargar los datos de facturación, más el
   borrador que sobrevive a un recargo de página.

   Vivía adentro de la venta, así que ningún otro flujo lo podía
   usar: un cambio cobrado con tarjeta no pedía los datos y no
   generaba la fila en `facturas`, y como la pestaña Facturas lee
   esa tabla, la operación no aparecía en ningún lado.

   Lo usan Ventas, Cambios y el cambio de prenda de cuenta
   corriente. Si mañana hay otro flujo que cobra con tarjeta, se
   engancha acá y no hay que reescribir nada.
   ============================================================ */

const PanelFactura = {
  abierto: false,
  bancos: [],

  CLAVE: "cristobal_factura_borrador",
  CAMPOS: ["facNumero", "facNombre", "facDni", "facTel", "facTarjeta", "facBanco", "facCuotas"],
  // un borrador viejo no sirve y confunde: es de otro cliente
  VIGENCIA_MS: 12 * 60 * 60 * 1000,

  // ---- borrador en localStorage ----
  // Los datos de facturación se tipean a mano y son varios. Si algo falla y hay
  // que recargar, volver a cargarlos es un garrón.
  guardarBorrador() {
    try {
      const datos = {};
      this.CAMPOS.forEach((id) => {
        const el = document.getElementById(id);
        if (el) datos[id] = el.value;
      });
      const algo = Object.keys(datos).some((k) => String(datos[k] || "").trim() !== "");
      if (!algo) return;
      localStorage.setItem(this.CLAVE, JSON.stringify({ datos, guardado: Date.now() }));
    } catch (e) { /* localStorage lleno o bloqueado: no es crítico */ }
  },

  leerBorrador() {
    try {
      const raw = localStorage.getItem(this.CLAVE);
      if (!raw) return null;
      const d = JSON.parse(raw);
      if (!d || !d.datos) return null;
      if (Date.now() - (d.guardado || 0) > this.VIGENCIA_MS) { this.borrarBorrador(); return null; }
      return d.datos;
    } catch (e) { return null; }
  },

  borrarBorrador() {
    try { localStorage.removeItem(this.CLAVE); } catch (e) { /* ignore */ }
  },

  // ---- panel ----
  // opts.alCerrar: devuelve true si se puede cerrar. Sirve para que la venta
  // impida cerrarlo cuando se cobra con débito o crédito (ahí es obligatorio).
  async abrir(metodo, opts) {
    const o = opts || {};
    if (this.abierto) {
      // ya está abierto: solo actualizar el método
      const mp = document.getElementById("facMetodo");
      if (mp) mp.textContent = metodo;
      // los campos de tarjeta solo aplican a débito/crédito
      const zona = document.getElementById("facZonaTarjeta");
      if (zona) zona.style.display = (metodo === "Transferencia") ? "none" : "block";
      return;
    }
    this.abierto = true;

    // cargar bancos y el próximo número de factura
    const [resB, resN] = await Promise.all([API.getBancos(), API.siguienteNumeroFactura()]);
    this.bancos = resB.ok ? resB.bancos : [];
    const numero = resN.numero || "0001";

    const panel = document.createElement("aside");
    panel.className = "factura-panel";
    panel.id = "facturaPanel";
    panel.innerHTML = `
      <div class="factura-head">
        <h3>Factura</h3>
        <button class="factura-close" id="facCerrar" title="Cerrar"><i class="ti ti-x"></i></button>
      </div>
      <div class="factura-body">
        <div class="fac-row">
          <label>N° Factura</label>
          <input type="text" id="facNumero" value="${numero}">
        </div>
        <div class="fac-row">
          <label>Nombre y apellido</label>
          <input type="text" id="facNombre" placeholder="Nombre del cliente">
        </div>
        <div class="fac-row">
          <label>DNI</label>
          <input type="text" id="facDni" placeholder="DNI">
        </div>
        <div class="fac-row">
          <label>Teléfono</label>
          <input type="text" id="facTel" placeholder="Teléfono">
        </div>
        <div id="facZonaTarjeta" style="display:${metodo === "Transferencia" ? "none" : "block"}">
          <div class="fac-row">
            <label>Tipo de tarjeta</label>
            <input type="text" id="facTarjeta" list="listaTarjetas" placeholder="Visa, Mastercard...">
            <datalist id="listaTarjetas">
              <option value="Visa"><option value="Mastercard"><option value="American Express">
              <option value="Cabal"><option value="Naranja"><option value="Maestro">
            </datalist>
          </div>
          <div class="fac-row">
            <label>Banco</label>
            <input type="text" id="facBanco" list="listaBancos" placeholder="Escribí o elegí un banco">
            <datalist id="listaBancos">${this.bancos.map((b) => `<option value="${escAttr(b)}">`).join("")}</datalist>
          </div>
          <div class="fac-row">
            <label>Cantidad de cuotas</label>
            <input type="number" id="facCuotas" min="1" value="1">
          </div>
        </div>
        <p class="fac-metodo">Pago: <strong id="facMetodo">${metodo}</strong></p>
        <label class="fac-incompleto">
          <input type="checkbox" id="facIncompleto">
          <span>Agregar incompleto (faltan datos, los completo después)</span>
        </label>
      </div>`;
    document.getElementById("modalRoot").appendChild(panel);
    requestAnimationFrame(() => panel.classList.add("abierto"));

    // recuperar lo que se había tipeado antes de un recargo de página
    const borrador = this.leerBorrador();
    if (borrador) {
      let repuestos = 0;
      this.CAMPOS.forEach((id) => {
        const el = document.getElementById(id);
        if (el && String(borrador[id] || "").trim() !== "") { el.value = borrador[id]; repuestos++; }
      });
      if (repuestos) toast("Datos de factura recuperados");
    }
    // guardar en cada tecla, para que no dependa de confirmar nada
    this.CAMPOS.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("input", () => this.guardarBorrador());
    });

    document.getElementById("facCerrar").onclick = () => {
      if (o.alCerrar && o.alCerrar() === false) return;
      this.cerrar();
    };
  },

  cerrar() {
    const p = document.getElementById("facturaPanel");
    if (p) p.remove();
    this.abierto = false;
    // cerrarlo a mano es decir "esta factura no va": el borrador ya no sirve
    this.borrarBorrador();
  },

  // lee los datos del panel (o null si no está abierto)
  leer() {
    if (!this.abierto) return null;
    const val = (id) => (document.getElementById(id) || {}).value || "";
    return {
      numero: val("facNumero"),
      nombre: val("facNombre"),
      dni: val("facDni"),
      telefono: val("facTel"),
      tipoTarjeta: val("facTarjeta"),
      banco: val("facBanco"),
      cuotas: Number(val("facCuotas")) || 1,
    };
  },

  // ¿se tildó "agregar incompleto"?
  incompleto() {
    return !!(document.getElementById("facIncompleto") || {}).checked;
  },

  // ¿falta algún dato obligatorio? Devuelve el aviso, o "" si está completo.
  queFalta(datos) {
    if (!datos) return "Falta completar la factura (obligatoria en débito/crédito)";
    if (!datos.numero) return "Falta el número de factura";
    if (!datos.nombre) return "Falta el nombre del cliente";
    if (!datos.dni) return "Falta el DNI";
    return "";
  },

  // Graba la factura de una operación ya registrada. Devuelve { ok }.
  // El banco nuevo se guarda para el autocompletado y su resultado NO se
  // chequea a propósito: si falla, la factura ya quedó bien y el banco se
  // vuelve a tipear la próxima vez.
  async guardar(datos, p) {
    if (!datos) return { ok: true };
    const res = await API.crearFactura({
      numero: datos.numero || "",
      ventaId: p.ventaId,
      nombre: datos.nombre, dni: datos.dni, telefono: datos.telefono,
      tipoTarjeta: datos.tipoTarjeta, banco: datos.banco, cuotas: datos.cuotas,
      monto: p.monto,
      metodoPago: p.metodoPago,
      fecha: p.fecha || new Date().toISOString(),
    });
    if (datos.banco && !this.bancos.includes(datos.banco)) await API.agregarBanco(datos.banco);
    return { ok: !!(res && res.ok) };
  },

  // ¿esta lista de métodos exige factura?
  exigeFactura(metodos) {
    return (metodos || []).some((m) => m === "Débito" || m === "Crédito");
  },
};
