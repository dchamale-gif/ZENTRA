// ============================================
// CONTROLADOR DE CUENTAS POR COBRAR
// ============================================

const db = require('../db/connection');
const { generateId } = require('../utils/helpers');
const { registrarMovimientoCaja } = require('../utils/cajaLedger');

class ReceivablesController {
    /**
     * Obtener cuentas por cobrar
     */
    async getReceivables(req, res) {
        try {
            const { status } = req.query;
            
            let query = `
                SELECT 
                    v.id,
                    v.numero_venta,
                    v.cliente_id,
                    cl.nombre as cliente_nombre,
                    cl.telefono,
                    v.total,
                    COALESCE(SUM(pa.monto), 0) as pagado,
                    v.total - COALESCE(SUM(pa.monto), 0) as pendiente,
                    v.fecha,
                    v.estado,
                    MAX(pa.fecha) as ultima_transaccion
                FROM ventas v
                LEFT JOIN clientes cl ON v.cliente_id = cl.id
                LEFT JOIN pagos_factura pa ON v.id = pa.venta_id
                WHERE COALESCE(v.estado, 'completada') <> 'anulada'
            `;

            const params = [];

            if (status === 'atrasada') {
                query += ` AND v.fecha < CURRENT_DATE - INTERVAL '30 days'`;
            } else if (status === 'vencida') {
                query += ` AND v.fecha < CURRENT_DATE - INTERVAL '60 days'`;
            }

            query += ` GROUP BY v.id, v.numero_venta, v.cliente_id, cl.nombre, cl.telefono, v.total, v.fecha, v.estado
                       HAVING v.total > COALESCE(SUM(pa.monto), 0)
                       ORDER BY v.fecha DESC
                       LIMIT 500`;

            const result = await db.query(query, params);
            
            res.json({
                success: true,
                data: result.rows.map(cuenta => ({
                    id: cuenta.id,
                    numeroVenta: cuenta.numero_venta,
                    clienteId: cuenta.cliente_id,
                    clienteNombre: cuenta.cliente_nombre,
                    telefonoCliente: cuenta.telefono,
                    total: parseFloat(cuenta.total),
                    pagado: parseFloat(cuenta.pagado),
                    pendiente: parseFloat(cuenta.pendiente),
                    fecha: cuenta.fecha,
                    estado: cuenta.estado,
                    diasVencido: Math.floor((new Date() - new Date(cuenta.fecha)) / (1000 * 60 * 60 * 24))
                }))
            });
        } catch (error) {
            console.error('Error en getReceivables:', error);
            res.status(500).json({
                success: false,
                message: 'Error al obtener cuentas por cobrar',
                error: error.message
            });
        }
    }

    /**
     * Obtener resumen de cuentas por cobrar
     */
    async getReceivablesSummary(req, res) {
        try {
            const query = `
                SELECT
                    COUNT(*) as cantidad_facturas,
                    COALESCE(SUM(t.total), 0) as total_facturas,
                    COALESCE(SUM(t.pagado), 0) as total_pagado,
                    COALESCE(SUM(t.total - t.pagado), 0) as total_pendiente,
                    COUNT(CASE WHEN t.fecha < CURRENT_DATE - INTERVAL '30 days' THEN 1 END) as facturas_atrasadas
                FROM (
                    SELECT v.id, v.total, v.fecha, COALESCE(SUM(pa.monto), 0) as pagado
                    FROM ventas v
                    LEFT JOIN pagos_factura pa ON v.id = pa.venta_id
                    WHERE COALESCE(v.estado, 'completada') <> 'anulada'
                    GROUP BY v.id, v.total, v.fecha
                    HAVING v.total > COALESCE(SUM(pa.monto), 0)
                ) t
            `;

            const result = await db.query(query);
            const row = result.rows[0];

            res.json({
                success: true,
                data: {
                    cantidadFacturas: parseInt(row.cantidad_facturas) || 0,
                    totalFacturas: parseFloat(row.total_facturas) || 0,
                    totalPagado: parseFloat(row.total_pagado) || 0,
                    totalPendiente: parseFloat(row.total_pendiente) || 0,
                    facturasAtrasadas: parseInt(row.facturas_atrasadas) || 0
                }
            });
        } catch (error) {
            console.error('Error en getReceivablesSummary:', error);
            res.status(500).json({
                success: false,
                message: 'Error al obtener resumen de cuentas por cobrar',
                error: error.message
            });
        }
    }

    /**
     * Estado de cuenta de un cliente: cargos (ventas) y abonos (pagos) con saldo acumulado
     */
    async getClientStatement(req, res) {
        try {
            const { cliente_id } = req.params;
            const { from, to } = req.query;

            const cliente = await db.query(
                'SELECT id, nombre, nit, telefono, email FROM clientes WHERE id = $1',
                [cliente_id]
            );
            if (cliente.rows.length === 0) {
                return res.status(404).json({ success: false, message: 'Cliente no encontrado' });
            }

            const movimientos = await db.query(
                `SELECT * FROM (
                    SELECT v.fecha, v.created_at, 'Cargo' AS tipo,
                           'Factura ' || v.numero_venta AS descripcion, v.total::float AS monto
                    FROM ventas v
                    WHERE v.cliente_id = $1 AND v.estado <> 'anulada'
                    UNION ALL
                    SELECT p.fecha, p.created_at, 'Abono',
                           'Pago factura ' || v.numero_venta, p.monto::float
                    FROM pagos_factura p
                    JOIN ventas v ON v.id = p.venta_id
                    WHERE v.cliente_id = $1 AND v.estado <> 'anulada'
                 ) m
                 ORDER BY fecha, created_at`,
                [cliente_id]
            );

            let saldo = 0;
            let saldoInicial = 0;
            const lines = [];
            for (const m of movimientos.rows) {
                const fecha = new Date(m.fecha).toISOString().slice(0, 10);
                saldo += m.tipo === 'Cargo' ? m.monto : -m.monto;
                if (from && fecha < from) {
                    saldoInicial = saldo;
                    continue;
                }
                if (to && fecha > to) continue;
                lines.push({ fecha, descripcion: m.descripcion, tipo: m.tipo, monto: m.monto, saldo });
            }

            res.json({
                success: true,
                data: {
                    cliente: cliente.rows[0],
                    saldoInicial,
                    saldoFinal: lines.length ? lines[lines.length - 1].saldo : saldoInicial,
                    movimientos: lines
                }
            });
        } catch (error) {
            console.error('Error en getClientStatement:', error);
            res.status(500).json({ success: false, message: 'Error al obtener estado de cuenta' });
        }
    }

    /**
     * Obtener movimientos de una cuenta por cobrar
     */
    async getReceivableMovements(req, res) {
        try {
            const { venta_id } = req.params;
            
            const query = `
                SELECT 
                    id,
                    venta_id,
                    monto,
                    fecha,
                    metodo_pago,
                    observaciones
                FROM pagos_factura
                WHERE venta_id = $1
                ORDER BY fecha DESC
            `;

            const result = await db.query(query, [venta_id]);
            
            res.json({
                success: true,
                data: result.rows.map(pago => ({
                    id: pago.id,
                    ventaId: pago.venta_id,
                    monto: parseFloat(pago.monto),
                    fecha: pago.fecha,
                    metodoPago: pago.metodo_pago,
                    observaciones: pago.observaciones
                }))
            });
        } catch (error) {
            console.error('Error en getReceivableMovements:', error);
            res.status(500).json({
                success: false,
                message: 'Error al obtener movimientos de cuenta',
                error: error.message
            });
        }
    }

    /**
     * Registrar pago de cuenta por cobrar
     */
    async recordPayment(req, res) {
        const venta_id = req.params.venta_id || req.body.venta_id;
        const { observaciones } = req.body;
        const metodoPago = req.body.metodo_pago || 'efectivo';
        const monto = Number(req.body.monto);
        if (!(monto > 0)) {
            return res.status(400).json({ success: false, message: 'El monto debe ser mayor a cero' });
        }

        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const venta = await client.query(
                `SELECT v.id, v.numero_venta, v.cliente_id, v.estado,
                        v.total - COALESCE((SELECT SUM(monto) FROM pagos_factura WHERE venta_id = v.id), 0) AS pendiente
                 FROM ventas v WHERE v.id = $1 FOR UPDATE`,
                [venta_id]
            );
            if (venta.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.status(404).json({ success: false, message: 'Factura no encontrada' });
            }

            if (venta.rows[0].estado === 'anulada') {
                await client.query('ROLLBACK');
                return res.status(409).json({ success: false, message: `La venta ${venta.rows[0].numero_venta} está anulada; no recibe pagos` });
            }
            const { numero_venta: numeroVenta, cliente_id: clienteId } = venta.rows[0];
            const pendiente = parseFloat(venta.rows[0].pendiente);
            if (monto > pendiente + 0.005) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    message: `El pago excede el saldo pendiente (${pendiente.toFixed(2)})`
                });
            }

            const result = await client.query(
                `INSERT INTO pagos_factura (id, venta_id, monto, fecha, metodo_pago, observaciones, usuario_id, origen)
                 VALUES ($1, $2, $3, CURRENT_DATE, $4, $5, $6, 'abono')
                 RETURNING *`,
                [generateId('PAG'), venta_id, monto, metodoPago, observaciones || null, req.user.id]
            );

            // Los cobros en efectivo entran a la caja.
            if (metodoPago === 'efectivo') {
                await registrarMovimientoCaja(client, {
                    direccion: 'entrada',
                    tipoMovimiento: 'Ingreso por Cobro',
                    monto,
                    descripcion: `Abono a la venta ${numeroVenta}`,
                    fecha: new Date().toISOString().slice(0, 10),
                    clienteId,
                    referencia: numeroVenta,
                    userId: req.user.id
                });
            }
            await client.query('COMMIT');

            res.status(201).json({
                success: true,
                message: metodoPago === 'efectivo' ? 'Pago registrado y sumado a la caja' : 'Pago registrado exitosamente',
                data: result.rows[0]
            });
        } catch (error) {
            await client.query('ROLLBACK');
            console.error('Error en recordPayment:', error);
            res.status(500).json({
                success: false,
                message: 'Error al registrar pago',
                error: error.message
            });
        } finally {
            client.release();
        }
    }
}

module.exports = new ReceivablesController();
