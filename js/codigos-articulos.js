// ============================================
// MÓDULO DE CÓDIGOS DE ARTÍCULOS
// ============================================
// Sistema dual: Código de venta (interno) + Código de compra (externo)
// Búsqueda por sección, familia, subfamilia y concepto

const CodigosArticulosModule = {
    state: {
        articulos: [],
        secciones: [],
        familias: [],
        subfamilias: [],
        catalogo: [],
        searchTerm: '',
        filterSeccion: 'todos',
        filterFamilia: 'todos',
        selectedArticulo: null,
        receta: []
    },

    // Inicializar
    init() {
        this.setupEventListeners();
        this.loadData();
        this.renderSecciones();
        console.log('Módulo de Códigos de Artículos inicializado');
    },

    // Setup event listeners
    setupEventListeners() {
        const searchInput = document.getElementById('searchArticulos');
        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                this.state.searchTerm = e.target.value.toLowerCase();
                this.renderArticulos();
            });
        }

        const seccionFilter = document.getElementById('filterSeccion');
        if (seccionFilter) {
            seccionFilter.addEventListener('change', (e) => {
                this.state.filterSeccion = e.target.value;
                this.renderFamilias();
                this.renderArticulos();
            });
        }

        const familiaFilter = document.getElementById('filterFamilia');
        if (familiaFilter) {
            familiaFilter.addEventListener('change', (e) => {
                this.state.filterFamilia = e.target.value;
                this.renderArticulos();
            });
        }

        const addArticuloBtn = document.getElementById('addArticuloBtn');
        document.getElementById('importArticulosBtn')?.addEventListener('click', () => {
            BulkImport.open({
                title: 'Importar artículos desde Excel',
                endpoint: '/api/codigos-articulos/import',
                templateName: 'plantilla_articulos',
                columns: [
                    { key: 'nombre_articulo', label: 'Nombre', required: true, example: 'Cuaderno profesional', aliases: ['nombre', 'articulo', 'producto'] },
                    { key: 'codigo', label: 'Código', example: 'ART-001' },
                    { key: 'descripcion', label: 'Descripción', example: '100 hojas' },
                    { key: 'categoria', label: 'Categoría', example: 'Papelería' },
                    { key: 'familia', label: 'Familia', example: 'Escolar' },
                    { key: 'subfamilia', label: 'Subfamilia', example: '' },
                    { key: 'precio_unitario', label: 'Precio venta', example: 25.5, aliases: ['precio'] },
                    { key: 'precio_costo', label: 'Precio costo', example: 15, aliases: ['costo'] },
                    { key: 'cantidad_disponible', label: 'Cantidad', example: 100, aliases: ['stock', 'existencia'] },
                    { key: 'unidad_medida', label: 'Unidad de medida', example: 'unidad' },
                    { key: 'codigo_barras', label: 'Código de barras', example: '' },
                    { key: 'tipo', label: 'Tipo', example: 'producto' }
                ],
                onDone: () => this.loadData()
            });
        });
        if (addArticuloBtn) {
            addArticuloBtn.addEventListener('click', () => this.openArticuloModal());
        }

        const saveArticuloBtn = document.getElementById('saveArticuloBtn');
        if (saveArticuloBtn) {
            saveArticuloBtn.addEventListener('click', () => this.saveArticulo());
        }

        const buscarInsumo = document.getElementById('recetaInsumoBuscar');
        buscarInsumo?.addEventListener('input', () => this.renderSugeridos());
        buscarInsumo?.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                const primero = document.querySelector('#recetaInsumosSugeridos [data-insumo-id]');
                if (primero) this.agregarInsumo(primero.dataset.insumoId);
                else if (buscarInsumo.value.trim()) this.showNotification('Ningún insumo coincide. Créalo primero como artículo con «Es insumo» marcado.', 'warning');
            } else if (event.key === 'Escape' && buscarInsumo.value) {
                event.preventDefault();
                event.stopPropagation();
                buscarInsumo.value = '';
                this.renderSugeridos();
            }
        });
        document.getElementById('recetaInsumosSugeridos')?.addEventListener('click', (event) => {
            const chip = event.target.closest('[data-insumo-id]');
            if (chip) this.agregarInsumo(chip.dataset.insumoId);
        });
        const filasReceta = document.getElementById('articuloRecetaFilas');
        filasReceta?.addEventListener('input', (event) => {
            const input = event.target.closest('[data-receta-cantidad]');
            if (!input) return;
            const linea = this.state.receta[Number(input.dataset.recetaCantidad)];
            linea.cantidad = this.parseCantidadReceta(input.value, linea);
            input.removeAttribute('aria-invalid');
            this.renderRecetaTotales();
        });
        // Al salir del campo, «18 g» queda escrito como 0.018 (en la unidad del insumo).
        filasReceta?.addEventListener('change', (event) => {
            const input = event.target.closest('[data-receta-cantidad]');
            const linea = input && this.state.receta[Number(input.dataset.recetaCantidad)];
            if (linea && Number.isFinite(linea.cantidad)) input.value = linea.cantidad;
        });
        filasReceta?.addEventListener('click', (event) => {
            const paso = event.target.closest('[data-receta-paso]');
            if (paso) {
                const index = Number(paso.dataset.recetaIndex);
                const linea = this.state.receta[index];
                const actual = Number.isFinite(linea.cantidad) ? linea.cantidad : 0;
                linea.cantidad = Math.max(1, Math.round(actual) + Number(paso.dataset.recetaPaso));
                const input = document.getElementById(`recetaCantidad-${index}`);
                input.value = linea.cantidad;
                input.removeAttribute('aria-invalid');
                this.renderRecetaTotales();
                return;
            }
            const quitar = event.target.closest('[data-receta-quitar]');
            if (!quitar) return;
            const index = Number(quitar.dataset.recetaQuitar);
            this.state.receta.splice(index, 1);
            this.renderReceta();
            // El foco sigue en la receta: el siguiente ingrediente o el buscador.
            const siguiente = document.querySelector(`[data-receta-quitar="${Math.min(index, this.state.receta.length - 1)}"]`);
            (siguiente || document.getElementById('recetaInsumoBuscar')).focus();
        });
        document.getElementById('articuloEsInsumo')?.addEventListener('change', () => this.renderReceta());
        // La ganancia de la receta depende del precio de venta.
        document.getElementById('precioVenta')?.addEventListener('input', () => {
            if (this.state.receta?.length) this.renderRecetaTotales();
        });

        const closeModal = document.querySelector('#articuloModal .close-btn');
        if (closeModal) {
            closeModal.addEventListener('click', () => this.closeArticuloModal());
        }
    },

    normalizeArticulo(articulo) {
        const normalized = {
            id: String(articulo.id),
            nombre: articulo.nombre_articulo || '',
            concepto: articulo.descripcion2 || articulo.nombre_articulo || '',
            codigoVenta: articulo.codigo || '',
            codigoCompra: articulo.codigo_barras || articulo.codigo_alternativo || '',
            seccionId: articulo.categoria || '',
            familiaId: articulo.familia || '',
            subfamiliaId: articulo.subfamilia || '',
            precioCompra: Number(articulo.precio_costo) || 0,
            precioVenta: Number(articulo.precio_unitario) || 0,
            margen: articulo.margen === null || articulo.margen === undefined ? null : Number(articulo.margen),
            cantidadDisponible: Number(articulo.cantidad_disponible) || 0,
            unidadMedida: articulo.unidad_medida || '',
            codigoAlternativo: articulo.codigo_alternativo || '',
            tipo: articulo.tipo || 'producto',
            estado: articulo.activo === false ? 'inactivo' : 'activo',
            descripcion: articulo.descripcion || '',
            descripcion2: articulo.descripcion2 || '',
            fotoVersion: articulo.foto_version || '',
            vendeFraccion: articulo.vende_fraccion === true,
            esInsumo: articulo.es_insumo === true,
            // Con receta no lleva existencia propia: se venden las que alcanzan sus insumos.
            conReceta: Number(articulo.receta_insumos) > 0,
            recetaAlcanza: Number(articulo.receta_alcanza) || 0,
            activo: articulo.activo !== false
        };

        return {
            ...articulo,
            ...normalized,
            nombre_articulo: normalized.nombre,
            codigo: normalized.codigoVenta,
            codigo_barras: normalized.codigoCompra,
            categoria: normalized.seccionId,
            familia: normalized.familiaId,
            subfamilia: normalized.subfamiliaId,
            precio_costo: normalized.precioCompra,
            precio_unitario: normalized.precioVenta,
            cantidad_disponible: normalized.cantidadDisponible,
            unidad_medida: normalized.unidadMedida
        };
    },

    buildClasificaciones() {
        const secciones = new Map(this.getDefaultSecciones().map(item => [item.id, item]));
        const familias = new Map();
        const subfamilias = new Map();

        this.getDefaultFamilias().forEach(item => familias.set(`${item.seccionId}|${item.id}`, item));
        this.getDefaultSubfamilias().forEach(item => subfamilias.set(`${item.familiaId}|${item.id}`, item));

        this.state.articulos.forEach(articulo => {
            if (articulo.seccionId && !secciones.has(articulo.seccionId)) {
                secciones.set(articulo.seccionId, { id: articulo.seccionId, nombre: articulo.seccionId });
            }
            if (articulo.familiaId) {
                const familiaKey = `${articulo.seccionId}|${articulo.familiaId}`;
                if (!familias.has(familiaKey)) {
                    familias.set(familiaKey, {
                        id: articulo.familiaId,
                        seccionId: articulo.seccionId,
                        nombre: articulo.familiaId
                    });
                }
            }
            if (articulo.subfamiliaId) {
                const subfamiliaKey = `${articulo.familiaId}|${articulo.subfamiliaId}`;
                if (!subfamilias.has(subfamiliaKey)) {
                    subfamilias.set(subfamiliaKey, {
                        id: articulo.subfamiliaId,
                        familiaId: articulo.familiaId,
                        nombre: articulo.subfamiliaId
                    });
                }
            }
        });

        this.state.secciones = [...secciones.values()].sort((a, b) => a.nombre.localeCompare(b.nombre));
        this.state.familias = [...familias.values()].sort((a, b) => a.nombre.localeCompare(b.nombre));
        this.state.subfamilias = [...subfamilias.values()].sort((a, b) => a.nombre.localeCompare(b.nombre));
    },

    // Cargar datos desde API
    async loadData() {
        try {
            const token = authManager.getToken();
            if (!token) {
                console.warn('No hay token de autenticación');
                return;
            }

            const response = await fetch(`${authManager.apiBaseUrl}/api/codigos-articulos`, {
                method: 'GET',
                headers: {
                    'Content-Type': 'application/json'
                }
            });

            if (!response.ok) {
                throw new Error(`Error ${response.status}: ${response.statusText}`);
            }

            const data = await response.json();
            await this.loadCatalogo();
            this.state.articulos = (data.articulos || []).map(articulo => this.normalizeArticulo(articulo));
            this.buildClasificaciones();
            this.renderSecciones();
            this.renderFamilias();
            this.renderArticulos();
            
            console.log(`✅ ${this.state.articulos.length} artículos cargados desde BD`);
        } catch (error) {
            console.error('❌ Error cargando artículos:', error);
            this.showNotification('❌ Error: No se puede acceder a la base de datos de artículos. Verifica tu conexión.', 'error');
            this.state.articulos = [];
            this.renderArticulos();
        }
    },

    // Catálogo configurado en Configuración (el nombre se guarda en el artículo)
    getDefaultSecciones() {
        return this.state.catalogo
            .filter(c => c.nivel === 'seccion')
            .map(c => ({ id: c.nombre, nombre: c.nombre }));
    },

    getDefaultFamilias() {
        const byId = new Map(this.state.catalogo.map(c => [c.id, c]));
        return this.state.catalogo
            .filter(c => c.nivel === 'familia' && byId.has(c.padre_id))
            .map(c => ({ id: c.nombre, seccionId: byId.get(c.padre_id).nombre, nombre: c.nombre }));
    },

    getDefaultSubfamilias() {
        const byId = new Map(this.state.catalogo.map(c => [c.id, c]));
        return this.state.catalogo
            .filter(c => c.nivel === 'subfamilia' && byId.has(c.padre_id))
            .map(c => ({ id: c.nombre, familiaId: byId.get(c.padre_id).nombre, nombre: c.nombre }));
    },

    async loadCatalogo() {
        try {
            const response = await authManager.fetchWithAuth('/api/clasificaciones');
            const data = await response.json();
            this.state.catalogo = response.ok ? (data.clasificaciones || []) : [];
        } catch (error) {
            console.warn('No se pudo cargar el catálogo de clasificaciones:', error);
            this.state.catalogo = [];
        }
    },

    // Renderizar secciones en filtro
    renderSecciones() {
        const select = document.getElementById('filterSeccion');
        if (!select) return;

        select.innerHTML = '<option value="todos">Todas las secciones</option>' + this.optionsHtml(this.state.secciones);

        const modalSelect = document.getElementById('articuloSeccion');
        if (modalSelect) {
            modalSelect.innerHTML = '<option value="">Sin sección</option>' + this.optionsHtml(this.state.secciones);
        }
    },

    // Renderizar familias según sección
    renderFamilias() {
        const select = document.getElementById('filterFamilia');
        if (!select) return;

        const familiasFiltradas = this.state.filterSeccion === 'todos'
            ? this.state.familias
            : this.state.familias.filter(f => f.seccionId === this.state.filterSeccion);

        select.innerHTML = '<option value="todos">Todas las familias</option>' + this.optionsHtml(familiasFiltradas);
    },

    optionsHtml(items) {
        return items.map(item => `<option value="${this.escapeHtml(item.id)}">${this.escapeHtml(item.nombre)}</option>`).join('');
    },

    // Renderizar artículos
    renderArticulos() {
        const container = document.getElementById('articulosTableContainer');
        if (!container) return;

        let filtered = [...this.state.articulos];

        // Filtro por sección
        if (this.state.filterSeccion !== 'todos') {
            filtered = filtered.filter(a => a.seccionId === this.state.filterSeccion);
        }

        // Filtro por familia
        if (this.state.filterFamilia !== 'todos') {
            filtered = filtered.filter(a => a.familiaId === this.state.filterFamilia);
        }

        // Búsqueda
        if (this.state.searchTerm) {
            filtered = filtered.filter(a =>
                a.nombre.toLowerCase().includes(this.state.searchTerm) ||
                a.concepto.toLowerCase().includes(this.state.searchTerm) ||
                a.codigoVenta.toLowerCase().includes(this.state.searchTerm) ||
                a.codigoCompra.toLowerCase().includes(this.state.searchTerm)
            );
        }

        this.renderResumen();

        if (filtered.length === 0) {
            const sinArticulos = this.state.articulos.length === 0;
            container.innerHTML = `
                <div class="empty-block">
                    <i class="fas ${sinArticulos ? 'fa-box-open' : 'fa-magnifying-glass'}" aria-hidden="true"></i>
                    <h3>${sinArticulos ? 'Aún no tienes artículos' : 'Ningún artículo coincide'}</h3>
                    <p>${sinArticulos
                        ? 'Crea tu primer artículo o impórtalos desde Excel para empezar a vender y comprar.'
                        : 'Prueba con otro nombre o código, o quita los filtros de sección y familia.'}</p>
                    ${sinArticulos ? '<button class="btn btn-primary" type="button" onclick="CodigosArticulosModule.openArticuloModal()"><i class="fas fa-plus"></i> Nuevo artículo</button>' : ''}
                </div>`;
            return;
        }

        container.innerHTML = `
            <div class="table-card">
                <table class="data-table articles-table">
                    <thead>
                        <tr>
                            <th>Artículo</th>
                            <th>Clasificación</th>
                            <th class="text-right">Existencia</th>
                            <th class="text-right">Costo</th>
                            <th class="text-right">Precio</th>
                            <th class="text-right">Margen</th>
                            <th class="text-right"><span class="sr-only">Acciones</span></th>
                        </tr>
                    </thead>
                    <tbody>
                        ${filtered.map(art => this.renderArticuloRow(art)).join('')}
                    </tbody>
                </table>
                <div class="table-foot">${filtered.length} de ${this.state.articulos.length} artículos</div>
            </div>
        `;
    },

    // Totales del inventario sobre todos los artículos activos.
    renderResumen() {
        const container = document.getElementById('articulosResumen');
        if (!container) return;
        const activos = this.state.articulos.filter(a => a.activo && !a.conReceta);
        // A costo: los artículos sin precio de compra no suman (igual que el Panel).
        const valor = activos.reduce((sum, a) => sum + Math.max(0, a.cantidadDisponible) * (a.precioCompra || 0), 0);
        const agotados = activos.filter(a => a.cantidadDisponible <= 0).length;
        const bajos = activos.filter(a => a.cantidadDisponible > 0 && a.cantidadDisponible <= this.stockBajo).length;
        const stat = (label, value, tone = '') => `
            <div class="stat-tile ${tone}"><span class="stat-label">${label}</span><span class="stat-value">${value}</span></div>`;
        container.innerHTML = [
            stat('Artículos activos', activos.length.toLocaleString('es-GT')),
            stat('Valor del inventario (a costo)', formatQ(valor)),
            stat(`Existencia baja (≤ ${this.stockBajo})`, bajos, bajos ? 'is-warning' : ''),
            stat('Agotados', agotados, agotados ? 'is-danger' : '')
        ].join('');
    },

    stockBajo: 5,

    renderArticuloRow(articulo) {
        const esc = (value) => this.escapeHtml(value);
        const clasificacion = [articulo.seccionId, articulo.familiaId, articulo.subfamiliaId].filter(Boolean);
        const costo = articulo.precioCompra || 0;
        const precio = articulo.precioVenta || 0;
        const margen = costo > 0 && precio > 0 ? ((precio - costo) / precio) * 100 : null;
        const stock = articulo.cantidadDisponible;
        const stockTone = stock <= 0 ? 'is-danger' : (stock <= this.stockBajo ? 'is-warning' : 'is-ok');
        // La unidad solo si tiene letras: un número pegado a la existencia se lee como otra cifra («4 1» → 41).
        const unidad = /[a-záéíóúñ]/i.test(articulo.unidadMedida || '') ? ` ${esc(articulo.unidadMedida)}` : '';
        const stockLabel = stock <= 0 ? 'Agotado' : `${stock.toLocaleString('es-GT')}${unidad}`;
        // Con receta: para cuántas unidades alcanzan sus insumos.
        const recetaLabel = articulo.recetaAlcanza > 0 ? `Receta · alcanza ${articulo.recetaAlcanza.toLocaleString('es-GT')}` : 'Receta · sin insumos';
        const stockCell = articulo.conReceta
            ? `<span class="stock-pill ${articulo.recetaAlcanza > 0 ? 'is-ok' : 'is-danger'}" title="Al venderlo se descuentan sus insumos">${recetaLabel}</span>`
            : `<span class="stock-pill ${stockTone}">${stockLabel}</span>`;
        const codigos = [
            articulo.codigoVenta ? `<span title="Código de venta (interno)">${esc(articulo.codigoVenta)}</span>` : '',
            articulo.codigoCompra ? `<span title="Código de compra o de barras">${esc(articulo.codigoCompra)}</span>` : ''
        ].filter(Boolean).join('<span class="sep">·</span>');

        return `
            <tr class="${articulo.activo ? '' : 'is-inactive'}">
                <td>
                    <button class="cell-link" type="button" onclick="CodigosArticulosModule.viewArticuloDetails('${esc(articulo.id)}')">${esc(articulo.nombre || articulo.concepto)}</button>
                    <div class="cell-sub mono">${codigos || 'Sin código'}${articulo.esInsumo ? ' <span class="chip">Insumo</span>' : ''}${articulo.activo ? '' : ' <span class="chip">Inactivo</span>'}</div>
                </td>
                <td>${clasificacion.length ? `<span class="breadcrumb-text">${clasificacion.map(esc).join('<i class="fas fa-chevron-right" aria-hidden="true"></i>')}</span>` : '<span class="muted">Sin clasificar</span>'}</td>
                <td class="text-right">${stockCell}</td>
                <td class="text-right num">${formatQ(costo)}</td>
                <td class="text-right num"><strong>${formatQ(precio)}</strong></td>
                <td class="text-right num ${margen === null ? 'muted' : (margen < 0 ? 'text-danger' : '')}">${margen === null ? '—' : `${margen.toFixed(1)}%`}</td>
                <td class="text-right">
                    <div class="row-actions">
                        <button class="icon-btn" type="button" title="Ver detalles" aria-label="Ver ${esc(articulo.nombre)}" onclick="CodigosArticulosModule.viewArticuloDetails('${esc(articulo.id)}')"><i class="fas fa-eye"></i></button>
                        <button class="icon-btn" type="button" title="Editar" aria-label="Editar ${esc(articulo.nombre)}" onclick="CodigosArticulosModule.editArticulo('${esc(articulo.id)}')"><i class="fas fa-pen"></i></button>
                        <button class="icon-btn is-danger" type="button" title="Eliminar" aria-label="Eliminar ${esc(articulo.nombre)}" onclick="CodigosArticulosModule.deleteArticulo('${esc(articulo.id)}')"><i class="fas fa-trash"></i></button>
                    </div>
                </td>
            </tr>
        `;
    },

    escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
        }[char]));
    },

    // Ver detalles
    viewArticuloDetails(articuloId) {
        const articulo = this.state.articulos.find(a => String(a.id) === String(articuloId));
        if (!articulo) return;

        const familia = this.state.familias.find(f => f.id === articulo.familiaId);
        const subfamilia = this.state.subfamilias.find(s => s.id === articulo.subfamiliaId);
        const seccion = this.state.secciones.find(s => s.id === articulo.seccionId);

        const esc = (value) => this.escapeHtml(value);
        const precioCompra = articulo.precioCompra || 0;
        const precioVenta = articulo.precioVenta || 0;
        const margen = precioCompra > 0 && precioVenta > 0 ? ((precioVenta - precioCompra) / precioVenta * 100).toFixed(1) : null;
        const ganancia = (precioVenta - precioCompra).toFixed(2);
        const existencia = Number(articulo.cantidadDisponible) || 0;

        const detailsHTML = `
            <div class="codigo-details-card">
                <div class="header-section">
                    <div>
                        <h3>${esc(articulo.nombre)}</h3>
                        ${articulo.concepto && articulo.concepto !== articulo.nombre ? `<p class="subtitle">En facturas: ${esc(articulo.concepto)}</p>` : ''}
                    </div>
                    <span class="badge badge-${articulo.estado === 'activo' ? 'success' : 'secondary'}">
                        ${articulo.estado === 'activo' ? 'Activo' : 'Inactivo'}
                    </span>
                </div>

                <div class="pricing-section">
                    <div class="price-item">
                        <label>Existencia</label>
                        <p class="price">${existencia <= 0 ? 'Agotado' : `${existencia.toLocaleString('es-GT')} ${esc(articulo.unidadMedida || 'unidades')}`}</p>
                    </div>
                    <div class="price-item">
                        <label>Precio de compra</label>
                        <p class="price">${formatQ(precioCompra)}</p>
                    </div>
                    <div class="price-item">
                        <label>Precio de venta</label>
                        <p class="price">${formatQ(precioVenta)}</p>
                    </div>
                    <div class="price-item">
                        <label>Ganancia por unidad</label>
                        <p class="price">${formatQ(ganancia)}${margen === null ? '' : ` (${margen}% del precio)`}</p>
                    </div>
                </div>

                <div class="coding-section">
                    <div class="code-box codigo-venta">
                        <label>Código interno</label>
                        <code>${esc(articulo.codigoVenta || '—')}</code>
                    </div>
                    <div class="code-box codigo-compra">
                        <label>Código de barras o del proveedor</label>
                        <code>${esc(articulo.codigoCompra || '—')}</code>
                    </div>
                </div>

                <div class="classification-section">
                    <div class="class-item">
                        <label>Sección:</label>
                        <p>${esc(seccion ? seccion.nombre : '-')}</p>
                    </div>
                    <div class="class-item">
                        <label>Familia:</label>
                        <p>${esc(familia ? familia.nombre : '-')}</p>
                    </div>
                    <div class="class-item">
                        <label>Subfamilia:</label>
                        <p>${esc(subfamilia ? subfamilia.nombre : '-')}</p>
                    </div>
                </div>

                ${articulo.descripcion ? `
                    <div class="description-section">
                        <label>Descripción</label>
                        <p>${esc(articulo.descripcion)}</p>
                    </div>
                ` : ''}

                <div class="details-actions">
                    <button type="button" class="btn btn-primary" data-edit-articulo="${esc(articulo.id)}">
                        <i class="fas fa-pen" aria-hidden="true"></i> Editar artículo
                    </button>
                </div>
            </div>
        `;

        const overlay = this.showDetailsModal('Detalles del artículo', detailsHTML);
        overlay.querySelector('[data-edit-articulo]')?.addEventListener('click', () => {
            overlay.remove();
            this.editArticulo(articulo.id);
        });
    },

    // Mostrar modal de detalles
    showDetailsModal(title, content) {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML = `
            <div class="modal-dialog">
                <div class="modal-header">
                    <h2>${this.escapeHtml(title)}</h2>
                    <button type="button" class="close-btn" aria-label="Cerrar">&times;</button>
                </div>
                <div class="modal-body">
                    ${content}
                </div>
            </div>
        `;

        overlay.querySelector('.close-btn').addEventListener('click', () => {
            overlay.remove();
            document.body.style.overflow = 'auto';
        });

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) {
                overlay.remove();
                document.body.style.overflow = 'auto';
            }
        });

        const closeOnEscape = (event) => {
            if (event.key !== 'Escape' || !overlay.isConnected) return;
            overlay.remove();
            document.body.style.overflow = 'auto';
        };
        document.addEventListener('keydown', closeOnEscape);
        new MutationObserver((_, observer) => {
            if (overlay.isConnected) return;
            document.removeEventListener('keydown', closeOnEscape);
            observer.disconnect();
        }).observe(document.body, { childList: true });

        document.body.appendChild(overlay);
        document.body.style.overflow = 'hidden';
        overlay.querySelector('.close-btn').focus();
        return overlay;
    },

    // Editar artículo
    editArticulo(articuloId) {
        const articulo = this.state.articulos.find(a => String(a.id) === String(articuloId));
        if (!articulo) return;

        this.state.selectedArticulo = articulo;
        this.openArticuloModal(articulo);
    },

    // Abrir modal
    async openArticuloModal(articulo = null) {
        const modal = document.getElementById('articuloModal');
        const form = document.getElementById('editArticuloForm');
        if (!modal || !form) return;

        form.reset();
        // reset() no limpia los campos ocultos: sin esto, «Nuevo artículo» después de editar uno
        // guardaba encima del artículo editado en lugar de crear otro.
        document.getElementById('articuloId').value = articulo?.id || '';
        this.state.selectedArticulo = articulo;
        document.getElementById('articuloModalTitle').textContent = articulo ? 'Editar artículo' : 'Nuevo artículo';
        form.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
        form.querySelectorAll('.field-error').forEach(error => error.remove());
        form.querySelectorAll('details.form-more').forEach((details) => { details.open = false; });

        this.resetFoto(articulo);

        if (articulo) {
            document.getElementById('articuloId').value = articulo.id;
            document.getElementById('articuloNombre').value = articulo.nombre;
            document.getElementById('articuloConcepto').value = articulo.concepto && articulo.concepto !== articulo.nombre ? articulo.concepto : '';
            document.getElementById('codigoVenta').value = articulo.codigoVenta;
            document.getElementById('codigoCompra').value = articulo.codigoCompra;
            document.getElementById('articuloSeccion').value = articulo.seccionId;
            this.renderFamiliasForModal();
            document.getElementById('articuloFamilia').value = articulo.familiaId;
            this.renderSubfamiliasForModal();
            document.getElementById('precioCompra').value = articulo.precioCompra;
            document.getElementById('precioVenta').value = articulo.precioVenta;
            document.getElementById('articuloMargen').value = articulo.margen ?? '';
            document.getElementById('articuloCantidad').value = articulo.cantidadDisponible;
            document.getElementById('articuloUnidadMedida').value = articulo.unidadMedida;
            document.getElementById('articuloSubfamilia').value = articulo.subfamiliaId;
            document.getElementById('articuloTipo').value = articulo.tipo;
            document.getElementById('articuloEstado').value = articulo.estado;
            document.getElementById('articuloFraccion').checked = articulo.vendeFraccion;
            document.getElementById('articuloEsInsumo').checked = articulo.esInsumo;
            document.getElementById('articuloDescripcion').value = articulo.descripcion || '';
        } else {
            this.renderFamiliasForModal();
            document.getElementById('codigoVenta').value = 'Cargando...';
        }

        if (!articulo) document.getElementById('articuloMargen').value = '';
        // Precio y existencia tienen permiso propio (módulos Precios y Ajustes de inventario). Al
        // crear un artículo sí se escriben: son su precio y su existencia inicial.
        this.state.sinPermisoPrecios = Boolean(articulo) && !AccessControl.canEdit('precios');
        const sinAjustes = Boolean(articulo) && !AccessControl.canEdit('ajustes');
        ['precioVenta', 'articuloMargen'].forEach((campo) => {
            const input = document.getElementById(campo);
            input.readOnly = this.state.sinPermisoPrecios;
            input.title = this.state.sinPermisoPrecios ? 'Lo cambia quien tiene el módulo Precios' : '';
        });
        const cantidad = document.getElementById('articuloCantidad');
        cantidad.readOnly = sinAjustes;
        cantidad.title = sinAjustes ? 'La existencia se cambia con un ajuste de inventario' : '';
        this.state.sinAjustes = sinAjustes;
        this.prepararSugerido();
        await this.cargarReceta(articulo);

        modal.style.display = 'flex';
        document.body.style.overflow = 'hidden';

        if (!articulo) {
            await this.loadNextCodigo();
        }
    },

    // ---------- Receta ----------
    // state.receta: [{ insumoId, nombre, codigo, unidad, cantidad, costoUnitario, vendeFraccion }]

    async cargarReceta(articulo) {
        this.state.receta = [];
        this.state.recetaOriginal = '[]';
        this.renderInsumosDisponibles(articulo);
        if (articulo?.conReceta) {
            try {
                const response = await fetch(`${authManager.apiBaseUrl}/api/codigos-articulos/${encodeURIComponent(articulo.id)}/receta`);
                const data = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(data.error || `Error ${response.status}`);
                this.state.receta = data.receta.insumos.map((insumo) => ({ ...insumo }));
                document.getElementById('articuloReceta').open = true;
            } catch (error) {
                this.showNotification(`No se pudo cargar la receta. ${friendlyError(error)}`, 'error');
            }
        }
        this.state.recetaOriginal = this.recetaFirma();
        this.renderReceta();
    },

    recetaFirma() {
        return JSON.stringify((this.state.receta || []).map((linea) => [linea.insumoId, linea.cantidad]));
    },

    // Insumos que se pueden agregar: cualquier artículo sin receta propia, primero los marcados como insumo.
    renderInsumosDisponibles(articulo) {
        this.state.insumosDisponibles = this.state.articulos
            .filter((a) => a.activo && !a.conReceta && String(a.id) !== String(articulo?.id || ''))
            .sort((a, b) => Number(b.esInsumo) - Number(a.esInsumo) || a.nombre.localeCompare(b.nombre, 'es'));
        document.getElementById('recetaInsumoBuscar').value = '';
    },

    // Un color por ingrediente: el mismo en su círculo, en su barra y en la barra del costo total.
    RECETA_COLORES: ['#2563eb', '#0d9488', '#d97706', '#db2777', '#7c3aed', '#65a30d', '#0891b2', '#ea580c'],

    colorReceta(index) {
        return this.RECETA_COLORES[index % this.RECETA_COLORES.length];
    },

    sinAcentos(texto) {
        return String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    },

    formatCantidad(valor) {
        return Number(valor || 0).toLocaleString('es-GT', { maximumFractionDigits: 3 });
    },

    // Unidad chica para escribir y leer cantidades de insumos a granel: 0.018 kg = 18 g.
    unidadMenor(unidad) {
        const u = this.sinAcentos(unidad).replace(/\.$/, '').trim();
        if (/^(kg|kgs|kilo|kilos|kilogramo|kilogramos)$/.test(u)) return { nombre: 'g', alias: ['g', 'gr', 'grs', 'gramo', 'gramos'], factor: 1000 };
        if (/^(l|lt|lts|litro|litros)$/.test(u)) return { nombre: 'ml', alias: ['ml', 'mililitro', 'mililitros'], factor: 1000 };
        if (/^(lb|lbs|libra|libras)$/.test(u)) return { nombre: 'oz', alias: ['oz', 'onza', 'onzas'], factor: 16 };
        return null;
    },

    // Acepta «0.018», «0,25» o, si el insumo va en kg, L o lb, «18 g», «250 ml», «2 oz».
    parseCantidadReceta(texto, linea) {
        const limpio = this.sinAcentos(texto).trim();
        const partes = limpio.match(/^([\d.,]+)\s*([a-z]*)\.?$/);
        if (!partes) return NaN;
        const numero = this.parseDecimal(partes[1]);
        const sufijo = partes[2];
        if (!sufijo) return numero;
        const menor = this.unidadMenor(linea.unidad);
        if (menor?.alias.includes(sufijo)) return Math.round(numero / menor.factor * 1000) / 1000;
        const propia = this.sinAcentos(linea.unidad).replace(/\.$/, '');
        return propia && (propia === sufijo || propia.startsWith(sufijo)) ? numero : NaN;
    },

    renderSugeridos() {
        const contenedor = document.getElementById('recetaInsumosSugeridos');
        const texto = this.sinAcentos(document.getElementById('recetaInsumoBuscar').value.trim());
        const todos = this.state.insumosDisponibles || [];
        if (!todos.length) {
            contenedor.innerHTML = '<p class="receta-sugeridos-nota"><i class="fas fa-circle-info" aria-hidden="true"></i> Aún no tienes insumos. Crea café, leche, vasos… como artículos con «Es insumo» marcado y vuelve aquí.</p>';
            return;
        }
        const usados = new Set(this.state.receta.map((linea) => String(linea.insumoId)));
        const libres = todos.filter((a) => !usados.has(String(a.id)));
        const coinciden = texto
            ? libres.filter((a) => this.sinAcentos(a.nombre).includes(texto) || this.sinAcentos(a.codigoVenta).includes(texto))
            : libres.filter((a) => a.esInsumo);
        if (!coinciden.length) {
            contenedor.innerHTML = texto
                ? `<p class="receta-sugeridos-nota">Ningún insumo coincide con «${this.escapeHtml(texto)}». Si no existe, créalo primero como artículo con «Es insumo».</p>`
                : `<p class="receta-sugeridos-nota">${libres.length ? 'Escribe para buscar entre tus artículos.' : 'Ya agregaste todos tus insumos.'}</p>`;
            return;
        }
        const LIMITE = 12;
        contenedor.innerHTML = coinciden.slice(0, LIMITE).map((a) => {
            const agotado = a.cantidadDisponible <= 0;
            const unidad = a.unidadMedida ? ` ${a.unidadMedida}` : '';
            return `<button type="button" class="receta-chip${agotado ? ' is-agotado' : ''}" data-insumo-id="${this.escapeHtml(String(a.id))}"
                aria-label="Agregar ${this.escapeHtml(a.nombre)} (hay ${this.formatCantidad(a.cantidadDisponible)}${this.escapeHtml(unidad)})">
                <i class="fas fa-plus" aria-hidden="true"></i>
                <span>${this.escapeHtml(a.nombre)}</span>
                <small>${agotado ? 'agotado' : `${this.formatCantidad(a.cantidadDisponible)}${this.escapeHtml(unidad)}`}</small>
            </button>`;
        }).join('') + (coinciden.length > LIMITE
            ? `<span class="receta-sugeridos-mas">y ${coinciden.length - LIMITE} más: sigue escribiendo</span>`
            : '');
    },

    agregarInsumo(insumoId) {
        const insumo = (this.state.insumosDisponibles || []).find((a) => String(a.id) === String(insumoId));
        if (!insumo || this.state.receta.some((linea) => String(linea.insumoId) === String(insumo.id))) return;
        this.state.receta.push({
            insumoId: insumo.id,
            nombre: insumo.nombre,
            codigo: insumo.codigoVenta,
            unidad: insumo.unidadMedida,
            cantidad: insumo.vendeFraccion ? NaN : 1,
            costoUnitario: insumo.precioCompra || 0,
            existencia: insumo.cantidadDisponible,
            vendeFraccion: insumo.vendeFraccion
        });
        this.state.recetaNueva = String(insumo.id);
        document.getElementById('recetaInsumoBuscar').value = '';
        this.renderReceta();
        const input = document.getElementById(`recetaCantidad-${this.state.receta.length - 1}`);
        input?.focus();
        input?.select();
    },

    renderReceta() {
        const esInsumo = document.getElementById('articuloEsInsumo').checked;
        const seccion = document.getElementById('articuloReceta');
        const receta = this.state.receta;
        // Un insumo no lleva receta (no hay recetas dentro de recetas).
        seccion.hidden = esInsumo && !receta.length;
        document.getElementById('articuloRecetaVacia').hidden = receta.length > 0;
        document.getElementById('articuloRecetaFilas').innerHTML = receta.map((linea, index) => {
            const nombre = this.escapeHtml(linea.nombre);
            const unidad = linea.unidad || (linea.vendeFraccion ? '' : 'unid.');
            const menor = linea.vendeFraccion ? this.unidadMenor(linea.unidad) : null;
            const valor = Number.isFinite(linea.cantidad) ? linea.cantidad : '';
            const placeholder = menor ? `Ej: 18 ${menor.nombre}` : (linea.vendeFraccion ? 'Ej: 0.25' : '1');
            const campo = `<label class="sr-only" for="recetaCantidad-${index}">Cantidad de ${nombre} por unidad vendida</label>
                <input id="recetaCantidad-${index}" class="form-input" type="text" inputmode="decimal" autocomplete="off" value="${valor}" placeholder="${this.escapeHtml(placeholder)}" data-receta-cantidad="${index}">`;
            const cantidad = linea.vendeFraccion
                ? campo
                : `<div class="receta-stepper">
                    <button type="button" class="receta-paso" data-receta-paso="-1" data-receta-index="${index}" aria-label="Uno menos de ${nombre}"><i class="fas fa-minus" aria-hidden="true"></i></button>
                    ${campo}
                    <button type="button" class="receta-paso" data-receta-paso="1" data-receta-index="${index}" aria-label="Uno más de ${nombre}"><i class="fas fa-plus" aria-hidden="true"></i></button>
                </div>`;
            const precio = linea.costoUnitario
                ? `${formatQ(linea.costoUnitario)} / ${this.escapeHtml(linea.unidad || 'unid.')}`
                : 'Sin precio de compra';
            const existencia = Number.isFinite(Number(linea.existencia))
                ? ` · hay ${this.formatCantidad(linea.existencia)}${linea.unidad ? ` ${this.escapeHtml(linea.unidad)}` : ''}`
                : '';
            const nueva = this.state.recetaNueva === String(linea.insumoId);
            return `<li class="receta-linea${nueva ? ' is-nueva' : ''}" style="--receta-color: ${this.colorReceta(index)}">
                <span class="receta-avatar" aria-hidden="true">${this.escapeHtml((linea.nombre || '?').trim().charAt(0).toUpperCase())}</span>
                <div class="receta-linea-info">
                    <span class="receta-linea-nombre">${nombre}</span>
                    <span class="receta-linea-sub">${precio}${existencia}</span>
                    <span class="receta-linea-aviso" data-receta-aviso="${index}" hidden></span>
                </div>
                <div class="receta-cantidad">
                    <div class="receta-cantidad-campo">${cantidad}<span class="receta-unidad">${this.escapeHtml(unidad)}</span></div>
                    <small class="receta-conversion" data-receta-conversion="${index}"></small>
                </div>
                <div class="receta-linea-costo">
                    <strong data-receta-costo="${index}"></strong>
                    <span class="receta-linea-barra" aria-hidden="true"><span data-receta-barra="${index}"></span></span>
                </div>
                <button type="button" class="icon-btn is-danger receta-quitar" title="Quitar" aria-label="Quitar ${nombre}" data-receta-quitar="${index}"><i class="fas fa-xmark" aria-hidden="true"></i></button>
            </li>`;
        }).join('');
        this.state.recetaNueva = null;
        this.renderSugeridos();
        this.renderRecetaTotales();
    },

    renderRecetaTotales() {
        const receta = this.state.receta;
        const costos = receta.map((linea) => (Number.isFinite(linea.cantidad) ? linea.cantidad * (linea.costoUnitario || 0) : 0));
        const total = Math.round(costos.reduce((suma, costo) => suma + costo, 0) * 100) / 100;
        const conReceta = receta.length > 0;

        receta.forEach((linea, index) => {
            const valida = Number.isFinite(linea.cantidad) && linea.cantidad > 0;
            const celda = document.querySelector(`[data-receta-costo="${index}"]`);
            if (celda) celda.textContent = !linea.costoUnitario ? 'Sin costo' : valida ? formatQ(costos[index]) : '—';
            const barra = document.querySelector(`[data-receta-barra="${index}"]`);
            if (barra) barra.style.width = total > 0 ? `${Math.max(2, (costos[index] / total) * 100)}%` : '0%';
            const menor = linea.vendeFraccion ? this.unidadMenor(linea.unidad) : null;
            const conversion = document.querySelector(`[data-receta-conversion="${index}"]`);
            if (conversion) {
                conversion.textContent = menor && valida
                    ? `= ${this.formatCantidad(linea.cantidad * menor.factor)} ${menor.nombre}`
                    : (menor ? `Puedes escribir ${menor.nombre}` : '');
            }
            const aviso = document.querySelector(`[data-receta-aviso="${index}"]`);
            if (aviso) {
                const existencia = Number(linea.existencia);
                const mensaje = !valida && document.getElementById(`recetaCantidad-${index}`)?.value.trim()
                    ? 'Escribe una cantidad mayor que 0'
                    : valida && !linea.vendeFraccion && !Number.isInteger(linea.cantidad)
                        ? 'Se cuenta por unidades enteras'
                        : valida && Number.isFinite(existencia) && existencia < linea.cantidad
                            ? 'No alcanza para una unidad: registra una compra'
                            : '';
                aviso.textContent = mensaje;
                aviso.hidden = !mensaje;
            }
        });

        document.getElementById('articuloRecetaResumen').textContent = conReceta
            ? `${receta.length} ${receta.length === 1 ? 'ingrediente' : 'ingredientes'} · cuesta ${formatQ(total)}`
            : 'Opcional · para bebidas y platillos';
        this.renderRecetaResultado(total, costos);

        // Con receta: el costo es el de la receta y no lleva existencia propia.
        const precioCompra = document.getElementById('precioCompra');
        const cantidad = document.getElementById('articuloCantidad');
        precioCompra.readOnly = conReceta;
        precioCompra.title = conReceta ? 'Es el costo de la receta' : '';
        if (conReceta) precioCompra.value = total.toFixed(2);
        cantidad.disabled = conReceta;
        if (conReceta) cantidad.value = '';
        cantidad.placeholder = conReceta ? 'No aplica: se descuentan los insumos' : 'Ej: 10';
        document.getElementById('articuloCantidadAyuda').textContent = conReceta
            ? 'Con receta no lleva existencia propia: al venderlo se descuentan sus insumos.'
            : 'Sin existencia no podrás venderlo. Escribe 0 si aún no tienes unidades.';
        if (!conReceta && cantidad.value === '' && this.state.selectedArticulo) {
            cantidad.value = this.state.selectedArticulo.cantidadDisponible;
        }
        this.updateSugerido();
    },

    // Tarjeta final: en qué se va el costo, cuánto queda de ganancia y para cuántas alcanza.
    renderRecetaResultado(total, costos) {
        const resultado = document.getElementById('articuloRecetaCosto');
        const receta = this.state.receta;
        resultado.hidden = !receta.length;
        if (!receta.length) {
            resultado.innerHTML = '';
            return;
        }
        const segmentos = total > 0
            ? receta.map((linea, index) => (costos[index] > 0
                ? `<span style="width: ${(costos[index] / total) * 100}%; background: ${this.colorReceta(index)}" title="${this.escapeHtml(linea.nombre)}: ${formatQ(costos[index])}"></span>`
                : '')).join('')
            : '';

        const venta = this.parseDecimal(document.getElementById('precioVenta').value);
        let ganancia;
        if (venta > 0) {
            const monto = Math.round((venta - total) * 100) / 100;
            const porcentaje = Math.round((monto / venta) * 100);
            ganancia = `<div class="receta-metrica ${monto > 0 ? 'is-ok' : 'is-danger'}">
                <span>Ganancia por unidad</span>
                <strong>${formatQ(monto)}</strong>
                <small>${porcentaje} % de ${formatQ(venta)}</small>
            </div>`;
        } else {
            ganancia = `<div class="receta-metrica">
                <span>Ganancia por unidad</span>
                <strong>—</strong>
                <small>Escribe el precio de venta</small>
            </div>`;
        }

        // Para cuántas alcanza: la manda el ingrediente que se acaba primero.
        let alcanza = null;
        let limita = null;
        receta.forEach((linea) => {
            if (!(Number.isFinite(linea.cantidad) && linea.cantidad > 0) || !Number.isFinite(Number(linea.existencia))) return;
            const unidades = Math.floor(Math.max(Number(linea.existencia), 0) / linea.cantidad + 1e-9);
            if (alcanza === null || unidades < alcanza) {
                alcanza = unidades;
                limita = linea.nombre;
            }
        });
        const alcanzaHtml = `<div class="receta-metrica ${alcanza === 0 ? 'is-danger' : ''}">
            <span>Con tu inventario alcanza para</span>
            <strong>${alcanza === null ? '—' : `${alcanza.toLocaleString('es-GT')} ${alcanza === 1 ? 'unidad' : 'unidades'}`}</strong>
            <small>${limita && receta.length > 1 ? `Se acaba primero: ${this.escapeHtml(limita)}` : (alcanza === null ? 'Escribe las cantidades' : '&nbsp;')}</small>
        </div>`;

        const sinCosto = receta.filter((linea) => !linea.costoUnitario).map((linea) => this.escapeHtml(linea.nombre));
        resultado.innerHTML = `
            <div class="receta-costo-barra" aria-hidden="true">${segmentos}</div>
            <div class="receta-metricas">
                <div class="receta-metrica">
                    <span>Costo por unidad</span>
                    <strong>${formatQ(total)}</strong>
                    <small>Es el precio de compra del artículo</small>
                </div>
                ${ganancia}
                ${alcanzaHtml}
            </div>
            ${sinCosto.length ? `<p class="receta-resultado-aviso"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i> Sin precio de compra: ${sinCosto.join(', ')}. Regístralo en el insumo o con una compra para que el costo sea real.</p>` : ''}`;
    },

    // Devuelve la receta para guardar o null si hay errores (ya marcados en pantalla).
    leerReceta() {
        for (const [index, linea] of this.state.receta.entries()) {
            const input = document.getElementById(`recetaCantidad-${index}`);
            const valida = Number.isFinite(linea.cantidad) && linea.cantidad > 0
                && Math.abs(Math.round(linea.cantidad * 1000) - linea.cantidad * 1000) < 1e-6;
            const mensaje = !valida ? 'Escribe una cantidad mayor que 0, con hasta 3 decimales.'
                : !linea.vendeFraccion && !Number.isInteger(linea.cantidad)
                    ? `«${linea.nombre}» se cuenta por unidades enteras. Para usar decimales, márcalo como «Se vende por fracción» (kilo, litro).`
                    : '';
            if (mensaje) {
                document.getElementById('articuloReceta').open = true;
                input.setAttribute('aria-invalid', 'true');
                input.focus();
                this.showNotification(mensaje, 'warning');
                return null;
            }
        }
        if (this.state.receta.length && document.getElementById('articuloEsInsumo').checked) {
            this.showNotification('Un insumo no lleva receta: quita los insumos de la receta o desmarca «Es insumo».', 'warning');
            return null;
        }
        return this.state.receta.map((linea) => ({ insumoId: linea.insumoId, cantidad: linea.cantidad }));
    },

    async guardarReceta(articuloId, insumos) {
        const response = await fetch(`${authManager.apiBaseUrl}/api/codigos-articulos/${encodeURIComponent(articuloId)}/receta`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ insumos })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Error ${response.status}`);
        return data;
    },

    // ---------- Precio sugerido ----------
    // Precio de compra × (1 + margen / 100), redondeado hacia arriba como en la pantalla Precios.

    async prepararSugerido() {
        if (!this.state.sugeridoListo) {
            this.state.sugeridoListo = true;
            ['precioCompra', 'articuloMargen'].forEach((id) => {
                document.getElementById(id).addEventListener('input', () => this.updateSugerido());
            });
            document.getElementById('articuloUsarSugerido').addEventListener('click', () => {
                document.getElementById('precioVenta').value = this.state.sugerido.toFixed(2);
                this.updateSugerido();
            });
        }
        this.updateSugerido();
        try {
            const response = await authManager.fetchWithAuth('/api/precios/config');
            if (response?.ok) this.state.configPrecios = (await response.json()).config;
        } catch (error) {
            // Sin la configuración se usa la que ya se tenía (o 30 %).
        }
        this.updateSugerido();
    },

    updateSugerido() {
        const config = this.state.configPrecios || { margenDefecto: 30, redondeo: 0.01 };
        const costo = this.parseDecimal(document.getElementById('precioCompra').value);
        const margenTexto = document.getElementById('articuloMargen').value.trim();
        const margen = margenTexto ? this.parseDecimal(margenTexto) : config.margenDefecto;
        document.getElementById('articuloMargenHint').textContent = `Vacío = el de la empresa (${config.margenDefecto} %).`;
        const salida = document.getElementById('articuloSugerido');
        const boton = document.getElementById('articuloUsarSugerido');
        if (!(costo > 0) || Number.isNaN(margen) || margen < 0) {
            salida.textContent = costo > 0 ? '—' : 'Escribe el precio de compra';
            boton.hidden = true;
            this.state.sugerido = null;
            return;
        }
        const paso = Math.round(config.redondeo * 100);
        const sugerido = Math.ceil(Math.round(costo * (1 + margen / 100) * 10000) / 100 / paso - 1e-9) * paso / 100;
        this.state.sugerido = sugerido;
        salida.textContent = formatQ(sugerido);
        const venta = this.parseDecimal(document.getElementById('precioVenta').value);
        boton.hidden = this.state.sinPermisoPrecios || Math.abs(sugerido - venta) < 0.005;
    },

    // ---------- Foto ----------
    // undefined: sin cambios · null: quitarla · texto: foto nueva en base64.

    resetFoto(articulo) {
        this.state.fotoPendiente = undefined;
        const url = articulo?.fotoVersion
            ? `${authManager.apiBaseUrl}/api/codigos-articulos/${encodeURIComponent(articulo.id)}/foto?v=${encodeURIComponent(articulo.fotoVersion)}`
            : '';
        this.showFotoPreview(url);
    },

    showFotoPreview(src) {
        const preview = document.getElementById('articuloFotoPreview');
        const img = preview.querySelector('img');
        preview.hidden = !src;
        if (src) img.src = src;
        else img.removeAttribute('src');
        document.getElementById('articuloFotoInput').value = '';
        document.getElementById('articuloFotoLabel').textContent = src ? 'Cambiar foto' : 'Agregar foto';
    },

    async onFotoSelected(input) {
        const file = input.files?.[0];
        if (!file) return;
        try {
            const dataUrl = await this.resizeImage(file, 800);
            this.state.fotoPendiente = dataUrl;
            this.showFotoPreview(dataUrl);
            document.getElementById('articuloModal').dataset.dirty = 'true';
        } catch (error) {
            input.value = '';
            this.showNotification('No se pudo leer la imagen. Prueba con una foto JPG o PNG.', 'error');
        }
    },

    removeFoto() {
        this.state.fotoPendiente = null;
        this.showFotoPreview('');
        document.getElementById('articuloModal').dataset.dirty = 'true';
    },

    // Achica la foto en el navegador (las del celular pesan varios MB) y la devuelve en base64.
    resizeImage(file, maxSide) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const image = new Image();
            image.onload = () => {
                URL.revokeObjectURL(url);
                const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
                const canvas = document.createElement('canvas');
                canvas.width = Math.round(image.width * scale);
                canvas.height = Math.round(image.height * scale);
                const context = canvas.getContext('2d');
                context.fillStyle = '#fff';
                context.fillRect(0, 0, canvas.width, canvas.height);
                context.drawImage(image, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/jpeg', 0.85));
            };
            image.onerror = () => {
                URL.revokeObjectURL(url);
                reject(new Error('Imagen no válida'));
            };
            image.src = url;
        });
    },

    async loadNextCodigo() {
        const codigoInput = document.getElementById('codigoVenta');

        try {
            const token = authManager.getToken();
            const response = await fetch(`${authManager.apiBaseUrl}/api/codigos-articulos/siguiente-codigo`, {
                headers: {
                    'Content-Type': 'application/json'
                }
            });

            if (!response.ok) {
                throw new Error(`Error ${response.status}`);
            }

            const data = await response.json();
            codigoInput.value = data.codigo;
        } catch (error) {
            console.error('Error obteniendo el siguiente código:', error);
            codigoInput.value = '';
            this.showNotification('No se pudo previsualizar el correlativo. Se generará al guardar.', 'warning');
        }
    },

    // Renderizar familias en modal
    renderFamiliasForModal() {
        const seccionId = document.getElementById('articuloSeccion').value;
        const select = document.getElementById('articuloFamilia');

        const familiasFiltradas = seccionId === ''
            ? this.state.familias
            : this.state.familias.filter(f => f.seccionId === seccionId);

        select.innerHTML = '<option value="">Sin familia</option>' + this.optionsHtml(familiasFiltradas);
        this.renderSubfamiliasForModal();
    },

    renderSubfamiliasForModal() {
        const familiaId = document.getElementById('articuloFamilia')?.value || '';
        const select = document.getElementById('articuloSubfamilia');
        if (!select) return;
        const currentValue = select.value;
        const subfamilias = familiaId
            ? this.state.subfamilias.filter(item => item.familiaId === familiaId)
            : this.state.subfamilias;
        select.innerHTML = '<option value="">Sin subfamilia</option>' + this.optionsHtml(subfamilias);
        select.value = subfamilias.some(item => item.id === currentValue) ? currentValue : '';
    },

    // Cerrar modal
    closeArticuloModal() {
        const modal = document.getElementById('articuloModal');
        if (modal) {
            modal.style.display = 'none';
            document.body.style.overflow = 'auto';
            this.state.selectedArticulo = null;
        }
    },

    // Misma lectura de montos que el resto de la app (parseMonto en js/auth-utils.js).
    parseDecimal(value) {
        return parseMonto(value);
    },

    setFieldError(input, message) {
        input.setAttribute('aria-invalid', 'true');
        const error = document.createElement('small');
        error.className = 'field-error';
        error.textContent = message;
        input.closest('.form-group').appendChild(error);
    },

    // Devuelve los valores numéricos del formulario o null si hay errores (ya marcados en pantalla).
    readArticuloNumbers() {
        const form = document.getElementById('editArticuloForm');
        form.querySelectorAll('[aria-invalid]').forEach(input => input.removeAttribute('aria-invalid'));
        form.querySelectorAll('.field-error').forEach(error => error.remove());

        const MAX_PRICE = 99999999.99;
        const fields = {
            precioVenta: document.getElementById('precioVenta'),
            precioCompra: document.getElementById('precioCompra'),
            cantidad: document.getElementById('articuloCantidad')
        };
        const values = {
            precioVenta: this.parseDecimal(fields.precioVenta.value),
            precioCompra: fields.precioCompra.value.trim() ? this.parseDecimal(fields.precioCompra.value) : 0,
            cantidad: this.parseDecimal(fields.cantidad.value)
        };
        const errors = [];
        const check = (key, invalid, message) => {
            if (invalid && !errors.some(([name]) => name === key)) errors.push([key, message]);
        };
        if (!document.getElementById('articuloNombre').value.trim()) {
            errors.push(['nombre', 'Escribe el nombre del artículo.']);
        }
        const unidadMedida = document.getElementById('articuloUnidadMedida').value.trim();
        if (unidadMedida && !/[a-záéíóúñ]/i.test(unidadMedida)) {
            errors.push(['unidad', 'La unidad de medida es una palabra (unidad, caja, libra). La cantidad va en Existencia.']);
        }
        check('precioVenta', Number.isNaN(values.precioVenta), 'Escribe el precio de venta, por ejemplo 25.50.');
        check('precioVenta', values.precioVenta <= 0, 'El precio de venta debe ser mayor que 0.');
        check('precioVenta', values.precioVenta > MAX_PRICE, 'El precio es demasiado grande.');
        check('precioCompra', Number.isNaN(values.precioCompra), 'Escribe un número, por ejemplo 18.00, o déjalo vacío.');
        check('precioCompra', values.precioCompra < 0, 'El precio de compra no puede ser negativo.');
        check('precioCompra', values.precioCompra > MAX_PRICE, 'El precio es demasiado grande.');
        const margenTexto = document.getElementById('articuloMargen').value.trim();
        values.margen = margenTexto ? this.parseDecimal(margenTexto) : null;
        fields.margen = document.getElementById('articuloMargen');
        check('margen', Number.isNaN(values.margen) || values.margen < 0 || values.margen > 1000, 'Escribe un margen entre 0 y 1000, o déjalo vacío.');
        // Con receta no lleva existencia propia: no se valida ni se envía.
        if (this.state.receta?.length) {
            values.cantidad = null;
        } else {
            check('cantidad', Number.isNaN(values.cantidad), 'Escribe cuántas unidades tienes hoy (0 si no tienes).');
            check('cantidad', values.cantidad < 0, 'La existencia no puede ser negativa.');
            if (document.getElementById('articuloFraccion').checked) {
                check('cantidad', Math.abs(Math.round(values.cantidad * 1000) - values.cantidad * 1000) > 1e-6, 'La existencia admite hasta 3 decimales, por ejemplo 12.5.');
            } else {
                check('cantidad', !Number.isInteger(values.cantidad), 'La existencia debe ser un número entero. Si lo vendes por libra u otra medida, marca «Se vende por fracción».');
            }
            check('cantidad', values.cantidad > 2147483647, 'La existencia es demasiado grande.');
        }

        if (!errors.length) return values;
        const campo = (key) => (key === 'nombre' ? document.getElementById('articuloNombre')
            : key === 'unidad' ? document.getElementById('articuloUnidadMedida') : fields[key]);
        errors.forEach(([key, message]) => this.setFieldError(campo(key), message));
        campo(errors[0][0]).focus();
        return null;
    },

    // Guardar artículo
    async saveArticulo() {
        if (this.state.saving) return;
        const id = document.getElementById('articuloId').value;
        const nombre = document.getElementById('articuloNombre').value.trim();
        const concepto = document.getElementById('articuloConcepto')?.value.trim();
        const codigoVenta = document.getElementById('codigoVenta').value.trim();
        const codigoCompra = document.getElementById('codigoCompra').value.trim();
        const seccionId = document.getElementById('articuloSeccion')?.value;
        const familiaId = document.getElementById('articuloFamilia')?.value;
        const estado = document.getElementById('articuloEstado')?.value;
        const descripcion = document.getElementById('articuloDescripcion').value.trim();
        const subfamilia = document.getElementById('articuloSubfamilia')?.value.trim();
        const unidadMedida = document.getElementById('articuloUnidadMedida')?.value.trim();
        const tipo = document.getElementById('articuloTipo')?.value.trim();

        const numbers = this.readArticuloNumbers();
        if (!numbers) {
            this.showNotification('Revisa los campos marcados en rojo.', 'warning');
            return;
        }
        const { precioVenta, precioCompra, cantidad, margen } = numbers;
        const receta = this.leerReceta();
        if (!receta) return;
        const recetaCambio = this.recetaFirma() !== this.state.recetaOriginal;
        const conReceta = receta.length > 0;

        const saveButton = document.getElementById('saveArticuloBtn');
        this.state.saving = true;
        saveButton.disabled = true;
        try {
            // Mapear datos del formulario a la API
            const apiData = {
                codigo: codigoVenta,
                nombre_articulo: nombre,
                descripcion: descripcion || null,
                categoria: seccionId || null,
                familia: familiaId || null,
                subfamilia: subfamilia || null,
                precio_unitario: precioVenta,
                precio_costo: precioCompra,
                margen,
                // Con receta la existencia sale de los insumos; un artículo nuevo arranca en 0.
                cantidad_disponible: conReceta ? (id ? undefined : 0) : cantidad,
                unidad_medida: unidadMedida || null,
                codigo_barras: codigoCompra || null,
                codigo_alternativo: this.state.selectedArticulo?.codigoAlternativo || null,
                descripcion2: concepto || null,
                tipo: tipo || 'producto',
                activo: estado !== 'inactivo',
                vende_fraccion: document.getElementById('articuloFraccion').checked,
                es_insumo: document.getElementById('articuloEsInsumo').checked
            };
            if (this.state.fotoPendiente !== undefined) apiData.foto = this.state.fotoPendiente;

            const url = id 
                ? `${authManager.apiBaseUrl}/api/codigos-articulos/${id}`
                : `${authManager.apiBaseUrl}/api/codigos-articulos`;

            const response = await fetch(url, {
                method: id ? 'PUT' : 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(apiData)
            });

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.error || `Error ${response.status}`);
            }

            const guardado = await response.json();
            const articuloId = id || guardado.articulo?.id;

            if (recetaCambio && articuloId) {
                try {
                    await this.guardarReceta(articuloId, receta);
                    this.state.recetaOriginal = this.recetaFirma();
                } catch (error) {
                    // El artículo ya quedó guardado: se queda abierto para corregir la receta.
                    document.getElementById('articuloId').value = articuloId;
                    document.getElementById('articuloModalTitle').textContent = 'Editar artículo';
                    this.loadData();
                    this.showNotification(`El artículo se guardó, pero la receta no: ${friendlyError(error)}`, 'error');
                    return;
                }
            }

            const primerArticulo = !id && this.state.articulos.length === 0;
            if (conReceta) {
                this.showNotification(`${id ? 'Artículo actualizado' : 'Artículo creado'}: al venderlo se descuentan los ${receta.length} insumos de su receta.`, 'success');
            } else if (primerArticulo && cantidad > 0) {
                this.showNotification('Artículo creado. Siguiente paso: registra tu primera venta en Ventas → Nueva venta.', 'success');
            } else if (cantidad === 0) {
                this.showNotification(`${id ? 'Artículo actualizado' : 'Artículo creado'} con existencia 0: para venderlo, edítalo y escribe cuántas unidades tienes o registra una compra.`, 'warning');
            } else {
                this.showNotification(id ? 'Artículo actualizado correctamente.' : 'Artículo creado correctamente.', 'success');
            }

            this.closeArticuloModal();
            this.loadData(); // Recargar desde BD
        } catch (error) {
            console.error('Error guardando artículo:', error);
            this.showNotification(`No se pudo guardar el artículo. ${friendlyError(error)}`, 'error');
        } finally {
            this.state.saving = false;
            saveButton.disabled = false;
        }
    },

    // Eliminar artículo
    async deleteArticulo(articuloId) {
        if (!confirm('¿Estás seguro de que deseas eliminar este artículo?')) return;

        try {
            const token = authManager.getToken();
            if (!token) {
                this.showNotification('❌ No estás autenticado', 'error');
                return;
            }

            const response = await fetch(`${authManager.apiBaseUrl}/api/codigos-articulos/${articuloId}`, {
                method: 'DELETE',
                headers: {
                    'Content-Type': 'application/json'
                }
            });

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.error || `Error ${response.status}`);
            }

            this.showNotification('✅ Artículo eliminado correctamente', 'success');
            this.loadData(); // Recargar desde BD
        } catch (error) {
            console.error('Error eliminando artículo:', error);
            this.showNotification(`No se pudo completar la acción. ${friendlyError(error)}`, 'error');
        }
    },

    // Generar ID
    generateId(prefix) {
        const timestamp = Date.now().toString(36);
        return `${prefix}-${timestamp}`;
    },

    // Mismo aviso que el resto del sistema (js/app.js).
    showNotification(message, type = 'info') {
        showNotification(message, type);
    }
};
