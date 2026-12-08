// ============================================
// MÓDULO DE VENTAS
// ============================================

const VentasModule = {
    state: {
        ventas: [],
        receptores: [],
        articulos: [],
        items: [],
        receptorId: '',
        receptorTipo: '',
        // El período, el comprobante y la búsqueda se filtran en el servidor; la forma de pago,
        // aquí, para que el resumen siga mostrando el total de cada una.
        filtros: { periodo: 'mes', desde: '', hasta: '', comprobante: '', q: '', metodo: '' },
        ventasRequest: 0,
        initialized: false
    },

    METODOS_RESUMEN: [
        { id: 'efectivo', label: 'Efectivo', icon: 'fa-money-bill-wave' },
        { id: 'tarjeta', label: 'Tarjeta', icon: 'fa-credit-card' },
        { id: 'transferencia', label: 'Transferencia', icon: 'fa-building-columns' },
        { id: 'credito', label: 'Crédito', icon: 'fa-hand-holding-dollar' }
    ],

    init() {
        if (this.state.initialized) return;
        document.getElementById('addSaleBtn')?.addEventListener('click', () => this.openSaleModal());
        document.getElementById('saveSaleBtn')?.addEventListener('click', () => this.saveSale());
        const split = document.getElementById('saleSplit');
        if (split) PagoDividido.montar(split, { prefijo: 'saleSplit', getTotal: () => this.totalVenta() });
        document.getElementById('saleDescuentoGeneral')?.addEventListener('input', () => this.updateTotalsOnly());
        this.initLimite();
        this.initFiltros();
        this.state.initialized = true;
        this.loadData();
    },

    // Quien no es administrador consulta solo hoy y hasta 7 días atrás (el servidor también lo aplica).
    DIAS_SIN_ADMIN: 7,
    PERIODOS_LIMITADOS: ['hoy', 'ayer', 'ultimos7', 'personalizado'],

    limitado() {
        return typeof AccessControl !== 'undefined' && !AccessControl.isAdmin();
    },

    initLimite() {
        if (!this.limitado()) return;
        this.state.filtros.periodo = 'hoy';
        const periodo = document.getElementById('ventasPeriodo');
        if (periodo) {
            [...periodo.options].forEach(option => {
                if (!this.PERIODOS_LIMITADOS.includes(option.value)) option.remove();
            });
            periodo.value = 'hoy';
        }
        const hoy = new Date();
        const minimo = this.ymd(new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() - (this.DIAS_SIN_ADMIN - 1)));
        ['ventasDesde', 'ventasHasta'].forEach(id => {
            const input = document.getElementById(id);
            if (input) { input.min = minimo; input.max = this.ymd(hoy); }
        });
        const aviso = document.getElementById('ventasLimite');
        if (aviso) {
            aviso.hidden = false;
            aviso.textContent = `Puedes consultar las ventas de los últimos ${this.DIAS_SIN_ADMIN} días (desde el ${this.formatDate(minimo)}).`;
        }
    },

    initFiltros() {
        const periodo = document.getElementById('ventasPeriodo');
        periodo?.addEventListener('change', () => {
            const anterior = this.rango();
            this.state.filtros.periodo = periodo.value;
            if (periodo.value === 'personalizado') {
                // Se parte del período que se estaba viendo.
                const hoy = this.ymd(new Date());
                document.getElementById('ventasDesde').value = anterior.desde || hoy;
                document.getElementById('ventasHasta').value = anterior.hasta || hoy;
            }
            this.renderFechas();
            this.loadVentas();
        });
        ['ventasDesde', 'ventasHasta'].forEach(id => {
            document.getElementById(id)?.addEventListener('change', () => this.loadVentas());
        });
        document.getElementById('ventasComprobante')?.addEventListener('change', (event) => {
            this.state.filtros.comprobante = event.target.value;
            this.loadVentas();
        });
        document.getElementById('ventasBuscar')?.addEventListener('input', (event) => {
            clearTimeout(this.state.buscarTimer);
            this.state.buscarTimer = setTimeout(() => {
                this.state.filtros.q = event.target.value.trim();
                this.loadVentas();
            }, 300);
        });
        document.getElementById('ventasResumen')?.addEventListener('click', (event) => {
            const card = event.target.closest('[data-metodo]');
            if (!card) return;
            const metodo = card.dataset.metodo;
            this.state.filtros.metodo = this.state.filtros.metodo === metodo ? '' : metodo;
            this.render();
        });
    },

    renderFechas() {
        document.getElementById('ventasFechas').hidden = this.state.filtros.periodo !== 'personalizado';
    },

    ymd(date) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    },

    // Fechas locales del período elegido; «todo» no tiene límite.
    rango() {
        const hoy = new Date();
        const dia = (offset) => new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + offset);
        switch (this.state.filtros.periodo) {
            case 'hoy': return { desde: this.ymd(hoy), hasta: this.ymd(hoy) };
            case 'ayer': return { desde: this.ymd(dia(-1)), hasta: this.ymd(dia(-1)) };
            // La semana empieza el lunes.
            case 'semana': return { desde: this.ymd(dia(-((hoy.getDay() + 6) % 7))), hasta: this.ymd(hoy) };
            case 'ultimos7': return { desde: this.ymd(dia(-6)), hasta: this.ymd(hoy) };
            case 'mes': return { desde: this.ymd(new Date(hoy.getFullYear(), hoy.getMonth(), 1)), hasta: this.ymd(hoy) };
            case 'mes_anterior': return {
                desde: this.ymd(new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)),
                hasta: this.ymd(new Date(hoy.getFullYear(), hoy.getMonth(), 0))
            };
            case 'personalizado': {
                let desde = document.getElementById('ventasDesde')?.value || '';
                let hasta = document.getElementById('ventasHasta')?.value || '';
                if (desde && hasta && desde > hasta) [desde, hasta] = [hasta, desde];
                return { desde, hasta };
            }
            default: return { desde: '', hasta: '' };
        }
    },

    ventasPath() {
        const { desde, hasta } = this.rango();
        const params = new URLSearchParams();
        if (desde) params.set('desde', desde);
        if (hasta) params.set('hasta', hasta);
        if (this.state.filtros.comprobante) params.set('comprobante', this.state.filtros.comprobante);
        if (this.state.filtros.q) params.set('q', this.state.filtros.q);
        const query = params.toString();
        return `/api/ventas${query ? `?${query}` : ''}`;
    },

    // Solo la lista: al cambiar un filtro no hace falta volver a traer clientes ni artículos.
    async loadVentas() {
        const request = ++this.state.ventasRequest;
        document.getElementById('ventasTable')?.setAttribute('aria-busy', 'true');
        try {
            const data = await this.apiRequest(this.ventasPath());
            if (request !== this.state.ventasRequest) return;
            this.state.ventas = data.ventas || [];
            this.render();
        } catch (error) {
            if (request === this.state.ventasRequest) this.notify(`No se pudieron cargar las ventas: ${error.message}`, 'error');
        } finally {
            if (request === this.state.ventasRequest) document.getElementById('ventasTable')?.removeAttribute('aria-busy');
        }
    },

    // Sin límite, «todo el historial»; con límite, lo más amplio permitido es la última semana.
    periodoAmplio() {
        return this.limitado() ? 'ultimos7' : 'todo';
    },

    hayFiltros() {
        const f = this.state.filtros;
        return f.periodo !== this.periodoAmplio() || Boolean(f.comprobante || f.q || f.metodo);
    },

    quitarFiltros() {
        clearTimeout(this.state.buscarTimer);
        const periodo = this.periodoAmplio();
        Object.assign(this.state.filtros, { periodo, comprobante: '', q: '', metodo: '' });
        document.getElementById('ventasPeriodo').value = periodo;
        document.getElementById('ventasComprobante').value = '';
        document.getElementById('ventasBuscar').value = '';
        this.renderFechas();
        this.loadVentas();
    },

    renderResumen() {
        const container = document.getElementById('ventasResumen');
        if (!container) return;
        const totales = Object.fromEntries(this.METODOS_RESUMEN.map(m => [m.id, { cantidad: 0, total: 0, pendiente: 0 }]));
        let total = 0;
        // Las ventas anuladas no suman: su cobro se devolvió.
        const vigentes = this.state.ventas.filter(venta => !this.anulada(venta));
        const anuladas = this.state.ventas.length - vigentes.length;
        vigentes.forEach(venta => {
            total += Number(venta.total) || 0;
            // Un pago dividido suma a cada forma la parte que se pagó con ella.
            this.partesDePago(venta).forEach(parte => {
                const fila = totales[parte.metodo];
                if (!fila) return;
                fila.cantidad += 1;
                fila.total += parte.monto;
                if (parte.metodo === 'credito') fila.pendiente += Number(venta.pendiente) || 0;
            });
        });
        const activo = this.state.filtros.metodo;
        const ventas = (n) => `${n} ${n === 1 ? 'venta' : 'ventas'}`;
        const card = (id, label, icon, monto, detalle, extra = '') => `
            <button type="button" class="ventas-metodo${activo === id ? ' active' : ''}${id === '' ? ' ventas-metodo-total' : ''}" data-metodo="${id}" aria-pressed="${activo === id}">
                <span class="ventas-metodo-label"><i class="fas ${icon}" aria-hidden="true"></i> ${label}</span>
                <strong>${formatQ(monto)}</strong>
                <small>${detalle}${extra}</small>
            </button>`;
        container.innerHTML = card('', 'Total vendido', 'fa-chart-line', total, ventas(vigentes.length),
                anuladas ? ` · ${anuladas} ${anuladas === 1 ? 'anulada' : 'anuladas'}` : '') +
            this.METODOS_RESUMEN.map(m => {
                const fila = totales[m.id];
                const extra = m.id === 'credito' && fila.pendiente > 0 ? ` · por cobrar ${formatQ(fila.pendiente)}` : '';
                return card(m.id, m.label, m.icon, fila.total, ventas(fila.cantidad), extra);
            }).join('');
    },

    async apiRequest(path, options = {}) {
        let response;
        try {
            response = await fetch(`${authManager.apiBaseUrl}${path}`, {
                ...options,
                headers: {
                    'Content-Type': 'application/json',
                    ...options.headers
                }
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

    async loadData() {
        const felReady = typeof FelModule !== 'undefined' ? FelModule.loadEstado() : null;
        ComprobanteModule.cargarEmpresa();
        const request = ++this.state.ventasRequest;
        const requests = await Promise.allSettled([
            this.apiRequest(this.ventasPath()),
            this.apiRequest('/api/ventas/receptores'),
            this.apiRequest('/api/codigos-articulos')
        ]);
        const [ventasResult, receptoresResult, articulosResult] = requests;

        // Si mientras tanto cambió un filtro, la lista de esa consulta más nueva es la que vale.
        const vigente = request === this.state.ventasRequest;
        if (vigente && ventasResult.status === 'fulfilled') {
            this.state.ventas = ventasResult.value.ventas || [];
        } else if (vigente) {
            this.notify(`No se pudieron cargar las ventas: ${ventasResult.reason.message}`, 'error');
        }
        if (receptoresResult.status === 'fulfilled') {
            this.state.receptores = receptoresResult.value.receptores || [];
        }
        if (articulosResult.status === 'fulfilled') {
            // Los insumos se descuentan por receta: no se ofrecen al vender.
            this.state.articulos = (articulosResult.value.articulos || []).filter(articulo => !articulo.es_insumo).map(articulo => ({
                id: String(articulo.id),
                nombre: articulo.nombre_articulo,
                codigo: articulo.codigo || articulo.codigo_barras || articulo.codigo_alternativo || '',
                precio: Number(articulo.precio_unitario ?? 0),
                costo: Number(articulo.precio_costo ?? 0),
                // Con receta: para cuántas alcanzan sus insumos.
                stock: Number(articulo.receta_insumos > 0 ? articulo.receta_alcanza ?? 0 : articulo.cantidad_disponible ?? 0),
                // Por fracción (libra, metro…): la cantidad admite decimales y el precio es por unidad.
                fraccion: articulo.vende_fraccion === true,
                unidad: articulo.unidad_medida || '',
                seccion: articulo.categoria || articulo.seccion || '',
                familia: articulo.familia || '',
                subfamilia: articulo.subfamilia || ''
            }));
        }

        requests.slice(1).forEach((result, index) => {
            if (result.status === 'rejected') {
                const names = ['receptores', 'artículos'];
                this.notify(`No se pudieron cargar ${names[index]}: ${result.reason.message}`, 'warning');
            }
        });
        await felReady;
        this.render();
    },

    render() {
        const tbody = document.querySelector('#ventasTable tbody');
        if (!tbody) return;
        this.renderResumen();
        const metodo = this.state.filtros.metodo;
        const ventas = metodo
            ? this.state.ventas.filter(venta => this.partesDePago(venta).some(parte => parte.metodo === metodo))
            : this.state.ventas;
        if (ventas.length === 0) {
            tbody.innerHTML = this.hayFiltros()
                ? `<tr><td colspan="7" class="text-center">
                    <p class="ventas-vacio">No hay ventas con estos filtros.</p>
                    <button type="button" class="btn btn-secondary btn-sm" onclick="VentasModule.quitarFiltros()">${this.limitado() ? 'Ver los últimos 7 días' : 'Ver todo el historial'}</button>
                  </td></tr>`
                : '<tr><td colspan="7" class="text-center">No hay ventas registradas</td></tr>';
            return;
        }
        tbody.innerHTML = ventas.map(venta => `
            <tr${this.anulada(venta) ? ' class="venta-anulada"' : ''}>
                <td><strong>${this.escapeHtml(venta.numero_venta)}</strong></td>
                <td>${this.formatDate(venta.fecha)}${venta.hora_ticket ? `<small class="venta-hora">${this.escapeHtml(venta.hora_ticket)}</small>` : ''}</td>
                <td>${this.escapeHtml(this.clienteNombre(venta))}</td>
                <td>${formatQ(Number(venta.total || 0))}</td>
                <td>${this.paymentCell(venta)}</td>
                <td>${this.anulada(venta) ? this.anuladaCell(venta) : typeof FelModule !== 'undefined' ? FelModule.comprobanteCell(venta) : ''}</td>
                <td class="actions">
                    <button class="btn-icon" type="button" title="Imprimir, PDF o WhatsApp" aria-label="Imprimir o enviar el comprobante de ${this.escapeHtml(venta.numero_venta)}" onclick="VentasModule.openComprobante('${this.escapeHtml(venta.id)}')">
                        <i class="fas fa-print" aria-hidden="true"></i>
                    </button>
                    ${this.facturaButton(venta)}
                    <button class="btn-icon" type="button" title="Ver detalle" aria-label="Ver detalle de ${this.escapeHtml(venta.numero_venta)}" onclick="VentasModule.viewSale('${this.escapeHtml(venta.id)}')">
                        <i class="fas fa-eye" aria-hidden="true"></i>
                    </button>
                    ${this.anulada(venta) ? '' : `
                    <button class="btn-icon btn-edit" type="button" title="Editar venta" aria-label="Editar ${this.escapeHtml(venta.numero_venta)}" onclick="VentasModule.editSale('${this.escapeHtml(venta.id)}')">
                        <i class="fas fa-edit" aria-hidden="true"></i>
                    </button>
                    ${this.puedeAnular(venta) ? `<button class="btn-icon btn-delete" type="button" title="Anular venta (se devolvió el dinero)" aria-label="Anular ${this.escapeHtml(venta.numero_venta)}" onclick="VentasModule.anularSale('${this.escapeHtml(venta.id)}')">
                        <i class="fas fa-ban" aria-hidden="true"></i>
                    </button>` : ''}
                    <button class="btn-icon btn-delete" type="button" title="Eliminar venta" aria-label="Eliminar ${this.escapeHtml(venta.numero_venta)}" onclick="VentasModule.deleteSale('${this.escapeHtml(venta.id)}')">
                        <i class="fas fa-trash" aria-hidden="true"></i>
                    </button>`}
                </td>
            </tr>`).join('');
    },

    anulada(venta) {
        return venta.estado === 'anulada';
    },

    // Se anula cuando no tiene factura vigente (si la tiene, primero se anula en la SAT).
    puedeAnular(venta) {
        const factura = venta.factura;
        return !this.anulada(venta) && (!factura || ['error', 'anulado'].includes(factura.estado));
    },

    anuladaCell(venta) {
        const detalle = [venta.anulacion_motivo, venta.anulada_por_nombre].filter(Boolean).join(' · ');
        return `<span class="badge badge-danger" title="${this.escapeHtml(detalle)}">Venta anulada</span>${detalle ? `<small class="venta-hora">${this.escapeHtml(detalle)}</small>` : ''}`;
    },

    async anularSale(id) {
        const venta = this.state.ventas.find(entry => String(entry.id) === String(id));
        if (!venta) return;
        const motivo = prompt(`¿Por qué se anula la venta ${venta.numero_venta} por ${formatQ(Number(venta.total))}?\n\nSe devuelven las existencias, sale de Caja el efectivo y el cobro se descuenta en el siguiente corte de caja de quien cobró. No se puede deshacer.`, '');
        if (motivo === null) return;
        if (!motivo.trim()) return this.notify('Escribe el motivo de la anulación.', 'error');
        try {
            const data = await this.apiRequest(`/api/ventas/${encodeURIComponent(id)}/anular`, {
                method: 'POST', body: JSON.stringify({ motivo: motivo.trim() })
            });
            await this.loadData();
            this.notify(data.message, 'success');
        } catch (error) {
            this.notify(error.message, 'error');
        }
    },

    // Si se facturó a un NIT, el nombre de la factura dice más que «Consumidor final».
    clienteNombre(venta) {
        const factura = venta.factura;
        if (!venta.cliente_id && factura && factura.estado === 'certificado' && factura.receptor_id !== 'CF') {
            return factura.receptor_nombre;
        }
        // Datos que dio al pedir factura en el punto de venta.
        if (!venta.cliente_id && venta.factura_receptor_id && venta.factura_receptor_id !== 'CF') {
            return venta.factura_receptor_nombre;
        }
        return venta.receptor_nombre;
    },

    // Ver la factura, emitirla si la facturación está activa, o registrar el número de la
    // factura pendiente que se emitió por fuera.
    facturaButton(venta) {
        if (typeof FelModule === 'undefined') return '';
        const vigente = venta.factura && venta.factura.estado !== 'error';
        if (this.anulada(venta) && !vigente) return '';
        const externa = !vigente && !FelModule.activa() && (venta.factura_solicitada || venta.factura_externa);
        if (!vigente && !externa && !FelModule.activa()) return '';
        const label = vigente || venta.factura_externa ? 'Ver factura' : externa ? 'Registrar factura emitida' : 'Emitir factura';
        return `<button class="btn-icon" type="button" title="${label}" aria-label="${label} de ${this.escapeHtml(venta.numero_venta)}" onclick="VentasModule.openFactura('${this.escapeHtml(venta.id)}')">
                        <i class="fas fa-file-invoice" aria-hidden="true"></i>
                    </button>`;
    },

    openComprobante(id) {
        const venta = this.state.ventas.find(entry => String(entry.id) === String(id));
        if (venta) ComprobanteModule.abrir(ComprobanteModule.deVenta(venta));
    },

    openFactura(id) {
        const venta = this.state.ventas.find(entry => String(entry.id) === String(id));
        if (venta) FelModule.open(venta);
    },

    refreshTable() {
        if (this.state.initialized) this.loadData();
        else this.init();
    },

    paymentLabels: { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', credito: 'Crédito', mixto: 'Dividido' },

    // Cada forma con su monto: el pago dividido trae sus partes; las demás ventas, una sola.
    partesDePago(venta) {
        if (venta.metodo_pago === 'mixto') {
            return (venta.pagos_contado || []).map(pago => ({ metodo: pago.metodo, monto: Number(pago.monto) || 0 }));
        }
        return [{ metodo: venta.metodo_pago || 'efectivo', monto: Number(venta.total) || 0 }];
    },

    // Método de pago y, si es al crédito, lo que falta cobrar.
    paymentCell(venta) {
        const label = this.paymentLabels[venta.metodo_pago] || this.capitalize(venta.metodo_pago || 'efectivo');
        const pendiente = Number(venta.pendiente) || 0;
        if (venta.metodo_pago === 'mixto') {
            return `<span class="badge badge-success">${label}</span> <small>${this.escapeHtml(PagoDividido.texto(venta.pagos_contado))}</small>`;
        }
        if (venta.metodo_pago !== 'credito') return `<span class="badge badge-success">${label}</span>`;
        return pendiente > 0
            ? `<span class="badge badge-warning">${label}</span> <small>Pendiente ${formatQ(pendiente)}</small>`
            : `<span class="badge badge-success">${label} · pagada</span>`;
    },

    updateCreditHint() {
        const metodo = document.getElementById('salePaymentMethod').value;
        const hint = document.getElementById('saleCreditHint');
        if (hint) hint.hidden = metodo !== 'credito';
        const split = document.getElementById('saleSplit');
        if (!split) return;
        const mostrar = metodo === 'mixto';
        const estaba = !split.hidden;
        split.hidden = !mostrar;
        if (mostrar) PagoDividido.render(split, this.totalVenta());
        if (mostrar && !estaba && !this.state.cargandoVenta) split.querySelector('[data-pago]')?.focus();
    },

    openSaleModal(venta = null) {
        document.getElementById('saleForm').reset();
        document.getElementById('saleId').value = venta?.id || '';
        document.getElementById('saleDate').value = venta ? this.dateValue(venta.fecha) : this.dateValue(new Date());
        document.getElementById('salePaymentMethod').value = venta?.metodo_pago || 'efectivo';
        // Las ventas antiguas del punto de venta guardaban aquí el nombre de la cuenta: no es una nota.
        const notas = venta?.observaciones || '';
        document.getElementById('saleObservations').value = /^Punto de venta · /.test(notas) ? '' : notas;
        document.getElementById('saleRecipientSearch').value = venta?.receptor_nombre === 'Consumidor final' ? '' : (venta?.receptor_nombre || '');
        document.getElementById('saleRecipientResults').hidden = true;
        this.state.receptorId = venta ? String(venta.cliente_id || '') : '';
        this.state.receptorTipo = venta?.cliente_id ? 'cliente' : '';
        this.state.items = venta?.items?.length ? venta.items.map(item => ({
            tipo: item.tipo,
            concepto_id: String(item.concepto_id),
            cantidad: Number(item.cantidad),
            precio_unitario: Number(item.precio_unitario),
            descuentoTexto: Descuento.texto(item.descuento),
            filtros: { seccion: '', familia: '', subfamilia: '' }
        })) : [{ tipo: 'articulo', concepto_id: '', cantidad: 1, precio_unitario: 0, filtros: { seccion: '', familia: '', subfamilia: '' } }];
        // Los descuentos se ven si se pueden dar o si la venta ya los tiene (entonces, solo lectura).
        this.state.puedeDescontar = Descuento.puede();
        this.state.mostrarDescuentos = this.state.puedeDescontar || Number(venta?.descuento) > 0;
        document.querySelectorAll('#saleModal .sale-desc-col').forEach(element => { element.hidden = !this.state.mostrarDescuentos; });
        const general = document.getElementById('saleDescuentoGeneral');
        general.value = Descuento.texto(venta?.descuento_general);
        general.disabled = !this.state.puedeDescontar;
        const split = document.getElementById('saleSplit');
        if (split) PagoDividido.llenar(split, venta?.metodo_pago === 'mixto' ? venta.pagos_contado : []);
        this.renderItems();
        this.state.cargandoVenta = true;
        this.updateCreditHint();
        this.state.cargandoVenta = false;
        this.renderCatalogNotice();
        document.getElementById('saleModal').style.display = 'flex';
        document.body.style.overflow = 'hidden';
    },

    // Sin artículos con existencia no se puede vender: decirlo antes de que el usuario lo intente.
    renderCatalogNotice() {
        const notice = document.getElementById('saleCatalogNotice');
        if (!notice) return;
        const catalog = this.getCatalog();
        const withStock = catalog.filter(item => Number(item.stock) > 0);
        notice.hidden = withStock.length > 0;
        if (notice.hidden) return;
        notice.querySelector('span').textContent = catalog.length
            ? 'Tus artículos no tienen existencia. Edita un artículo y escribe cuántas unidades tienes para poder venderlo.'
            : 'Aún no tienes artículos. Crea tu primer artículo para poder venderlo.';
    },

    goToArticulos() {
        this.closeSaleModal();
        navigateToPage('codigos-articulos');
        if (!this.getCatalog().length) CodigosArticulosModule.openArticuloModal();
    },

    closeSaleModal() {
        document.getElementById('saleModal').style.display = 'none';
        document.body.style.overflow = 'auto';
        this.state.items = [];
    },

    searchRecipient(term) {
        const results = document.getElementById('saleRecipientResults');
        this.state.receptorId = '';
        this.state.receptorTipo = '';
        const normalized = this.normalizeSearch(term);
        if (normalized.length < 2) {
            results.hidden = true;
            return;
        }
        const matches = this.state.receptores.filter(receptor =>
            this.normalizeSearch(`${receptor.nombre} ${receptor.nit || ''} ${receptor.dpi || ''} ${receptor.telefono || ''}`).includes(normalized)
        ).slice(0, 8);
        results.innerHTML = matches.length ? matches.map(receptor => `
            <button class="concept-search-result" type="button" data-id="${this.escapeHtml(receptor.id)}" data-type="${receptor.tipo}"
                onclick="VentasModule.selectRecipient(this.dataset.id, this.dataset.type)">
                <strong>${this.escapeHtml(receptor.nombre)}</strong>
                <small>Cliente${receptor.nit ? ` · ${this.escapeHtml(receptor.nit)}` : ''}</small>
            </button>`).join('') : '<div class="concept-search-empty">Sin coincidencias</div>';
        results.hidden = false;
    },

    toggleQuickClient(show) {
        const box = document.getElementById('quickClientBox');
        box.hidden = !show;
        if (!show) return;
        document.getElementById('quickClientName').value = document.getElementById('saleRecipientSearch').value.trim();
        document.getElementById('quickClientNit').value = 'CF';
        document.getElementById('quickClientDpi').value = '';
        document.getElementById('quickClientName').focus();
    },

    async saveQuickClient() {
        if (this.state.savingClient) return;
        const nombre = document.getElementById('quickClientName').value.trim();
        const nit = document.getElementById('quickClientNit').value.trim() || 'CF';
        const dpi = document.getElementById('quickClientDpi').value.trim();
        if (!nombre) return this.notify('Escribe el nombre del cliente.', 'error');
        this.state.savingClient = true;
        try {
            const result = await this.apiRequest('/api/ventas/receptores', {
                method: 'POST',
                body: JSON.stringify({ nombre, nit, dpi, activo: true })
            });
            const cliente = result.cliente;
            this.state.receptores.push({ id: cliente.id, nombre: cliente.nombre, nit: cliente.nit, dpi: cliente.dpi, telefono: cliente.telefono, tipo: 'cliente' });
            this.selectRecipient(cliente.id, 'cliente');
            this.toggleQuickClient(false);
            this.notify('Cliente creado y seleccionado.', 'success');
        } catch (error) {
            this.notify(error.message, 'error');
        } finally {
            this.state.savingClient = false;
        }
    },

    selectRecipient(id, type) {
        const receptor = this.state.receptores.find(entry => String(entry.id) === String(id) && entry.tipo === type);
        if (!receptor) return;
        this.state.receptorId = String(id);
        this.state.receptorTipo = type;
        document.getElementById('saleRecipientSearch').value = receptor.nombre;
        document.getElementById('saleRecipientResults').hidden = true;
    },

    addItem() {
        this.state.items.push({ tipo: 'articulo', concepto_id: '', cantidad: 1, precio_unitario: 0, filtros: { seccion: '', familia: '', subfamilia: '' } });
        this.renderItems();
    },

    removeItem(index) {
        if (this.state.items.length === 1) return;
        this.state.items.splice(index, 1);
        this.renderItems();
    },

    updateItem(index, field, value) {
        const item = this.state.items[index];
        if (!item) return;
        if (field === 'tipo') {
            item.tipo = value;
            item.concepto_id = '';
            item.precio_unitario = 0;
            item.filtros = { seccion: '', familia: '', subfamilia: '' };
        } else if (field === 'descuento') {
            // Se guarda lo escrito: «10%» se recalcula si cambian la cantidad o el precio.
            item.descuentoTexto = String(value);
        } else {
            item[field] = CodigosArticulosModule.parseDecimal(value);
            item.texto ||= {};
            item.texto[field] = Number.isNaN(item[field]) ? String(value) : null;
        }
        this.renderItems();
    },

    getCatalog() {
        return this.state.articulos;
    },

    getFilterOptions(item, field) {
        const filters = item.filtros || {};
        const catalog = this.getCatalog(item.tipo).filter(concepto =>
            (field === 'seccion' || !filters.seccion || concepto.seccion === filters.seccion) &&
            (field !== 'subfamilia' || !filters.familia || concepto.familia === filters.familia)
        );
        return [...new Set(catalog.map(concepto => concepto[field]).filter(Boolean))]
            .sort((left, right) => left.localeCompare(right));
    },

    toggleConceptFilters(index) {
        const panel = document.getElementById(`saleConceptFilters-${index}`);
        if (panel) panel.hidden = !panel.hidden;
    },

    setConceptFilter(index, field, value) {
        const item = this.state.items[index];
        if (!item) return;
        item.filtros ||= { seccion: '', familia: '', subfamilia: '' };
        item.filtros[field] = value;
        if (field === 'seccion') {
            item.filtros.familia = '';
            item.filtros.subfamilia = '';
        } else if (field === 'familia') {
            item.filtros.subfamilia = '';
        }
        this.renderItems();
        document.getElementById(`saleConceptFilters-${index}`).hidden = false;
        this.searchConcept(index, document.getElementById(`saleConceptSearch-${index}`).value);
    },

    searchConcept(index, term) {
        const item = this.state.items[index];
        const results = document.getElementById(`saleConceptResults-${index}`);
        if (!item || !results) return;
        const selected = this.getCatalog(item.tipo).find(entry => entry.id === String(item.concepto_id));
        if (!selected || selected.nombre !== term) {
            item.concepto_id = '';
            item.precio_unitario = 0;
            this.updateTotalsOnly();
        }
        const normalized = this.normalizeSearch(term);
        const filters = item.filtros || {};
        const hasFilters = filters.seccion || filters.familia || filters.subfamilia;
        if (normalized.length < 2 && !hasFilters) {
            results.hidden = true;
            return;
        }
        const matches = this.getCatalog(item.tipo).filter(concepto =>
            (!normalized || this.normalizeSearch(`${concepto.nombre} ${concepto.codigo}`).includes(normalized)) &&
            (!filters.seccion || concepto.seccion === filters.seccion) &&
            (!filters.familia || concepto.familia === filters.familia) &&
            (!filters.subfamilia || concepto.subfamilia === filters.subfamilia)
        ).slice(0, 8);
        results.innerHTML = matches.length ? matches.map(concepto => {
            const agotado = Number(concepto.stock) <= 0;
            return `
            <button class="concept-search-result" type="button" data-id="${this.escapeHtml(concepto.id)}"
                ${agotado ? 'disabled aria-disabled="true"' : ''}
                onclick="VentasModule.selectConcept(${index}, this.dataset.id)">
                <strong>${this.escapeHtml(concepto.nombre)}</strong>
                <small>${this.escapeHtml(concepto.codigo || 'Sin código')} · ${agotado ? 'Sin existencia: no se puede vender' : `Existencia: ${concepto.stock}`}</small>
            </button>`;
        }).join('') : '<div class="concept-search-empty">No hay artículos con ese nombre. Créalo en «Artículos e inventario».</div>';
        results.hidden = false;
        results.scrollIntoView({ block: 'nearest' });
    },

    selectConcept(index, id) {
        const item = this.state.items[index];
        const concepto = this.getCatalog(item.tipo).find(entry => entry.id === String(id));
        if (!concepto) return;
        item.concepto_id = concepto.id;
        item.precio_unitario = concepto.precio;
        this.renderItems();
    },

    renderItems() {
        const tbody = document.getElementById('saleItemsBody');
        if (!tbody) return;
        const importes = this.importes();
        tbody.innerHTML = this.state.items.map((item, index) => {
            item.filtros ||= { seccion: '', familia: '', subfamilia: '' };
            const selected = this.getCatalog(item.tipo).find(entry => entry.id === String(item.concepto_id));
            const linea = importes.lineas[index];
            const subtotal = linea.error ? NaN : linea.bruto - linea.descuento;
            const sections = this.getFilterOptions(item, 'seccion');
            const families = this.getFilterOptions(item, 'familia');
            const subfamilies = this.getFilterOptions(item, 'subfamilia');
            return `<tr>
                <td><div class="concept-search"><div class="concept-search-input"><i class="fas fa-search"></i>
                    <input id="saleConceptSearch-${index}" class="form-input" type="search" autocomplete="off" placeholder="Buscar artículo"
                        aria-label="Artículo de la línea ${index + 1}"
                        value="${this.escapeHtml(selected?.nombre || '')}" oninput="VentasModule.searchConcept(${index}, this.value)">
                    <button class="concept-filter-toggle" type="button" title="Filtrar artículos" aria-label="Filtrar artículos" onclick="VentasModule.toggleConceptFilters(${index})"><i class="fas fa-filter" aria-hidden="true"></i></button>
                    </div>
                    <div id="saleConceptFilters-${index}" class="concept-filter-panel" hidden>
                        <select class="form-input" aria-label="Sección" onchange="VentasModule.setConceptFilter(${index}, 'seccion', this.value)">
                            <option value="">Todas las secciones</option>
                            ${sections.map(value => `<option value="${this.escapeHtml(value)}" ${item.filtros.seccion === value ? 'selected' : ''}>${this.escapeHtml(value)}</option>`).join('')}
                        </select>
                        <select class="form-input" aria-label="Familia" onchange="VentasModule.setConceptFilter(${index}, 'familia', this.value)">
                            <option value="">Todas las familias</option>
                            ${families.map(value => `<option value="${this.escapeHtml(value)}" ${item.filtros.familia === value ? 'selected' : ''}>${this.escapeHtml(value)}</option>`).join('')}
                        </select>
                        <select class="form-input" aria-label="Subfamilia" onchange="VentasModule.setConceptFilter(${index}, 'subfamilia', this.value)">
                            <option value="">Todas las subfamilias</option>
                            ${subfamilies.map(value => `<option value="${this.escapeHtml(value)}" ${item.filtros.subfamilia === value ? 'selected' : ''}>${this.escapeHtml(value)}</option>`).join('')}
                        </select>
                    </div>
                    <div id="saleConceptResults-${index}" class="concept-search-results" hidden></div></div></td>
                <td><input class="form-input" type="text" inputmode="decimal" autocomplete="off" aria-label="Cantidad de la línea ${index + 1}" value="${this.escapeHtml(this.inputValue(item, 'cantidad'))}" onchange="VentasModule.updateItem(${index}, 'cantidad', this.value)"></td>
                <td><input class="form-input" type="text" inputmode="decimal" autocomplete="off" aria-label="Precio unitario de la línea ${index + 1}" value="${this.escapeHtml(this.inputValue(item, 'precio_unitario'))}" onchange="VentasModule.updateItem(${index}, 'precio_unitario', this.value)"></td>
                ${this.state.mostrarDescuentos ? `<td class="sale-desc-col"><input class="form-input" type="text" inputmode="decimal" autocomplete="off" placeholder="0"
                    aria-label="Descuento de la línea ${index + 1} (en quetzales o 10%)" value="${this.escapeHtml(item.descuentoTexto || '')}"
                    ${this.state.puedeDescontar ? '' : 'disabled'} onchange="VentasModule.updateItem(${index}, 'descuento', this.value)"></td>` : ''}
                <td><strong>${Number.isFinite(subtotal) ? `${formatQ(subtotal)}` : '—'}</strong></td>
                <td><button class="btn-icon btn-delete" type="button" title="Quitar artículo" aria-label="Quitar la línea ${index + 1}" onclick="VentasModule.removeItem(${index})" ${this.state.items.length === 1 ? 'disabled' : ''}><i class="fas fa-trash" aria-hidden="true"></i></button></td>
            </tr>`;
        }).join('');
        this.updateTotalsOnly();
    },

    inputValue(item, field) {
        // Sin artículo elegido, el precio queda vacío en lugar de mostrar 0.
        if (field === 'precio_unitario' && !item.concepto_id && !item.texto?.[field]) return '';
        return item.texto?.[field] ?? item[field];
    },

    // Importes en centavos para no arrastrar errores de redondeo: bruto, descuentos y total.
    importes() {
        let bruto = 0;
        let descuentoLineas = 0;
        const lineas = this.state.items.map(item => {
            const importe = Math.round(Math.max(0, Number(item.cantidad) || 0) * Math.max(0, Number(item.precio_unitario) || 0) * 100);
            const leido = Descuento.leer(item.descuentoTexto, importe / 100);
            const descuento = leido.error ? 0 : Math.round(leido.monto * 100);
            bruto += importe;
            descuentoLineas += descuento;
            return { bruto: importe / 100, descuento: descuento / 100, error: leido.error };
        });
        const neto = bruto - descuentoLineas;
        const general = Descuento.leer(document.getElementById('saleDescuentoGeneral')?.value, neto / 100);
        const generalCent = general.error ? 0 : Math.round(general.monto * 100);
        return {
            lineas,
            bruto: bruto / 100,
            descuentoLineas: descuentoLineas / 100,
            general: generalCent / 100,
            errorGeneral: general.error,
            total: (neto - generalCent) / 100
        };
    },

    totalVenta() {
        return this.importes().total;
    },

    updateTotalsOnly() {
        const importes = this.importes();
        const total = importes.total;
        document.getElementById('saleCalculatedTotal').textContent = `${formatQ(total)}`;
        const descuentos = importes.descuentoLineas + importes.general;
        const detalle = document.getElementById('saleTotalesDetalle');
        detalle.hidden = descuentos <= 0 && !importes.errorGeneral;
        detalle.textContent = importes.errorGeneral
            || `Subtotal ${formatQ(importes.bruto)} · Descuentos −${formatQ(descuentos)}`;
        detalle.classList.toggle('form-error', Boolean(importes.errorGeneral));
        const split = document.getElementById('saleSplit');
        if (split && !split.hidden) PagoDividido.render(split, total);
    },

    async saveSale() {
        const id = document.getElementById('saleId').value;
        const importes = this.importes();
        const payload = {
            fecha: document.getElementById('saleDate').value,
            metodo_pago: document.getElementById('salePaymentMethod').value,
            observaciones: document.getElementById('saleObservations').value.trim() || null,
            items: this.state.items.map((item, index) => ({
                tipo: item.tipo,
                concepto_id: item.concepto_id,
                cantidad: Number(item.cantidad),
                precio_unitario: Number(item.precio_unitario),
                descuento: importes.lineas[index].descuento
            })),
            descuento_general: importes.general
        };
        const errorDescuento = importes.lineas.findIndex(linea => linea.error);
        if (errorDescuento >= 0) {
            this.notify(importes.lineas.length > 1 ? `Línea ${errorDescuento + 1}: ${importes.lineas[errorDescuento].error}` : importes.lineas[errorDescuento].error, 'warning');
            return;
        }
        if (importes.errorGeneral) {
            this.notify(importes.errorGeneral, 'warning');
            document.getElementById('saleDescuentoGeneral').focus();
            return;
        }
        if (this.state.receptorId) payload[`${this.state.receptorTipo}_id`] = this.state.receptorId;
        const lineError = this.findLineError(payload.items);
        if (!payload.fecha) {
            this.notify('Elige la fecha de la venta.', 'warning');
            document.getElementById('saleDate').focus();
            return;
        }
        if (lineError) {
            this.notify(lineError.message, 'warning');
            document.getElementById(lineError.focusId)?.focus();
            return;
        }
        if (payload.metodo_pago === 'credito' && !payload.cliente_id) {
            this.notify('Selecciona o crea un cliente: las ventas al crédito se cobran después en Cuentas por Cobrar.', 'warning');
            return;
        }
        if (payload.metodo_pago === 'mixto') {
            const dividido = PagoDividido.validar(document.getElementById('saleSplit'), this.totalVenta());
            if (dividido.error) {
                this.notify(dividido.error, 'warning');
                dividido.focus?.focus();
                return;
            }
            payload.pagos = dividido.pagos;
        }

        const button = document.getElementById('saveSaleBtn');
        button.disabled = true;
        try {
            await this.apiRequest(id ? `/api/ventas/${id}` : '/api/ventas', {
                method: id ? 'PUT' : 'POST',
                body: JSON.stringify(payload)
            });
            this.closeSaleModal();
            const partesEnEfectivo = (payload.pagos || []).some(pago => pago.metodo === 'efectivo');
            const destino = payload.metodo_pago === 'credito' ? 'el saldo quedó en Cuentas por Cobrar'
                : payload.metodo_pago === 'efectivo' ? 'el ingreso quedó en Caja'
                    : partesEnEfectivo ? 'la parte en efectivo quedó en Caja'
                        : 'quedó registrada como pagada';
            this.notify(`${id ? 'Venta actualizada' : 'Venta registrada'}: existencias descontadas y ${destino}.`, 'success');
            const tbody = document.querySelector('#ventasTable tbody');
            if (tbody && !this.state.ventas.length) tbody.innerHTML = '<tr><td colspan="7" class="text-center">Actualizando la lista…</td></tr>';
            await this.loadData();
        } catch (error) {
            this.notify(error.message, 'error');
            // Otra venta cambió las existencias: actualizar lo que se muestra al buscar.
            if (error.status === 409) this.loadData();
        } finally {
            button.disabled = false;
        }
    },

    findLineError(items) {
        const MAX_PRICE = 99999999.99;
        const line = (index, text) => items.length > 1
            ? `Línea ${index + 1}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`
            : text;
        for (const [index, item] of items.entries()) {
            const articulo = this.getCatalog().find(entry => entry.id === String(item.concepto_id));
            if (!item.concepto_id || !articulo) {
                return { message: line(index, 'Busca y elige un artículo de la lista.'), focusId: `saleConceptSearch-${index}` };
            }
            if (articulo.fraccion
                ? !(item.cantidad > 0) || Math.abs(Math.round(item.cantidad * 1000) - item.cantidad * 1000) > 1e-6
                : !Number.isInteger(item.cantidad) || item.cantidad <= 0) {
                return { message: line(index, articulo.fraccion
                    ? `Escribe cuánto de «${articulo.nombre}», por ejemplo 1.5 (hasta 3 decimales).`
                    : 'La cantidad debe ser un número entero mayor que 0.') };
            }
            if (item.cantidad > articulo.stock && !document.getElementById('saleId').value) {
                return { message: line(index, `Solo hay ${articulo.stock} ${articulo.fraccion ? (articulo.unidad || 'unidades') : 'unidades'} de «${articulo.nombre}». Baja la cantidad o registra una compra para tener más existencia.`) };
            }
            if (Number.isNaN(item.precio_unitario) || item.precio_unitario < 0 || item.precio_unitario > MAX_PRICE) {
                return { message: line(index, 'Escribe un precio válido, por ejemplo 25.50.') };
            }
        }
        return null;
    },

    viewSale(id) {
        const venta = this.state.ventas.find(entry => String(entry.id) === String(id));
        if (!venta) return;
        const esc = (value) => this.escapeHtml(value);
        const conDescLinea = venta.items.some(item => Number(item.descuento) > 0);
        const rows = venta.items.map(item => {
            const importe = Number(item.cantidad) * Number(item.precio_unitario) - Number(item.descuento || 0);
            return `
            <tr><td>${esc(item.concepto_nombre)}</td><td class="text-right">${esc(item.cantidad)}</td>
            <td class="text-right">${formatQ(Number(item.precio_unitario))}</td>
            ${conDescLinea ? `<td class="text-right">${Number(item.descuento) > 0 ? `−${formatQ(Number(item.descuento))}` : '—'}</td>` : ''}
            <td class="text-right">${formatQ(importe)}</td></tr>`;
        }).join('');
        const descuento = Number(venta.descuento) || 0;
        CodigosArticulosModule.showDetailsModal(`Venta ${venta.numero_venta}`, `
            <p><strong>Cliente:</strong> ${esc(venta.receptor_nombre)}</p>
            <p><strong>Fecha:</strong> ${esc(this.formatDate(venta.fecha))}${venta.hora_ticket ? ` a las ${esc(venta.hora_ticket)}` : ''}</p>
            <p><strong>Pago:</strong> ${this.paymentCell(venta)}</p>
            <div class="table-responsive"><table class="data-table" data-mobile-layout="grid">
                <thead><tr><th>Artículo</th><th class="text-right">Cantidad</th><th class="text-right">Precio</th>${conDescLinea ? '<th class="text-right">Descuento</th>' : ''}<th class="text-right">Subtotal</th></tr></thead>
                <tbody>${rows}</tbody>
            </table></div>
            ${descuento > 0 ? `<p class="text-right">Subtotal ${formatQ(Number(venta.subtotal))}${Number(venta.descuento_general) > 0 ? ` · Descuento al total −${formatQ(Number(venta.descuento_general))}` : ''} · Descuentos −${formatQ(descuento)}</p>` : ''}
            <p class="text-right"><strong>Total: ${formatQ(Number(venta.total))}</strong></p>
            ${venta.observaciones && !/^Punto de venta · /.test(venta.observaciones) ? `<p class="venta-notas"><strong>Notas:</strong> ${esc(venta.observaciones)}</p>` : ''}`);
    },

    editSale(id) {
        const venta = this.state.ventas.find(entry => String(entry.id) === String(id));
        if (venta) this.openSaleModal(venta);
    },

    async deleteSale(id) {
        if (!confirm('¿Eliminar esta venta? Se devolverán las existencias y se anulará su ingreso en caja.')) return;
        try {
            await this.apiRequest(`/api/ventas/${id}`, { method: 'DELETE' });
            await this.loadData();
            this.notify('Venta eliminada: existencias devueltas y caja ajustada.', 'success');
        } catch (error) {
            this.notify(error.message, 'error');
        }
    },

    dateValue(value) {
        const date = value instanceof Date ? value : new Date(value);
        return date.toISOString().slice(0, 10);
    },

    normalizeSearch(value = '') {
        return String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    },

    formatDate(value) {
        return value ? new Date(value).toLocaleDateString('es-GT', { timeZone: 'UTC' }) : '-';
    },

    capitalize(value = '') {
        return value.charAt(0).toUpperCase() + value.slice(1);
    },

    // Se usa también dentro de atributos (value="..."), así que escapa comillas.
    escapeHtml(value = '') {
        return String(value ?? '').replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
        }[char]));
    },

    notify(message, type) {
        showNotification(message, type);
    }
};