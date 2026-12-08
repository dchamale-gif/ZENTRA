const pool = require('../db/connection');
const { generateId } = require('../utils/helpers');
const { registrarVenta, sendError, httpError } = require('./ventasController');
const { FOTO_VERSION_COLUMN } = require('../utils/fotos');
const { RECETA_LATERAL, EXISTENCIA_VENDIBLE } = require('../utils/recetas');
const { prepararFactura, emitirFactura, facturacionActiva } = require('./felController');
const { normalizarReceptor, revisarLimiteCf } = require('../utils/fel/identificacion');
const { cantidadPermitida, mensajeCantidad } = require('../utils/inventory');

// El punto de venta cobra al momento; las ventas al crédito se registran en Ventas.
// «mixto» es el pago dividido: llega con el detalle en pagos [{ metodo, monto }].
const METODOS_COBRO = new Set(['efectivo', 'tarjeta', 'transferencia', 'mixto']);
const MAX_CANTIDAD = 999;

const userName = (user) => [user.nombre, user.apellido].filter(Boolean).join(' ') || user.email;

const CUENTA_SELECT = `
  SELECT c.id, c.nombre, c.estado, c.version, c.abierta_por_nombre, c.created_at, c.updated_at,
         ROUND(COALESCE(SUM(i.cantidad), 0)::NUMERIC, 3)::FLOAT8 AS unidades,
         COALESCE(SUM(i.descuento), 0) AS descuento,
         COALESCE(SUM(i.cantidad::NUMERIC * i.precio_unitario - i.descuento), 0) AS total
  FROM pos_cuentas c
  LEFT JOIN pos_cuenta_items i ON i.cuenta_id = c.id
`;

// Bloquea la cuenta para que nadie la cobre mientras otro usuario le agrega productos.
const lockCuentaAbierta = async (client, cuentaId) => {
  const result = await client.query('SELECT id, nombre, estado FROM pos_cuentas WHERE id = $1 FOR UPDATE', [cuentaId]);
  const cuenta = result.rows[0];
  if (!cuenta) throw httpError(404, 'La cuenta ya no existe; elige otra de la lista');
  if (cuenta.estado !== 'abierta') {
    throw httpError(409, `La cuenta «${cuenta.nombre}» ya fue ${cuenta.estado}; elige otra de la lista`);
  }
  return cuenta;
};

const touchCuenta = (client, cuentaId) => client.query(
  'UPDATE pos_cuentas SET version = version + 1, updated_at = NOW() WHERE id = $1',
  [cuentaId]
);

const getCuentaDetalle = async (db, cuentaId) => {
  const cuenta = await db.query(`${CUENTA_SELECT} WHERE c.id = $1 GROUP BY c.id`, [cuentaId]);
  if (!cuenta.rows[0]) return null;
  const items = await db.query(
    `SELECT i.id, i.articulo_id, a.nombre_articulo AS nombre, a.codigo, i.cantidad,
            a.vende_fraccion, a.unidad_medida,
            i.precio_unitario, i.descuento, i.nota, i.user_id, i.usuario_nombre, i.created_at
     FROM pos_cuenta_items i
     JOIN codigos_articulos a ON a.id = i.articulo_id
     WHERE i.cuenta_id = $1
     ORDER BY i.created_at, i.id`,
    [cuentaId]
  );
  return { ...cuenta.rows[0], items: items.rows };
};

// Ejecuta un cambio sobre una cuenta abierta y responde con la cuenta actualizada.
const withCuenta = (fallback, change) => async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const cuenta = await lockCuentaAbierta(client, req.params.id);
    const status = await change(client, cuenta, req);
    await touchCuenta(client, cuenta.id);
    const detalle = await getCuentaDetalle(client, cuenta.id);
    await client.query('COMMIT');
    res.status(status || 200).json({ success: true, cuenta: detalle });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendError(res, error, fallback);
  } finally {
    if (client) client.release();
  }
};

const getCatalogo = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, codigo, nombre_articulo AS nombre, categoria AS seccion, familia, subfamilia,
              COALESCE(precio_unitario, 0) AS precio, ${EXISTENCIA_VENDIBLE} AS stock,
              receta.insumos > 0 AS con_receta, vende_fraccion, unidad_medida, ${FOTO_VERSION_COLUMN}
       FROM codigos_articulos ${RECETA_LATERAL}
       -- Los insumos (café en grano, leche, vasos) se descuentan por receta; no se ofrecen al cobrar.
       WHERE COALESCE(activo, true) = true AND NOT es_insumo
       ORDER BY categoria NULLS LAST, familia NULLS LAST, nombre_articulo`
    );
    res.status(200).json({ success: true, articulos: result.rows });
  } catch (error) {
    sendError(res, error, 'Error obteniendo el catálogo');
  }
};

const getCuentas = async (req, res) => {
  try {
    const result = await pool.query(
      `${CUENTA_SELECT} WHERE c.estado = 'abierta' GROUP BY c.id ORDER BY c.created_at`
    );
    res.status(200).json({ success: true, cuentas: result.rows });
  } catch (error) {
    sendError(res, error, 'Error obteniendo las cuentas abiertas');
  }
};

const getCuenta = async (req, res) => {
  try {
    const cuenta = await getCuentaDetalle(pool, req.params.id);
    if (!cuenta) return res.status(404).json({ error: 'La cuenta ya no existe; elige otra de la lista' });
    res.status(200).json({ success: true, cuenta });
  } catch (error) {
    sendError(res, error, 'Error obteniendo la cuenta');
  }
};

const createCuenta = async (req, res) => {
  try {
    const nombre = String(req.body.nombre || '').trim().replace(/\s+/g, ' ');
    if (!nombre) throw httpError(400, 'Escribe un nombre para la cuenta, por ejemplo el del cliente');
    if (nombre.length > 80) throw httpError(400, 'El nombre de la cuenta admite hasta 80 caracteres');
    const result = await pool.query(
      `INSERT INTO pos_cuentas (id, nombre, abierta_por, abierta_por_nombre)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [generateId('CTA'), nombre, req.user.id, userName(req.user)]
    );
    const cuenta = await getCuentaDetalle(pool, result.rows[0].id);
    res.status(201).json({ success: true, cuenta });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Ya hay una cuenta abierta con ese nombre; ábrela desde la lista o usa otro nombre' });
    }
    sendError(res, error, 'Error abriendo la cuenta');
  }
};

// Cantidad de una línea: mayor que 0, hasta MAX_CANTIDAD; con decimales solo si el artículo
// se vende por fracción.
const leerCantidad = (valor, articulo) => {
  const cantidad = Number(valor);
  if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > MAX_CANTIDAD) {
    throw httpError(400, `La cantidad debe ser mayor que 0 y hasta ${MAX_CANTIDAD}`);
  }
  if (!cantidadPermitida(cantidad, articulo.vende_fraccion)) {
    throw httpError(400, mensajeCantidad(articulo.nombre, articulo.vende_fraccion));
  }
  return cantidad;
};

const addItem = withCuenta('Error agregando el producto', async (client, cuenta, req) => {
  const nota = String(req.body.nota || '').trim().slice(0, 120);
  const articulo = await client.query(
    `SELECT id, nombre_articulo AS nombre, vende_fraccion, COALESCE(precio_unitario, 0) AS precio
     FROM codigos_articulos WHERE id = $1 AND COALESCE(activo, true) = true`,
    [String(req.body.articulo_id || '')]
  );
  if (!articulo.rows[0]) throw httpError(400, 'El producto ya no está disponible; actualiza el catálogo');
  const cantidad = leerCantidad(req.body.cantidad ?? 1, articulo.rows[0]);

  // Si dos toques llegan a la vez, la base suma ambos sobre la misma línea.
  await client.query(
    `INSERT INTO pos_cuenta_items
     (id, cuenta_id, articulo_id, cantidad, precio_unitario, nota, user_id, usuario_nombre)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (cuenta_id, articulo_id, nota, user_id)
     DO UPDATE SET cantidad = LEAST(pos_cuenta_items.cantidad + EXCLUDED.cantidad, ${MAX_CANTIDAD}),
                   updated_at = NOW()`,
    [generateId('CTI'), cuenta.id, articulo.rows[0].id, cantidad, articulo.rows[0].precio,
      nota, req.user.id, userName(req.user)]
  );
  return 201;
});

// Suma o resta unidades a una línea (delta); en 0 la línea se quita. Con «cantidad» se
// escribe la cantidad exacta (artículos por fracción: 1.5 lb).
const changeItem = withCuenta('Error cambiando la cantidad', async (client, cuenta, req) => {
  if (req.body.cantidad !== undefined) {
    const linea = await client.query(
      `SELECT a.nombre_articulo AS nombre, a.vende_fraccion
       FROM pos_cuenta_items i JOIN codigos_articulos a ON a.id = i.articulo_id
       WHERE i.id = $1 AND i.cuenta_id = $2`,
      [req.params.itemId, cuenta.id]
    );
    if (!linea.rows[0]) throw httpError(404, 'Ese producto ya no está en la cuenta');
    const cantidad = leerCantidad(req.body.cantidad, linea.rows[0]);
    await client.query(
      `UPDATE pos_cuenta_items SET cantidad = $1::FLOAT8, descuento = LEAST(descuento, $1::NUMERIC * precio_unitario), updated_at = NOW()
       WHERE id = $2 AND cuenta_id = $3`,
      [cantidad, req.params.itemId, cuenta.id]
    );
    return;
  }
  const delta = Number(req.body.delta);
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > MAX_CANTIDAD) {
    throw httpError(400, 'Indica cuántas unidades sumar o quitar');
  }
  const result = await client.query(
    // Si bajan las unidades, el descuento no puede quedar mayor que el importe de la línea.
    `UPDATE pos_cuenta_items SET cantidad = LEAST(cantidad + $1, ${MAX_CANTIDAD}),
            descuento = LEAST(descuento, LEAST(cantidad + $1, ${MAX_CANTIDAD}) * precio_unitario),
            updated_at = NOW()
     WHERE id = $2 AND cuenta_id = $3 AND cantidad + $1 > 0
     RETURNING id`,
    [delta, req.params.itemId, cuenta.id]
  );
  if (!result.rows[0]) {
    await client.query('DELETE FROM pos_cuenta_items WHERE id = $1 AND cuenta_id = $2', [req.params.itemId, cuenta.id]);
  }
});

// Descuento de una línea en quetzales (el punto de venta convierte el porcentaje). 0 lo quita.
const descuentoItem = withCuenta('Error aplicando el descuento', async (client, cuenta, req) => {
  const descuento = Number(req.body.descuento);
  if (!Number.isFinite(descuento) || descuento < 0) throw httpError(400, 'Escribe un descuento válido, por ejemplo 10 o 10%');
  const result = await client.query(
    `UPDATE pos_cuenta_items SET descuento = $1, updated_at = NOW()
     WHERE id = $2 AND cuenta_id = $3 AND $1 <= cantidad * precio_unitario
     RETURNING id`,
    [Math.round(descuento * 100) / 100, req.params.itemId, cuenta.id]
  );
  if (!result.rows[0]) {
    const existe = await client.query('SELECT 1 FROM pos_cuenta_items WHERE id = $1 AND cuenta_id = $2', [req.params.itemId, cuenta.id]);
    throw existe.rows[0]
      ? httpError(400, 'El descuento no puede ser mayor que el importe de la línea')
      : httpError(404, 'Ese producto ya no está en la cuenta');
  }
});

const removeItem = withCuenta('Error quitando el producto', async (client, cuenta, req) => {
  await client.query('DELETE FROM pos_cuenta_items WHERE id = $1 AND cuenta_id = $2', [req.params.itemId, cuenta.id]);
});

const renameCuenta = withCuenta('Error renombrando la cuenta', async (client, cuenta, req) => {
  const nombre = String(req.body.nombre || '').trim().replace(/\s+/g, ' ');
  if (!nombre || nombre.length > 80) throw httpError(400, 'Escribe un nombre de hasta 80 caracteres');
  try {
    await client.query('UPDATE pos_cuentas SET nombre = $1 WHERE id = $2', [nombre, cuenta.id]);
  } catch (error) {
    if (error.code === '23505') throw httpError(409, 'Ya hay una cuenta abierta con ese nombre');
    throw error;
  }
});

const cobrarCuenta = async (req, res) => {
  let client;
  try {
    const metodoPago = String(req.body.metodo_pago || 'efectivo').toLowerCase();
    if (!METODOS_COBRO.has(metodoPago)) throw httpError(400, 'Elige efectivo, tarjeta, transferencia o pago dividido');
    // Los descuentos de las líneas se autorizaron al ponerlos; el descuento al total lo da quien cobra.
    const descuentoGeneral = Number(req.body.descuento_general || 0);
    if (descuentoGeneral > 0 && !(req.userPermissions || []).includes('descuentos_edit')) {
      throw httpError(403, 'No tienes permiso para dar descuentos; pide al administrador el módulo «Descuentos al vender»');
    }
    // Factura: el NIT (y la configuración, si hay FEL) se revisan antes de cobrar, para no
    // registrar la venta con datos malos. Sin facturación activa la factura queda pendiente.
    // El ticket no se envía a la SAT (2026-12-07): si el cliente la pide después, se emite desde Ventas.
    const conFactura = req.body.comprobante === 'factura';
    const receptorInput = req.body.receptor;
    const certificar = conFactura && await facturacionActiva(req.organization.felHabilitada);
    const receptor = conFactura ? normalizarReceptor(receptorInput) : null;
    if (certificar) await prepararFactura(receptorInput, req.organization.felHabilitada);

    client = await pool.connect();
    await client.query('BEGIN');
    const cuenta = await lockCuentaAbierta(client, req.params.id);
    // Las líneas de distintos usuarios se agrupan por producto y precio en la venta.
    const lineas = await client.query(
      `SELECT articulo_id, precio_unitario, ROUND(SUM(cantidad)::NUMERIC, 3)::FLOAT8 AS cantidad, SUM(descuento) AS descuento
       FROM pos_cuenta_items WHERE cuenta_id = $1
       GROUP BY articulo_id, precio_unitario ORDER BY MIN(created_at)`,
      [cuenta.id]
    );
    if (lineas.rows.length === 0) throw httpError(400, 'La cuenta está vacía; agrega productos antes de cobrar');

    const venta = await registrarVenta(client, {
      // Fecha local de la caja, igual que en Ventas.
      fecha: req.body.fecha || new Date().toISOString().slice(0, 10),
      metodo_pago: metodoPago,
      pagos: req.body.pagos,
      cliente_id: req.body.cliente_id || null,
      // Notas del comprobante (garantía, condiciones). El nombre de la cuenta queda en pos_cuentas.
      observaciones: req.body.notas,
      descuento_general: descuentoGeneral,
      items: lineas.rows.map((linea) => ({
        tipo: 'articulo',
        concepto_id: linea.articulo_id,
        cantidad: linea.cantidad,
        precio_unitario: Number(linea.precio_unitario),
        descuento: Number(linea.descuento)
      }))
    }, req.user.id, { puedeDescontar: true });
    // Antes de guardar el cobro: la SAT rechazaría la factura a CF de Q2,500 o más.
    if (certificar) revisarLimiteCf(receptor, venta.total);

    if (receptor) {
      await client.query(
        `UPDATE ventas SET factura_solicitada = true, factura_receptor_id = $2,
         factura_receptor_tipo = $3, factura_receptor_nombre = $4 WHERE id = $1`,
        [venta.id, receptor.id, receptor.tipo, receptor.nombre]
      );
    }
    await client.query(
      `UPDATE pos_cuentas SET estado = 'cobrada', venta_id = $1, closed_at = NOW(),
       version = version + 1, updated_at = NOW() WHERE id = $2`,
      [venta.id, cuenta.id]
    );
    await client.query('COMMIT');
    client.release();
    client = null;

    // La venta ya quedó cobrada; si la certificación falla, la factura queda pendiente de reintento.
    let factura = null;
    if (certificar) {
      try {
        factura = await emitirFactura(venta.id, receptorInput, req.user.id, req.organization.felHabilitada);
      } catch (error) {
        factura = { estado: 'error', error: error.expose ? error.message : 'No se pudo emitir la factura' };
      }
    }
    res.status(200).json({ success: true, venta, factura, facturaPendiente: conFactura && !certificar, receptor });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendError(res, error, 'Error cobrando la cuenta');
  } finally {
    if (client) client.release();
  }
};

const anularCuenta = async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const cuenta = await lockCuentaAbierta(client, req.params.id);
    await client.query(
      `UPDATE pos_cuentas SET estado = 'anulada', closed_at = NOW(),
       version = version + 1, updated_at = NOW() WHERE id = $1`,
      [cuenta.id]
    );
    await client.query('COMMIT');
    res.status(200).json({ success: true, message: `Cuenta «${cuenta.nombre}» anulada` });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    sendError(res, error, 'Error anulando la cuenta');
  } finally {
    if (client) client.release();
  }
};

module.exports = {
  getCatalogo,
  getCuentas,
  getCuenta,
  createCuenta,
  addItem,
  changeItem,
  removeItem,
  descuentoItem,
  renameCuenta,
  cobrarCuenta,
  anularCuenta
};
