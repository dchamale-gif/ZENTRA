// ============================================
// PUNTO DE VENTA
// Cuentas abiertas compartidas (un cliente en mostrador, un pedido, una mesa):
// varios usuarios agregan productos a la misma cuenta y cada pantalla se
// sincroniza sola. Al cobrar se crea una venta normal.
// ============================================

const PosModule = {
    POLL_MS: 4000,
    CATALOG_REFRESH_MS: 60000,
    STORAGE_KEY: 'pos.cuentaSeleccionada',
    PAPER_KEY: 'pos.papelTicket',
    METODOS: { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia' },

    state: {
        articulos: [],
        cuentas: [],
        cuenta: null,
        cuentaId: '',
        search: '',
        seccion: '',
        familia: '',
        pending: 0,
        catalogLoadedAt: 0,
        polling: null,
        syncError: false,
        initialized: false,
        lastReceipt: null
    },

    init() {
        if (this.state.initialized) return;
        this.state.initialized = true;
        this.state.cuentaId = this.readStoredCuenta();

        document.getElementById('posSearch')?.addEventListener('input', (event) => {
            this.state.search = event.target.value;
            this.renderProducts();
        });
        document.getElementById('posSearch')?.addEventListener('keydown', (event) => this.onSearchKey(event));
        document.getElementById('posSecciones')?.addEventListener('click', (event) => {
            const chip = event.target.closest('[data-seccion]');
            if (!chip) return;
            this.state.seccion = chip.dataset.seccion;
            this.state.familia = '';
            this.renderFilters();
            this.renderProducts();
        });
        document.getElementById('posFamilias')?.addEventListener('click', (event) => {
            const chip = event.target.closest('[data-familia]');
            if (!chip) return;
            this.state.familia = chip.dataset.familia;
            this.renderFilters();
            this.renderProducts();
        });
        document.getElementById('posProducts')?.addEventListener('click', (event) => {
            const tile = event.target.closest('[data-articulo]');
            if (tile && !tile.disabled && tile.getAttribute('aria-disabled') !== 'true') this.addItem(tile.dataset.articulo);
        });
        document.getElementById('posCuentas')?.addEventListener('click', (event) => {
            const tab = event.target.closest('[data-cuenta]');
            if (tab) this.selectCuenta(tab.dataset.cuenta);
        });
        document.getElementById('posLines')?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-line-action]');
            if (button) this.lineAction(button.dataset.lineAction, button.dataset.item);
        });
        document.getElementById('posNewAccountBtn')?.addEventListener('click', () => this.openNewAccount());
        document.getElementById('posCantidadForm')?.addEventListener('submit', (event) => {
            event.preventDefault();
            this.confirmarCantidad();
        });
        document.getElementById('posCantidadInput')?.addEventListener('input', () => {
            this.mostrarErrorCantidad('');
            this.actualizarTotalCantidad();
        });
        document.querySelector('#posCantidadModal .pos-cantidad-rapidas')?.addEventListener('click', (event) => {
            const boton = event.target.closest('[data-cantidad]');
            if (!boton) return;
            document.getElementById('posCantidadInput').value = boton.dataset.cantidad;
            this.mostrarErrorCantidad('');
            this.actualizarTotalCantidad();
            document.getElementById('posCantidadInput').focus();
        });
        document.getElementById('posCantidadModal')?.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') this.cerrarCantidad();
        });
        document.getElementById('posNewAccountForm')?.addEventListener('submit', (event) => {
            event.preventDefault();
            this.createCuenta();
        });
        document.getElementById('posChargeBtn')?.addEventListener('click', () => this.openCharge());
        document.getElementById('posChargeForm')?.addEventListener('submit', (event) => {
            event.preventDefault();
            this.charge();
        });
        document.getElementById('posChargeForm')?.addEventListener('input', () => this.renderChange());
        const split = document.getElementById('posSplit');
        if (split) {
            PagoDividido.montar(split, {
                prefijo: 'posSplit',
                getTotal: () => this.totalACobrar(),
                onChange: () => this.renderChange()
            });
        }
        document.getElementById('posChargeForm')?.addEventListener('change', (event) => {
            if (event.target.name === 'posPaymentMethod' && event.target.value === 'mixto') {
                document.querySelector('#posSplit [data-pago]')?.focus();
            }
        });
        document.getElementById('posPrintPaper')?.addEventListener('change', (event) => this.storePaper(event.target.value));
        document.getElementById('posPrintBtn')?.addEventListener('click', () => this.printCuenta());
        // Última venta cobrada: imprimir en otro formato, descargar el PDF o enviarlo por WhatsApp.
        document.getElementById('posReprintBtn')?.addEventListener('click', () => {
            if (this.state.lastReceipt) ComprobanteModule.abrir(this.state.lastReceipt);
        });
        document.getElementById('posRenameBtn')?.addEventListener('click', () => this.renameCuenta());
        document.getElementById('posCancelBtn')?.addEventListener('click', () => this.anularCuenta());
        document.getElementById('posTicketJump')?.addEventListener('click', () => {
            document.getElementById('posTicket')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && this.isActive()) this.sync();
        });

        this.applyAccess();
        this.load();
        this.state.polling = setInterval(() => {
            if (this.isActive() && document.visibilityState === 'visible') this.sync();
        }, this.POLL_MS);
    },

    // Se llama al entrar a la página.
    refresh() {
        if (!this.state.initialized) return this.init();
        this.applyAccess();
        this.load();
    },

    isActive() {
        return document.getElementById('page-punto-de-venta')?.classList.contains('active');
    },

    canSell() {
        return AccessControl.canEdit('pos');
    },

    applyAccess() {
        document.getElementById('page-punto-de-venta')?.classList.toggle('pos-readonly', !this.canSell());
    },

    async apiRequest(path, options = {}) {
        let response;
        try {
            response = await fetch(`${authManager.apiBaseUrl}${path}`, {
                ...options,
                headers: { 'Content-Type': 'application/json', ...options.headers }
            });
        } catch (error) {
            throw new Error(friendlyError(error));
        }
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            const error = new Error(data.error || `Error ${response.status}`);
            error.status = response.status;
            throw error;
        }
        return response.json();
    },

    async load() {
        if (typeof FelModule !== 'undefined') FelModule.loadEstado();
        ComprobanteModule.cargarEmpresa();
        await Promise.all([this.loadCatalog(), this.sync({ force: true })]);
        // Si la empresa conectó su página web, traer productos y fotos nuevos sin hacer esperar.
        if (typeof IntegracionModule !== 'undefined' && await IntegracionModule.autoSync()) this.loadCatalog();
    },

    async loadCatalog() {
        try {
            const data = await this.apiRequest('/api/pos/catalogo');
            this.state.articulos = (data.articulos || []).map(articulo => ({
                id: String(articulo.id),
                codigo: articulo.codigo || '',
                nombre: articulo.nombre,
                seccion: articulo.seccion || '',
                familia: articulo.familia || '',
                precio: Number(articulo.precio) || 0,
                stock: Number(articulo.stock) || 0,
                fotoVersion: articulo.foto_version || '',
                // Por fracción: se vende 1.5, 0.25… de su unidad (libra, metro); el precio es por unidad.
                fraccion: articulo.vende_fraccion === true,
                unidad: articulo.unidad_medida || ''
            }));
            this.state.catalogLoadedAt = Date.now();
        } catch (error) {
            this.notify(`No se pudo cargar el catálogo: ${error.message}`, 'error');
        }
        this.renderFilters();
        this.renderProducts();
    },

    // Trae las cuentas abiertas y, si la seleccionada cambió (otro usuario agregó algo), su detalle.
    async sync({ force = false } = {}) {
        if (this.state.syncing) return;
        this.state.syncing = true;
        try {
            const data = await this.apiRequest('/api/pos/cuentas');
            this.state.cuentas = data.cuentas || [];
            this.setSyncError(false);

            const ids = this.state.cuentas.map(cuenta => cuenta.id);
            if (!ids.includes(this.state.cuentaId)) {
                if (this.state.cuentaId && this.state.cuenta) {
                    this.notify(`La cuenta «${this.state.cuenta.nombre}» se cerró en otro equipo.`, 'info');
                }
                this.state.cuentaId = ids[0] || '';
                this.state.cuenta = null;
                this.storeCuenta();
            }
            const summary = this.state.cuentas.find(cuenta => cuenta.id === this.state.cuentaId);
            // Mientras hay toques en camino, la respuesta de esos toques trae la cuenta al día.
            if (summary && this.state.pending === 0 &&
                (force || !this.state.cuenta || this.state.cuenta.id !== summary.id || this.state.cuenta.version !== summary.version)) {
                const detail = await this.apiRequest(`/api/pos/cuentas/${encodeURIComponent(summary.id)}`);
                this.applyCuenta(detail.cuenta);
            }
            if (Date.now() - this.state.catalogLoadedAt > this.CATALOG_REFRESH_MS) this.loadCatalog();
        } catch (error) {
            this.setSyncError(true);
        } finally {
            this.state.syncing = false;
            this.renderCuentas();
            this.renderTicket();
        }
    },

    // Las respuestas pueden llegar desordenadas: solo se aplica una versión igual o más nueva.
    applyCuenta(cuenta) {
        if (!cuenta || cuenta.id !== this.state.cuentaId) return;
        if (this.state.cuenta?.id === cuenta.id && this.state.cuenta.version > cuenta.version) return;
        this.state.cuenta = cuenta;
        const summary = this.state.cuentas.find(entry => entry.id === cuenta.id);
        if (summary) Object.assign(summary, { version: cuenta.version, total: cuenta.total, unidades: cuenta.unidades, nombre: cuenta.nombre });
        this.renderCuentas();
        this.renderTicket();
    },

    setSyncError(failed) {
        this.state.syncError = failed;
        const status = document.getElementById('posSyncStatus');
        if (!status) return;
        status.textContent = failed ? 'Sin conexión: reintentando…' : 'Sincronizado';
        status.classList.toggle('pos-sync-error', failed);
    },

    selectCuenta(id) {
        if (id === this.state.cuentaId) return;
        this.state.cuentaId = id;
        this.state.cuenta = null;
        this.storeCuenta();
        this.renderCuentas();
        this.renderTicket();
        this.sync({ force: true });
    },

    readStoredCuenta() {
        try { return localStorage.getItem(this.STORAGE_KEY) || ''; } catch { return ''; }
    },

    storeCuenta() {
        try { localStorage.setItem(this.STORAGE_KEY, this.state.cuentaId); } catch { /* opcional */ }
    },

    // ---------- Catálogo y filtros ----------

    filteredProducts() {
        const term = this.normalize(this.state.search);
        return this.state.articulos.filter(articulo =>
            (!this.state.seccion || articulo.seccion === this.state.seccion) &&
            (!this.state.familia || articulo.familia === this.state.familia) &&
            (!term || this.normalize(`${articulo.nombre} ${articulo.codigo}`).includes(term))
        );
    },

    renderFilters() {
        const unique = (values) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
        const secciones = unique(this.state.articulos.map(articulo => articulo.seccion));
        if (this.state.seccion && !secciones.includes(this.state.seccion)) this.state.seccion = '';
        const chip = (attr, value, label, active) =>
            `<button type="button" class="pos-chip${active ? ' active' : ''}" data-${attr}="${this.escape(value)}" aria-pressed="${active}">${this.escape(label)}</button>`;

        const seccionesEl = document.getElementById('posSecciones');
        if (seccionesEl) {
            seccionesEl.hidden = secciones.length === 0;
            seccionesEl.innerHTML = chip('seccion', '', 'Todo', !this.state.seccion) +
                secciones.map(seccion => chip('seccion', seccion, seccion, this.state.seccion === seccion)).join('');
        }

        const familias = unique(this.state.articulos
            .filter(articulo => !this.state.seccion || articulo.seccion === this.state.seccion)
            .map(articulo => articulo.familia));
        if (this.state.familia && !familias.includes(this.state.familia)) this.state.familia = '';
        const familiasEl = document.getElementById('posFamilias');
        if (familiasEl) {
            familiasEl.hidden = familias.length < 2;
            familiasEl.innerHTML = chip('familia', '', 'Todas', !this.state.familia) +
                familias.map(familia => chip('familia', familia, familia, this.state.familia === familia)).join('');
        }
    },

    renderProducts() {
        const container = document.getElementById('posProducts');
        if (!container) return;
        if (!this.state.articulos.length) {
            container.innerHTML = `<div class="pos-empty">
                <p>Aún no hay productos para vender.</p>
                <button type="button" class="btn btn-primary btn-sm" onclick="navigateToPage('codigos-articulos')">Crear productos en Artículos</button>
            </div>`;
            return;
        }
        const products = this.filteredProducts();
        if (!products.length) {
            container.innerHTML = `<div class="pos-empty">
                <p>${this.state.search.trim() ? `Ningún producto coincide con «${this.escape(this.state.search.trim())}».` : 'No hay productos en este filtro.'}</p>
                <button type="button" class="btn btn-secondary btn-sm" onclick="PosModule.clearFilters()">Quitar filtros</button>
            </div>`;
            return;
        }
        const inCuenta = this.unitsByArticulo();
        const disabled = !this.canSell();
        // Si alguno tiene foto, los demás llevan un espacio vacío para que las tarjetas queden parejas.
        const withPhotos = products.some(articulo => articulo.fotoVersion);
        container.innerHTML = products.map(articulo => {
            const units = inCuenta[articulo.id] || 0;
            const sinStock = articulo.stock <= 0;
            // Sin existencia no se usa «disabled»: así el navegador muestra el nombre completo al pasar el mouse.
            return `<button type="button" class="pos-product${sinStock ? ' pos-product-out' : ''}${withPhotos ? ' pos-product-photo' : ''}" data-articulo="${this.escape(articulo.id)}"
                ${disabled ? 'disabled' : ''}${sinStock ? ' aria-disabled="true"' : ''} title="${sinStock ? `${this.escape(articulo.nombre)} (sin existencia)` : `Agregar ${this.escape(articulo.nombre)}`}">
                ${units ? `<span class="pos-product-count" aria-label="${this.cantidadTexto(units)} en la cuenta">${this.cantidadTexto(units)}</span>` : ''}
                ${articulo.fotoVersion
                    ? `<img class="pos-product-img" src="${this.fotoUrl(articulo)}" alt="" loading="lazy" decoding="async">`
                    : (withPhotos ? '<span class="pos-product-img pos-product-img-empty" aria-hidden="true"><i class="fas fa-image"></i></span>' : '')}
                <span class="pos-product-name">${this.escape(articulo.nombre)}</span>
                <span class="pos-product-meta">
                    <strong>${formatQ(articulo.precio)}${articulo.fraccion ? `<small> / ${this.escape(this.unidadDe(articulo))}</small>` : ''}</strong>
                    <small>${sinStock ? 'Sin existencia' : `${this.cantidadTexto(articulo.stock)}${articulo.fraccion ? ` ${this.escape(this.unidadDe(articulo))}` : ''} disp.`}</small>
                </span>
            </button>`;
        }).join('');
    },

    fotoUrl(articulo) {
        return `${authManager.apiBaseUrl}/api/codigos-articulos/${encodeURIComponent(articulo.id)}/foto?v=${encodeURIComponent(articulo.fotoVersion)}`;
    },

    clearFilters() {
        this.state.search = '';
        this.state.seccion = '';
        this.state.familia = '';
        const search = document.getElementById('posSearch');
        if (search) search.value = '';
        this.renderFilters();
        this.renderProducts();
    },

    // Enter agrega el producto si el código coincide exacto (lector de código de barras)
    // o si la búsqueda deja un solo resultado.
    onSearchKey(event) {
        if (event.key === 'Escape') {
            this.clearFilters();
            return;
        }
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const term = this.normalize(this.state.search);
        if (!term) return;
        const exact = this.state.articulos.find(articulo => this.normalize(articulo.codigo) === term);
        const matches = this.filteredProducts();
        const target = exact || (matches.length === 1 ? matches[0] : null);
        if (!target) {
            this.notify(matches.length ? 'Hay varios productos; tócalo en la lista.' : 'Ningún producto con ese nombre o código.', 'warning');
            return;
        }
        this.addItem(target.id);
        event.target.value = '';
        this.state.search = '';
        this.renderProducts();
    },

    unitsByArticulo() {
        return (this.state.cuenta?.items || []).reduce((units, item) => {
            units[item.articulo_id] = (units[item.articulo_id] || 0) + Number(item.cantidad);
            return units;
        }, {});
    },

    // ---------- Cuentas ----------

    renderCuentas() {
        const container = document.getElementById('posCuentas');
        if (!container) return;
        if (!this.state.cuentas.length) {
            container.innerHTML = '<p class="pos-muted">No hay cuentas abiertas.</p>';
            return;
        }
        container.innerHTML = this.state.cuentas.map(cuenta => {
            const active = cuenta.id === this.state.cuentaId;
            return `<button type="button" role="tab" class="pos-account${active ? ' active' : ''}" aria-selected="${active}" data-cuenta="${this.escape(cuenta.id)}">
                <span>${this.escape(cuenta.nombre)}</span>
                <small>${Number(cuenta.unidades) ? formatQ(Number(cuenta.total)) : 'Vacía'}</small>
            </button>`;
        }).join('');
    },

    renderTicket() {
        const cuenta = this.state.cuenta;
        const summary = this.state.cuentas.find(entry => entry.id === this.state.cuentaId);
        const title = document.getElementById('posTicketTitle');
        const meta = document.getElementById('posTicketMeta');
        const lines = document.getElementById('posLines');
        const total = Number(cuenta?.total ?? summary?.total ?? 0);
        const units = Number(cuenta?.unidades ?? summary?.unidades ?? 0);

        document.getElementById('posTicket')?.classList.toggle('pos-ticket-empty-state', !summary);
        if (title) title.textContent = summary ? summary.nombre : 'Sin cuenta seleccionada';
        if (meta) {
            meta.textContent = summary
                ? `Abierta por ${summary.abierta_por_nombre || '—'} · ${this.formatTime(summary.created_at)}`
                : 'Abre una cuenta para empezar a agregar productos.';
        }
        ['posRenameBtn', 'posCancelBtn'].forEach(id => {
            const button = document.getElementById(id);
            if (button) button.hidden = !summary || !this.canSell();
        });
        const printBtn = document.getElementById('posPrintBtn');
        if (printBtn) printBtn.hidden = !cuenta?.items?.length;

        if (lines) {
            if (!summary) {
                lines.innerHTML = `<li class="pos-empty">
                    <p>Toca un producto para empezar una venta. Puedes tener varias cuentas abiertas (una por cliente o pedido) y varias personas pueden agregar a la misma cuenta a la vez.</p>
                    ${this.canSell() ? '<button type="button" class="btn btn-primary btn-sm" onclick="PosModule.openNewAccount()"><i class="fas fa-plus" aria-hidden="true"></i> Abrir cuenta</button>' : ''}
                </li>`;
            } else if (!cuenta) {
                lines.innerHTML = '<li class="pos-muted">Cargando…</li>';
            } else if (!cuenta.items.length) {
                lines.innerHTML = '<li class="pos-empty"><p>La cuenta está vacía. Toca un producto para agregarlo.</p></li>';
            } else {
                const stockById = Object.fromEntries(this.state.articulos.map(articulo => [articulo.id, articulo.stock]));
                const unitsById = this.unitsByArticulo();
                const myId = authManager.getUser()?.id;
                lines.innerHTML = cuenta.items.map(item => {
                    const qty = Number(item.cantidad);
                    const stock = stockById[item.articulo_id];
                    const overStock = stock !== undefined && unitsById[item.articulo_id] > stock;
                    const byOther = myId !== undefined && String(item.user_id) !== String(myId);
                    const descuento = Number(item.descuento) || 0;
                    const puedeDescontar = Descuento.puede();
                    // Dos renglones: nombre y total arriba; precio, cantidad y acciones abajo.
                    return `<li class="pos-line">
                        <span class="pos-line-name">${this.escape(item.nombre)}</span>
                        <strong class="pos-line-total">${formatQ(qty * Number(item.precio_unitario) - descuento)}</strong>
                        <div class="pos-line-info">
                            <small>${formatQ(Number(item.precio_unitario))} ${item.vende_fraccion ? `por ${this.escape(this.unidadDe(item))}` : 'c/u'}${byOther ? ` · agregó ${this.escape(item.usuario_nombre || 'otro usuario')}` : ''}${item.nota ? ` · ${this.escape(item.nota)}` : ''}</small>
                            ${descuento > 0 ? `<small class="pos-line-desc">Descuento −${formatQ(descuento)}</small>` : ''}
                            ${overStock ? `<small class="pos-line-warning">Solo hay ${stock} en existencia</small>` : ''}
                        </div>
                        <div class="pos-line-controls">
                            <div class="pos-line-qty pos-sell-only">
                                <button type="button" class="pos-qty-btn" data-line-action="minus" data-item="${this.escape(item.id)}" aria-label="Quitar una unidad de ${this.escape(item.nombre)}"><i class="fas fa-minus" aria-hidden="true"></i></button>
                                ${item.vende_fraccion
                                    ? `<button type="button" class="pos-qty-valor" data-line-action="qty" data-item="${this.escape(item.id)}" aria-label="Cambiar la cantidad de ${this.escape(item.nombre)}" title="Escribir la cantidad" aria-live="polite">${this.cantidadTexto(qty)}</button>`
                                    : `<span aria-live="polite">${qty}</span>`}
                                <button type="button" class="pos-qty-btn" data-line-action="plus" data-item="${this.escape(item.id)}" aria-label="Agregar una unidad de ${this.escape(item.nombre)}"><i class="fas fa-plus" aria-hidden="true"></i></button>
                            </div>
                            <span class="pos-line-qty-readonly">× ${this.cantidadTexto(qty)}</span>
                            <div class="pos-line-acciones pos-sell-only">
                                ${puedeDescontar ? `<button type="button" class="pos-line-remove pos-line-discount${descuento > 0 ? ' active' : ''}" data-line-action="discount" data-item="${this.escape(item.id)}" aria-label="Descuento para ${this.escape(item.nombre)}" title="Descuento"><i class="fas fa-percent" aria-hidden="true"></i></button>` : ''}
                                <button type="button" class="pos-line-remove" data-line-action="remove" data-item="${this.escape(item.id)}" aria-label="Quitar ${this.escape(item.nombre)} de la cuenta" title="Quitar"><i class="fas fa-xmark" aria-hidden="true"></i></button>
                            </div>
                        </div>
                    </li>`;
                }).join('');
            }
        }

        const totalEl = document.getElementById('posTotal');
        if (totalEl) totalEl.textContent = formatQ(total);
        const unitsEl = document.getElementById('posUnits');
        const descuento = Number(cuenta?.descuento) || 0;
        if (unitsEl) unitsEl.textContent = `${this.cantidadTexto(units)} ${units === 1 ? 'producto' : 'productos'}${descuento > 0 ? ` · descuento −${formatQ(descuento)}` : ''}`;
        const chargeBtn = document.getElementById('posChargeBtn');
        if (chargeBtn) {
            chargeBtn.disabled = !cuenta || !cuenta.items.length;
            chargeBtn.innerHTML = `<i class="fas fa-cash-register" aria-hidden="true"></i> Cobrar ${formatQ(total)}`;
        }
        const jump = document.getElementById('posTicketJump');
        if (jump) {
            jump.hidden = !summary;
            jump.innerHTML = `<span>${this.escape(summary?.nombre || '')} · ${units} ${units === 1 ? 'producto' : 'productos'}</span><strong>${formatQ(total)}</strong>`;
        }
        this.renderProducts();
    },

    openNewAccount() {
        if (!this.canSell()) return;
        const input = document.getElementById('posNewAccountName');
        input.value = this.suggestName();
        this.openModal('posNewAccountModal');
        input.focus();
        input.select();
    },

    // Propone el siguiente número libre para que abrir una cuenta sea un solo Enter.
    suggestName() {
        const used = new Set(this.state.cuentas.map(cuenta => this.normalize(cuenta.nombre)));
        let number = 1;
        while (used.has(`cuenta ${number}`)) number += 1;
        return `Cuenta ${number}`;
    },

    async createCuenta() {
        const input = document.getElementById('posNewAccountName');
        const nombre = input.value.trim();
        const error = document.getElementById('posNewAccountError');
        error.hidden = true;
        if (!nombre) {
            error.textContent = 'Escribe un nombre, por ejemplo el del cliente o «Cuenta 3».';
            error.hidden = false;
            input.focus();
            return;
        }
        const button = document.getElementById('posNewAccountSubmit');
        button.disabled = true;
        try {
            const data = await this.apiRequest('/api/pos/cuentas', { method: 'POST', body: JSON.stringify({ nombre }) });
            this.closeModal('posNewAccountModal');
            this.state.cuentas.push({ ...data.cuenta });
            this.state.cuentaId = data.cuenta.id;
            this.state.cuenta = null;
            this.storeCuenta();
            this.applyCuenta(data.cuenta);
            document.getElementById('posSearch')?.focus();
        } catch (requestError) {
            error.textContent = requestError.message;
            error.hidden = false;
            input.focus();
        } finally {
            button.disabled = false;
        }
    },

    async quickOpenCuenta() {
        if (this.state.opening) return this.state.opening;
        this.state.opening = this.apiRequest('/api/pos/cuentas', {
            method: 'POST',
            body: JSON.stringify({ nombre: this.suggestName() })
        }).then(data => {
            this.state.cuentas.push({ ...data.cuenta });
            this.state.cuentaId = data.cuenta.id;
            this.state.cuenta = null;
            this.storeCuenta();
            this.applyCuenta(data.cuenta);
            return true;
        }).catch(error => {
            // Otro usuario abrió ese mismo número un instante antes.
            this.notify(error.message, 'error');
            this.sync({ force: true });
            return false;
        }).finally(() => { this.state.opening = null; });
        return this.state.opening;
    },

    async renameCuenta() {
        const summary = this.state.cuentas.find(entry => entry.id === this.state.cuentaId);
        if (!summary) return;
        const nombre = prompt('Nuevo nombre de la cuenta', summary.nombre);
        if (!nombre || nombre.trim() === summary.nombre) return;
        await this.mutate(`/api/pos/cuentas/${encodeURIComponent(summary.id)}`, 'PUT', { nombre: nombre.trim() });
    },

    async anularCuenta() {
        const summary = this.state.cuentas.find(entry => entry.id === this.state.cuentaId);
        if (!summary) return;
        const detail = Number(summary.unidades) ? ` Tiene ${summary.unidades} productos por ${formatQ(Number(summary.total))} que no se cobrarán.` : '';
        if (!confirm(`¿Anular la cuenta «${summary.nombre}»?${detail}`)) return;
        try {
            await this.apiRequest(`/api/pos/cuentas/${encodeURIComponent(summary.id)}`, { method: 'DELETE' });
            this.notify(`Cuenta «${summary.nombre}» anulada.`, 'success');
            this.state.cuenta = null;
            this.state.cuentaId = '';
            await this.sync({ force: true });
        } catch (error) {
            this.notify(error.message, 'error');
            this.sync({ force: true });
        }
    },

    // ---------- Líneas ----------

    async addItem(articuloId) {
        if (!this.canSell()) return;
        // Venta de mostrador: sin cuenta seleccionada, el primer toque abre una.
        if (!this.state.cuentaId && !(await this.quickOpenCuenta())) return;
        const articulo = this.state.articulos.find(entry => entry.id === articuloId);
        // Por fracción se pregunta cuánto (1.5 libras); los demás suman de uno en uno.
        const cantidad = articulo?.fraccion ? await this.pedirCantidad(articulo) : 1;
        if (!cantidad) return;
        if (articulo && (this.unitsByArticulo()[articuloId] || 0) + cantidad > articulo.stock) {
            this.notify(`Solo hay ${this.cantidadTexto(articulo.stock)} de «${articulo.nombre}» en existencia; al cobrar no alcanzará.`, 'warning');
        }
        this.bumpPreview(articuloId, cantidad);
        await this.mutate(`/api/pos/cuentas/${encodeURIComponent(this.state.cuentaId)}/items`, 'POST', { articulo_id: articuloId, cantidad });
    },

    unidadDe(articulo) {
        return articulo.unidad || articulo.unidad_medida || 'unidad';
    },

    // 1.5 → «1.5»; 2 → «2» (sin ceros de más).
    cantidadTexto(valor) {
        return (Math.round(Number(valor || 0) * 1000) / 1000).toLocaleString('es-GT', { maximumFractionDigits: 3 });
    },

    // ---------- Cantidad de un artículo por fracción ----------
    // Ventana propia (no prompt(): el navegador puede bloquearlo y el toque no haría nada).
    // Devuelve la cantidad o null si se cancela.

    pedirCantidad(articulo, actual = '') {
        this.state.cantidadResolver?.(null);
        const unidad = this.unidadDe(articulo);
        const precio = Number(articulo.precio ?? articulo.precio_unitario) || 0;
        this.state.cantidadPrecio = precio;
        document.getElementById('posCantidadProducto').textContent = articulo.nombre;
        document.getElementById('posCantidadPrecio').textContent = `· ${formatQ(precio)} por ${unidad}`;
        document.getElementById('posCantidadLabel').textContent = `Cantidad (${unidad})`;
        document.getElementById('posCantidadSubmit').textContent = actual ? 'Cambiar' : 'Agregar';
        const input = document.getElementById('posCantidadInput');
        input.value = actual;
        this.mostrarErrorCantidad('');
        this.actualizarTotalCantidad();
        this.openModal('posCantidadModal');
        input.focus();
        input.select();
        return new Promise((resolve) => { this.state.cantidadResolver = resolve; });
    },

    leerCantidad() {
        const cantidad = parseMonto(document.getElementById('posCantidadInput').value);
        if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 999) return { error: 'Escribe una cantidad mayor que 0, por ejemplo 1.5.' };
        if (Math.abs(Math.round(cantidad * 1000) - cantidad * 1000) > 1e-6) return { error: 'La cantidad admite hasta 3 decimales, por ejemplo 1.25.' };
        return { cantidad };
    },

    actualizarTotalCantidad() {
        const { cantidad } = this.leerCantidad();
        document.getElementById('posCantidadTotal').textContent = formatQ(cantidad ? cantidad * this.state.cantidadPrecio : 0);
    },

    mostrarErrorCantidad(mensaje) {
        const error = document.getElementById('posCantidadError');
        error.textContent = mensaje;
        error.hidden = !mensaje;
        document.getElementById('posCantidadInput').toggleAttribute('aria-invalid', Boolean(mensaje));
    },

    confirmarCantidad() {
        const { cantidad, error } = this.leerCantidad();
        if (error) {
            this.mostrarErrorCantidad(error);
            document.getElementById('posCantidadInput').focus();
            return;
        }
        this.terminarCantidad(cantidad);
    },

    cerrarCantidad() {
        this.terminarCantidad(null);
    },

    terminarCantidad(valor) {
        this.closeModal('posCantidadModal');
        const resolver = this.state.cantidadResolver;
        this.state.cantidadResolver = null;
        resolver?.(valor);
    },

    // Respuesta inmediata al toque, antes de que conteste el servidor.
    bumpPreview(articuloId, cantidad = 1) {
        const tile = document.querySelector(`.pos-product[data-articulo="${CSS.escape(articuloId)}"]`);
        if (!tile) return;
        let badge = tile.querySelector('.pos-product-count');
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'pos-product-count';
            tile.prepend(badge);
        }
        badge.textContent = this.cantidadTexto(Number(String(badge.textContent || 0).replace(/,/g, '')) + cantidad);
    },

    lineAction(action, itemId) {
        const base = `/api/pos/cuentas/${encodeURIComponent(this.state.cuentaId)}/items/${encodeURIComponent(itemId)}`;
        if (action === 'remove') return this.mutate(base, 'DELETE');
        if (action === 'discount') return this.descontarLinea(itemId, base);
        if (action === 'qty') {
            const item = this.state.cuenta?.items?.find(entry => String(entry.id) === String(itemId));
            if (!item) return;
            return this.pedirCantidad(item, String(Number(item.cantidad)))
                .then((cantidad) => (cantidad ? this.mutate(base, 'PUT', { cantidad }) : null));
        }
        return this.mutate(base, 'PUT', { delta: action === 'plus' ? 1 : -1 });
    },

    // Descuento de una línea en quetzales o porcentaje; vacío o 0 lo quita.
    descontarLinea(itemId, base) {
        const item = this.state.cuenta?.items?.find(entry => String(entry.id) === String(itemId));
        if (!item) return;
        const importe = Number(item.cantidad) * Number(item.precio_unitario);
        const texto = prompt(`Descuento para «${item.nombre}» (importe ${formatQ(importe)}).\nEscribe quetzales (25) o porcentaje (10%). Vacío o 0 lo quita.`,
            Descuento.texto(item.descuento));
        if (texto === null) return;
        const leido = Descuento.leer(texto, importe);
        if (leido.error) {
            this.notify(leido.error, 'warning');
            return;
        }
        return this.mutate(`${base}/descuento`, 'PUT', { descuento: leido.monto });
    },

    async mutate(path, method, body) {
        this.state.pending += 1;
        try {
            const data = await this.apiRequest(path, { method, body: body ? JSON.stringify(body) : undefined });
            this.applyCuenta(data.cuenta);
        } catch (error) {
            this.notify(error.message, 'error');
            // La cuenta pudo cerrarse o cambiar en otro equipo.
            if ([404, 409].includes(error.status)) this.state.cuenta = null;
        } finally {
            this.state.pending -= 1;
            if (this.state.pending === 0 && !this.state.cuenta) this.sync({ force: true });
            else if (this.state.pending === 0) this.renderTicket();
        }
    },

    // ---------- Cobro ----------

    openCharge() {
        const cuenta = this.state.cuenta;
        if (!cuenta || !cuenta.items.length) return;
        document.getElementById('posChargeForm').reset();
        if (typeof ConsultaNit !== 'undefined') ConsultaNit.limpiar(document.getElementById('posReceptorId'));
        document.getElementById('posChargeTitle').textContent = `Cobrar «${cuenta.nombre}»`;
        // Descuento al total: solo con el módulo Descuentos.
        document.getElementById('posDescuentoGroup').hidden = !Descuento.puede();
        document.getElementById('posChargeError').hidden = true;
        // Ticket o factura. Sin facturación electrónica activa, la factura queda pendiente con los
        // datos del cliente (se emite por fuera y su número se registra en Ventas).
        const fel = typeof FelModule !== 'undefined' && FelModule.activa();
        document.getElementById('posComprobante').hidden = typeof FelModule === 'undefined';
        document.getElementById('posReceptorPendiente').hidden = fel;
        // De Q2,500 en adelante no se puede facturar a CF: va marcada la factura para pedir el NIT.
        if (fel && (FelModule.state.estado.comprobantePorDefecto === 'factura' || this.totalACobrar() >= FelModule.LIMITE_CF)) {
            document.querySelector('input[name="posComprobante"][value="factura"]').checked = true;
        }
        document.getElementById('posPrintPaper').value = this.readPaper();
        PagoDividido.limpiar(document.getElementById('posSplit'));
        this.renderChange();
        this.openModal('posChargeModal');
        document.getElementById('posChargeReceived').focus();
    },

    comprobante() {
        if (document.getElementById('posComprobante').hidden) return 'ticket';
        return document.querySelector('input[name="posComprobante"]:checked')?.value || 'ticket';
    },

    // Descuento al total escrito en el cobro (en quetzales). { monto } o { error }.
    descuentoGeneral() {
        const input = document.getElementById('posDescuentoGeneral');
        if (!input || document.getElementById('posDescuentoGroup').hidden) return { monto: 0 };
        return Descuento.leer(input.value, Number(this.state.cuenta?.total || 0));
    },

    // Total de la cuenta (ya con los descuentos de las líneas) menos el descuento al total.
    totalACobrar() {
        const total = Number(this.state.cuenta?.total || 0);
        const descuento = this.descuentoGeneral();
        return Math.round((total - (descuento.error ? 0 : descuento.monto)) * 100) / 100;
    },

    // Lo que se paga en efectivo: todo el total, la parte en efectivo del pago dividido o nada.
    efectivoACobrar(method) {
        const total = this.totalACobrar();
        if (method === 'efectivo') return total;
        if (method === 'mixto') return PagoDividido.efectivo(document.getElementById('posSplit'));
        return 0;
    },

    renderChange() {
        const method = document.querySelector('input[name="posPaymentMethod"]:checked')?.value || 'efectivo';
        const split = document.getElementById('posSplit');
        split.hidden = method !== 'mixto';
        const descuento = this.descuentoGeneral();
        const detalle = document.getElementById('posDescuentoDetalle');
        detalle.textContent = descuento.error || (descuento.monto > 0
            ? `Cuenta ${formatQ(Number(this.state.cuenta?.total || 0))} − descuento ${formatQ(descuento.monto)}`
            : 'En quetzales o en porcentaje (10%).');
        detalle.classList.toggle('pos-line-warning', Boolean(descuento.error));
        document.getElementById('posChargeTotal').textContent = formatQ(this.totalACobrar());
        if (method === 'mixto') PagoDividido.render(split, this.totalACobrar());
        // El cambio se calcula sobre lo que se paga en efectivo.
        const efectivo = this.efectivoACobrar(method);
        const cashGroup = document.getElementById('posCashGroup');
        cashGroup.hidden = efectivo <= 0;
        document.getElementById('posReceptor').hidden = this.comprobante() !== 'factura';
        // Con facturación activa el ticket se certifica a consumidor final (lo hace el servidor).
        document.getElementById('posComprobanteHint').hidden = this.comprobante() !== 'ticket' ||
            !(typeof FelModule !== 'undefined' && FelModule.activa());
        const received = Number(document.getElementById('posChargeReceived').value);
        const change = document.getElementById('posChargeChange');
        if (efectivo <= 0 || !received) {
            change.textContent = '';
            return;
        }
        change.textContent = received >= efectivo
            ? `Cambio: ${formatQ(received - efectivo)}`
            : `Faltan ${formatQ(efectivo - received)}`;
        change.classList.toggle('pos-line-warning', received < efectivo);
    },

    async charge() {
        const cuenta = this.state.cuenta;
        if (!cuenta) return;
        const method = document.querySelector('input[name="posPaymentMethod"]:checked')?.value || 'efectivo';
        const received = Number(document.getElementById('posChargeReceived').value);
        const error = document.getElementById('posChargeError');
        error.hidden = true;
        const notas = document.getElementById('posNotas').value.trim();
        const descuentoGeneral = this.descuentoGeneral();
        if (descuentoGeneral.error) {
            error.textContent = descuentoGeneral.error;
            error.hidden = false;
            document.getElementById('posDescuentoGeneral').focus();
            return;
        }
        let pagos;
        if (method === 'mixto') {
            const dividido = PagoDividido.validar(document.getElementById('posSplit'), this.totalACobrar());
            if (dividido.error) {
                error.textContent = dividido.error;
                error.hidden = false;
                dividido.focus?.focus();
                return;
            }
            pagos = dividido.pagos;
        }
        const efectivo = this.efectivoACobrar(method);
        if (efectivo > 0 && received && received < efectivo) {
            error.textContent = `Lo recibido es menor a lo que se paga en efectivo. Faltan ${formatQ(efectivo - received)}.`;
            error.hidden = false;
            return;
        }
        const comprobante = this.comprobante();
        let receptor;
        if (comprobante === 'factura') {
            const leido = FelModule.leerReceptor(document.getElementById('posReceptorId'), document.getElementById('posReceptorNombre'));
            if (leido.error) {
                error.textContent = leido.error;
                error.hidden = false;
                leido.focus?.focus();
                return;
            }
            receptor = leido.receptor;
        }
        // Con facturación activa el ticket va a CF, y la SAT no acepta CF de Q2,500 o más.
        const limite = typeof FelModule !== 'undefined' && FelModule.activa()
            ? FelModule.errorLimiteCf(receptor?.id, this.totalACobrar()) : '';
        if (limite) {
            if (comprobante !== 'factura') {
                document.querySelector('input[name="posComprobante"][value="factura"]').checked = true;
                this.renderChange();
            }
            error.textContent = comprobante === 'factura' ? limite
                : 'La SAT no acepta facturas a consumidor final de Q2,500.00 o más: escribe el NIT o CUI del cliente en la factura.';
            error.hidden = false;
            document.getElementById('posReceptorId').focus();
            return;
        }
        const button = document.getElementById('posChargeSubmit');
        button.disabled = true;
        try {
            const data = await this.apiRequest(`/api/pos/cuentas/${encodeURIComponent(cuenta.id)}/cobrar`, {
                method: 'POST',
                body: JSON.stringify({ metodo_pago: method, pagos, descuento_general: descuentoGeneral.monto, notas, fecha: this.today(), comprobante, receptor })
            });
            this.closeModal('posChargeModal');
            const factura = data.factura?.estado === 'certificado' ? data.factura : null;
            // Si en el pago dividido todo quedó en una sola forma, la venta es de esa forma.
            const metodo = data.venta?.metodo_pago || method;
            this.state.lastReceipt = {
                tipo: 'venta',
                numero: data.venta?.numero_venta || '',
                fecha: this.formatNow(),
                cuentaNombre: cuenta.nombre,
                lineas: this.receiptLines(cuenta),
                total: Number(data.venta?.total ?? this.totalACobrar()),
                subtotal: this.receiptLines(cuenta).reduce((sum, linea) => sum + linea.cantidad * linea.precio, 0),
                descuento: Number(data.venta?.descuento ?? 0),
                descuentoGeneral: descuentoGeneral.monto,
                metodo,
                pagos: metodo === 'mixto' ? pagos : null,
                efectivo,
                recibido: efectivo > 0 && received ? received : null,
                factura,
                // Factura pedida que no se certificó (sin FEL o con error): el ticket lleva los datos del cliente.
                facturaPendiente: !factura && Boolean(data.receptor),
                cliente: this.clienteDe(factura ? { id: factura.receptor_id, nombre: factura.receptor_nombre } : data.receptor),
                observaciones: notas,
                atendio: this.cajero()
            };
            this.renderReprint();
            const papel = document.getElementById('posPrintPaper').value;
            if (papel !== 'no') this.printReceipt(this.state.lastReceipt, papel);
            const change = efectivo > 0 && received > efectivo
                ? ` Cambio: ${formatQ(received - efectivo)}.` : '';
            if (data.factura?.estado === 'certificado') {
                this.notify(`«${cuenta.nombre}» cobrada con factura ${data.factura.serie}-${data.factura.numero}.${change}`, 'success');
            } else if (data.factura) {
                // La venta ya quedó cobrada; la factura se puede reintentar desde Ventas.
                this.notify(`«${cuenta.nombre}» cobrada (venta ${data.venta.numero_venta}), pero la factura no se certificó: ${data.factura.error}. Emítela desde Ventas.${change}`, 'warning');
            } else if (data.facturaPendiente) {
                const cliente = data.receptor?.id === 'CF' ? 'consumidor final' : `NIT ${data.receptor?.id}`;
                this.notify(`«${cuenta.nombre}» cobrada: venta ${data.venta.numero_venta} con factura pendiente (${cliente}). Emítela y registra su número en Ventas.${change}`, 'success');
            } else {
                this.notify(`«${cuenta.nombre}» cobrada: venta ${data.venta.numero_venta}.${change}`, 'success');
            }
            this.state.cuenta = null;
            this.state.cuentaId = '';
            await Promise.all([this.sync({ force: true }), this.loadCatalog()]);
        } catch (requestError) {
            error.textContent = requestError.message;
            error.hidden = false;
            if (requestError.status === 409) this.loadCatalog();
        } finally {
            button.disabled = false;
        }
    },

    // ---------- Ticket impreso ----------

    readPaper() {
        try { return localStorage.getItem(this.PAPER_KEY) || '80'; } catch { return '80'; }
    },

    storePaper(value) {
        try { localStorage.setItem(this.PAPER_KEY, value); } catch { /* opcional */ }
    },

    // Igual que la venta: las líneas de distintos usuarios se juntan por producto y precio.
    receiptLines(cuenta) {
        const lineas = new Map();
        (cuenta.items || []).forEach(item => {
            const key = `${item.articulo_id}|${item.precio_unitario}`;
            const linea = lineas.get(key) || { nombre: item.nombre, codigo: item.codigo || '', precio: Number(item.precio_unitario), cantidad: 0, descuento: 0 };
            linea.cantidad += Number(item.cantidad);
            linea.descuento += Number(item.descuento) || 0;
            lineas.set(key, linea);
        });
        return [...lineas.values()];
    },

    // Cuenta abierta: se imprime para que el cliente la revise antes de pagar.
    printCuenta() {
        const cuenta = this.state.cuenta;
        if (!cuenta?.items?.length) return;
        this.printReceipt({
            tipo: 'cuenta',
            cuentaNombre: cuenta.nombre,
            lineas: this.receiptLines(cuenta),
            total: Number(cuenta.total),
            subtotal: this.receiptLines(cuenta).reduce((sum, linea) => sum + linea.cantidad * linea.precio, 0),
            descuento: Number(cuenta.descuento) || 0,
            fecha: this.formatNow(),
            atendio: this.cajero()
        });
    },

    renderReprint() {
        const button = document.getElementById('posReprintBtn');
        const receipt = this.state.lastReceipt;
        if (!button) return;
        button.hidden = !receipt;
        if (receipt) {
            document.getElementById('posReprintText').textContent =
                `Imprimir o enviar venta ${receipt.numero}`.trim();
        }
    },

    clienteDe(receptor) {
        if (!receptor) return null;
        const id = receptor.id || 'CF';
        return {
            nombre: receptor.nombre || 'Consumidor final',
            id,
            idTipo: receptor.tipo === 'CUI' || ComprobanteModule.esCui(id) ? 'CUI' : 'NIT',
            consumidorFinal: id === 'CF'
        };
    },

    cajero() {
        const user = authManager.getUser() || {};
        return [user.nombre, user.apellido].filter(Boolean).join(' ');
    },

    formatNow() {
        return new Date().toLocaleString('es-GT', { dateStyle: 'short', timeStyle: 'short' });
    },

    // Ticket o hoja completa: el mismo comprobante que se imprime desde Ventas.
    printReceipt(receipt, papel = this.readPaper()) {
        ComprobanteModule.imprimir(receipt, papel === 'no' ? '80' : papel);
    },

    // ---------- Utilidades ----------

    openModal(id) {
        document.getElementById(id).style.display = 'flex';
        document.body.style.overflow = 'hidden';
    },

    closeModal(id) {
        document.getElementById(id).style.display = 'none';
        document.body.style.overflow = '';
    },

    today() {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    },

    formatTime(value) {
        return value ? new Date(value).toLocaleTimeString('es-GT', { hour: '2-digit', minute: '2-digit' }) : '';
    },

    normalize(value = '') {
        return String(value).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
    },

    escape(value = '') {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
        }[char]));
    },

    notify(message, type) {
        showNotification(message, type);
    }
};
