const authPool = require('../db/authConnection');
const { enviarCorreo } = require('../utils/email');
const plantillas = require('../utils/plantillasCorreo');
// El PDF del ERP ya no se usa: se adjunta la factura emitida en la SAT (facturas_plataforma_sat).
const { nombrePeriodo, partesFecha } = require('../utils/pdfFactura');
const { leerComprobante } = require('../utils/comprobantes');
const { maquetacion } = require('../utils/pdfContrato');

// Facturas que BotEngine emite a sus clientes desde el panel de soporte. Numeración propia
// F-<año>-<correlativo>; "vencida" no se guarda: es una pendiente con la fecha de pago pasada.

const PREFIJO = 'F';
// Bloqueo de transacción para asignar correlativos sin repetir (clave fija de esta tabla).
const BLOQUEO_CORRELATIVO = 7302612;
const METODOS_PAGO = new Set(['transferencia', 'deposito', 'efectivo', 'tarjeta', 'cheque', 'otro']);
const { dinero, fechaCorta } = maquetacion;

const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

const sendError = (res, error, fallback) => {
  if (error.code === '23505') {
    return res.status(409).json({ error: 'Esa empresa ya tiene una mensualidad para ese mes; anúlala antes de crear otra' });
  }
  if (!error.expose) console.error(fallback, error);
  res.status(error.status || 500).json({ error: error.expose ? error.message : fallback });
};

// Hoy en Guatemala como 'YYYY-MM-DD'.
const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Guatemala' }).format(new Date());

const sumarDias = (fecha, dias) => {
  const date = new Date(`${fecha}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dias);
  return date.toISOString().slice(0, 10);
};

const esFecha = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

// 'YYYY-MM' → 'YYYY-MM-01', o null si no es válido.
const leerPeriodo = (value) => {
  const match = /^(\d{4})-(\d{2})$/.exec(String(value || ''));
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) return null;
  return `${match[1]}-${match[2]}-01`;
};

// Primer día del mes que está «meses» después de periodo (AAAA-MM-01).
const sumarMeses = (periodo, meses) => {
  const [anio, mes] = periodo.split('-').map(Number);
  const fecha = new Date(Date.UTC(anio, mes - 1 + meses, 1));
  return fecha.toISOString().slice(0, 10);
};

const leerItems = (items) => {
  if (!Array.isArray(items) || items.length === 0 || items.length > 20) {
    throw httpError(400, 'Agrega entre 1 y 20 conceptos a la factura');
  }
  return items.map((item) => {
    const descripcion = String(item?.descripcion || '').trim().replace(/\s+/g, ' ').slice(0, 200);
    const cantidad = Number(item?.cantidad);
    const precio = Math.round(Number(item?.precio) * 100) / 100;
    if (!descripcion) throw httpError(400, 'Cada concepto necesita una descripción');
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 10000) throw httpError(400, `La cantidad de «${descripcion}» no es válida`);
    if (!Number.isFinite(precio) || precio <= 0 || precio > 1000000) throw httpError(400, `El precio de «${descripcion}» debe ser mayor que cero`);
    return { descripcion, cantidad, precio };
  });
};

const totalDe = (items) => Math.round(items.reduce((suma, item) => suma + item.cantidad * item.precio, 0) * 100) / 100;

const FACTURA_SELECT = `
  SELECT f.*, o.nombre AS empresa_nombre, o.nit AS empresa_nit, o.email AS empresa_email,
         o.direccion AS empresa_direccion, o.forma_pago AS empresa_forma_pago,
         COALESCE(f.enlace_pago, o.enlace_pago) AS enlace_pago_efectivo,
         (f.estado = 'pendiente' AND f.fecha_vencimiento < (NOW() AT TIME ZONE 'America/Guatemala')::DATE) AS vencida,
         -- Comprobantes de transferencia que subió el cliente (sin el archivo).
         (SELECT COALESCE(json_agg(json_build_object(
                   'id', c.id, 'estado', c.estado, 'referencia', c.referencia, 'fechaPago', c.fecha_pago,
                   'nota', c.nota, 'motivoRechazo', c.motivo_rechazo, 'mime', c.mime, 'nombreArchivo', c.nombre_archivo,
                   'subidoPor', c.subido_por_nombre, 'subidoAt', c.created_at, 'revisadoAt', c.revisado_at
                 ) ORDER BY c.created_at DESC), '[]'::json)
          FROM facturas_plataforma_comprobantes c WHERE c.factura_id = f.id) AS comprobantes,
         -- Factura emitida a mano en la SAT (sin el archivo).
         (SELECT json_build_object('nombre', s.nombre_archivo, 'mime', s.mime, 'bytes', s.bytes, 'subidaAt', s.subida_at)
          FROM facturas_plataforma_sat s WHERE s.factura_id = f.id) AS factura_sat
  FROM facturas_plataforma f
  JOIN organizations o ON o.id = f.organization_id`;

const fecha = (value) => (value ? (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)) : null);

const mapFactura = (row) => ({
  id: row.id,
  numero: row.numero,
  organizationId: row.organization_id,
  empresa: row.empresa_nombre,
  empresaEmail: row.empresa_email,
  periodo: fecha(row.periodo),
  items: row.items,
  total: Number(row.total),
  fechaEmision: fecha(row.fecha_emision),
  fechaVencimiento: fecha(row.fecha_vencimiento),
  estado: row.vencida ? 'vencida' : row.estado,
  pagadaEn: fecha(row.pagada_en),
  metodoPago: row.metodo_pago,
  referenciaPago: row.referencia_pago,
  enviadaEn: row.enviada_en,
  enviadaA: row.enviada_a,
  formaPago: row.empresa_forma_pago || null,
  enlacePago: row.enlace_pago_efectivo || null,
  comprobantes: row.comprobantes || [],
  comprobantesPorRevisar: (row.comprobantes || []).filter((c) => c.estado === 'pendiente').length,
  facturaSat: row.factura_sat || null
});

const EXTENSIONES = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

// Nombre con que se descarga y se adjunta: la extensión dice el tipo (Brevo la usa).
const nombreArchivoSat = (factura, mime) =>
  `Factura-SAT-${String(factura.numero).replace(/[^\w-]+/g, '_')}.${EXTENSIONES[mime] || 'pdf'}`;

// Archivo de la factura de la SAT, o null si aún no se adjuntó.
const leerFacturaSat = async (facturaId) => {
  const { rows } = await authPool.query(
    'SELECT archivo, mime, nombre_archivo FROM facturas_plataforma_sat WHERE factura_id = $1', [facturaId]
  );
  return rows[0] || null;
};

// Cómo pagar, en el cuerpo del correo (antes iba en el PDF del ERP).
const formaDePago = (factura) => {
  const cuenta = (process.env.FACTURA_DATOS_PAGO || '').trim();
  return [
    cuenta || 'Transferencia o depósito a la cuenta que te indique tu asesor.',
    factura.enlace_pago_efectivo ? `Con tarjeta: ${factura.enlace_pago_efectivo}` : ''
  ].filter(Boolean).join(' ');
};

/**
 * Inserta una factura con el siguiente correlativo del año. client: conexión con transacción.
 */
const insertarFactura = async (client, { organizationId, items, periodo, fechaEmision, fechaVencimiento, adminId }) => {
  const anio = Number(fechaEmision.slice(0, 4));
  await client.query('SELECT pg_advisory_xact_lock($1)', [BLOQUEO_CORRELATIVO]);
  const { rows } = await client.query(
    'SELECT COALESCE(MAX(correlativo), 0) + 1 AS siguiente FROM facturas_plataforma WHERE anio = $1',
    [anio]
  );
  const correlativo = rows[0].siguiente;
  const result = await client.query(
    `INSERT INTO facturas_plataforma
     (organization_id, anio, correlativo, numero, periodo, items, total, fecha_emision, fecha_vencimiento, creada_por)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id`,
    [organizationId, anio, correlativo, `${PREFIJO}-${anio}-${String(correlativo).padStart(4, '0')}`,
      periodo, JSON.stringify(items), totalDe(items), fechaEmision, fechaVencimiento, adminId]
  );
  return result.rows[0].id;
};

const obtenerFactura = async (id) => {
  const { rows } = await authPool.query(`${FACTURA_SELECT} WHERE f.id = $1`, [id]);
  if (!rows[0]) throw httpError(404, 'Factura no encontrada');
  return rows[0];
};

// Envía el cobro al correo de la empresa (o al indicado), con la factura de la SAT si ya se
// adjuntó; si no, solo el cobro con la forma de pago. Marca la factura como enviada.
const enviarFactura = async (id, para) => {
  const factura = await obtenerFactura(id);
  if (factura.estado === 'anulada') throw httpError(409, 'La factura está anulada; no se puede enviar');
  const destino = String(para || factura.empresa_email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destino)) throw httpError(400, 'La empresa no tiene un correo válido; escribe uno');
  const sat = await leerFacturaSat(factura.id);
  const correo = plantillas.factura({
    conFacturaSat: Boolean(sat),
    formaPago: formaDePago(factura),
    nombre: factura.empresa_nombre,
    empresa: factura.empresa_nombre,
    numero: factura.numero,
    concepto: factura.items.map((item) => item.descripcion).join(' · '),
    total: dinero(Number(factura.total)),
    vence: fechaCorta(partesFecha(factura.fecha_vencimiento)),
    vencida: factura.vencida === true
  });
  await enviarCorreo({
    para: destino,
    nombre: factura.empresa_nombre,
    asunto: correo.asunto,
    html: correo.html,
    texto: correo.texto,
    adjuntos: sat ? [{ nombre: nombreArchivoSat(factura, sat.mime), contenido: sat.archivo }] : []
  });
  await authPool.query(
    'UPDATE facturas_plataforma SET enviada_en = NOW(), enviada_a = $1, updated_at = NOW() WHERE id = $2',
    [destino, id]
  );
  return { destino, recordatorio: factura.vencida === true, conFacturaSat: Boolean(sat) };
};

const NOMBRES_METODO = {
  transferencia: 'Transferencia', deposito: 'Depósito', efectivo: 'Efectivo',
  tarjeta: 'Tarjeta', cheque: 'Cheque', otro: 'Otro'
};

// Correo de agradecimiento al registrar el pago, al mismo correo al que se envió el cobro.
// Se llama ya guardado el pago: si el correo falla, el pago queda registrado y se avisa a soporte.
const agradecerPago = async (id) => {
  try {
    const factura = await obtenerFactura(id);
    const destino = String(factura.enviada_a || factura.empresa_email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destino)) {
      return { enviado: false, error: 'la empresa no tiene un correo válido' };
    }
    const sat = await leerFacturaSat(factura.id);
    const correo = plantillas.pagoRecibido({
      nombre: factura.empresa_nombre,
      empresa: factura.empresa_nombre,
      numero: factura.numero,
      concepto: factura.items.map((item) => item.descripcion).join(' · '),
      total: dinero(Number(factura.total)),
      fechaPago: factura.pagada_en ? fechaCorta(partesFecha(factura.pagada_en)) : '',
      metodo: NOMBRES_METODO[factura.metodo_pago] || '',
      referencia: factura.referencia_pago || '',
      conFacturaSat: Boolean(sat)
    });
    await enviarCorreo({
      para: destino,
      nombre: factura.empresa_nombre,
      asunto: correo.asunto,
      html: correo.html,
      texto: correo.texto,
      adjuntos: sat ? [{ nombre: nombreArchivoSat(factura, sat.mime), contenido: sat.archivo }] : []
    });
    return { enviado: true, destino };
  } catch (error) {
    if (!error.expose) console.error('Error enviando el agradecimiento de pago:', error);
    return { enviado: false, error: error.expose ? error.message : 'no se pudo enviar el correo' };
  }
};

const avisoAgradecimiento = (envio) => (envio.enviado
  ? ` Se envió el agradecimiento a ${envio.destino}.`
  : ` No se envió el agradecimiento: ${envio.error}.`);

const listarFacturas = async (req, res) => {
  try {
    const filtros = [];
    const params = [];
    if (req.query.organizationId) {
      params.push(Number(req.query.organizationId));
      filtros.push(`f.organization_id = $${params.length}`);
    }
    const estado = String(req.query.estado || '');
    if (estado === 'vencida') {
      filtros.push(`f.estado = 'pendiente' AND f.fecha_vencimiento < (NOW() AT TIME ZONE 'America/Guatemala')::DATE`);
    } else if (['pendiente', 'pagada', 'anulada'].includes(estado)) {
      params.push(estado);
      filtros.push(`f.estado = $${params.length}`);
    }
    const { rows } = await authPool.query(
      `${FACTURA_SELECT} ${filtros.length ? `WHERE ${filtros.join(' AND ')}` : ''}
       ORDER BY f.fecha_emision DESC, f.id DESC LIMIT 500`,
      params
    );
    res.json({ success: true, facturas: rows.map(mapFactura) });
  } catch (error) {
    sendError(res, error, 'Error obteniendo facturas');
  }
};

const crearFactura = async (req, res) => {
  let client;
  try {
    const organizationId = Number(req.body.organizationId);
    const items = leerItems(req.body.items);
    const fechaEmision = esFecha(req.body.fechaEmision) ? req.body.fechaEmision : hoy();
    const fechaVencimiento = esFecha(req.body.fechaVencimiento) ? req.body.fechaVencimiento : sumarDias(fechaEmision, 10);
    if (fechaVencimiento < fechaEmision) throw httpError(400, 'La fecha de pago no puede ser anterior a la de emisión');
    const periodo = req.body.periodo ? leerPeriodo(req.body.periodo) : null;
    if (req.body.periodo && !periodo) throw httpError(400, 'El mes de la mensualidad no es válido');

    client = await authPool.connect();
    await client.query('BEGIN');
    const org = await client.query('SELECT id FROM organizations WHERE id = $1', [organizationId]);
    if (!org.rows[0]) throw httpError(404, 'Empresa no encontrada');
    const id = await insertarFactura(client, {
      organizationId, items, periodo, fechaEmision, fechaVencimiento, adminId: req.platformAdmin.id
    });
    await client.query('COMMIT');
    client.release();
    client = null;

    let envio = null;
    if (req.body.enviar === true) {
      try {
        envio = { enviado: true, ...(await enviarFactura(id, req.body.para)) };
      } catch (error) {
        envio = { enviado: false, error: error.expose ? error.message : 'No se pudo enviar el correo' };
        if (!error.expose) console.error('Error enviando factura:', error);
      }
    }
    const factura = mapFactura(await obtenerFactura(id));
    res.status(201).json({
      success: true,
      factura,
      message: `Factura ${factura.numero} creada por ${dinero(factura.total)}.` + (!envio ? ''
        : envio.enviado ? ` Enviada a ${envio.destino}.` : ` No se envió: ${envio.error}.`),
      envio
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    sendError(res, error, 'Error creando la factura');
  }
};

// Crea la mensualidad del mes para cada empresa activa con cuota que aún no la tenga.
const generarMensualidades = async (req, res) => {
  let client;
  try {
    const periodo = leerPeriodo(req.body.periodo);
    if (!periodo) throw httpError(400, 'Indica el mes a facturar (AAAA-MM)');
    const diasCredito = Number(req.body.diasCredito ?? 10);
    if (!Number.isInteger(diasCredito) || diasCredito < 0 || diasCredito > 90) {
      throw httpError(400, 'Los días para pagar deben estar entre 0 y 90');
    }
    const fechaEmision = hoy();
    const fechaVencimiento = sumarDias(fechaEmision, diasCredito);

    client = await authPool.connect();
    await client.query('BEGIN');
    // Mensuales: todas las activas con cuota. Anuales: solo las que se cobran en este mes (si no
    // se eligió el mes, el del inicio de la suscripción).
    const { rows: empresas } = await client.query(
      `SELECT o.id, o.nombre, o.cuota_mensual, o.usa_erp, o.servicios, o.periodicidad FROM organizations o
       WHERE o.subscription_status = 'active' AND o.cuota_mensual > 0
         AND (o.periodicidad = 'mensual'
              OR COALESCE(o.mes_cobro_anual, EXTRACT(MONTH FROM COALESCE(o.subscription_started_at, o.created_at))::INTEGER)
                 = EXTRACT(MONTH FROM $1::DATE)::INTEGER)
         AND NOT EXISTS (SELECT 1 FROM facturas_plataforma f
                         WHERE f.organization_id = o.id AND f.periodo = $1 AND f.estado <> 'anulada')
       ORDER BY o.nombre`,
      [periodo]
    );
    const ids = [];
    for (const empresa of empresas) {
      ids.push(await insertarFactura(client, {
        organizationId: empresa.id,
        // Sin ERP, el concepto son sus servicios (bot, página web...).
        items: [{
          descripcion: `${empresa.usa_erp ? 'Licencia de uso BotEngine ERP' : (empresa.servicios || 'Servicios BotEngine')}${
            empresa.periodicidad === 'anual'
              ? ` · anual, de ${nombrePeriodo(periodo)} a ${nombrePeriodo(sumarMeses(periodo, 11))}`
              : ` · ${nombrePeriodo(periodo)}`}`,
          cantidad: 1,
          precio: Number(empresa.cuota_mensual)
        }],
        periodo,
        fechaEmision,
        fechaVencimiento,
        adminId: req.platformAdmin.id
      }));
    }
    await client.query('COMMIT');
    client.release();
    client = null;

    const fallidas = [];
    if (req.body.enviar === true) {
      for (const id of ids) {
        try {
          await enviarFactura(id);
        } catch (error) {
          const factura = await obtenerFactura(id).catch(() => null);
          fallidas.push(`${factura?.empresa_nombre || id}: ${error.expose ? error.message : 'no se pudo enviar'}`);
          if (!error.expose) console.error('Error enviando mensualidad:', error);
        }
      }
    }
    const mes = nombrePeriodo(periodo);
    res.json({
      success: true,
      creadas: ids.length,
      message: ids.length === 0
        ? `Todas las empresas activas con cobro en ${mes} ya tienen su factura.`
        : `${ids.length} ${ids.length === 1 ? 'factura creada' : 'facturas creadas'} para ${mes}.` +
          (req.body.enviar === true ? (fallidas.length ? ` No se enviaron: ${fallidas.join('; ')}.` : ' Todas se enviaron por correo.') : ''),
      fallidas
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
    sendError(res, error, 'Error generando las mensualidades');
  }
};

// La factura de la SAT que se adjuntó (ya no se genera el PDF del ERP).
const enviarArchivoSat = (res, factura, sat) => {
  res.set({
    'Content-Type': sat.mime,
    'Cache-Control': 'private, no-cache',
    'Content-Disposition': `inline; filename="${nombreArchivoSat(factura, sat.mime)}"`
  });
  res.send(sat.archivo);
};

const descargarPdf = async (req, res) => {
  try {
    const factura = await obtenerFactura(req.params.id);
    const sat = await leerFacturaSat(factura.id);
    if (!sat) throw httpError(404, 'Esta factura aún no tiene adjunta la factura de la SAT');
    enviarArchivoSat(res, factura, sat);
  } catch (error) {
    sendError(res, error, 'Error obteniendo la factura de la SAT');
  }
};

/**
 * PUT /api/platform/facturas/:id/sat { archivo (base64), nombreArchivo }
 * Adjunta (o reemplaza) la factura emitida a mano en la SAT: PDF o foto, hasta 5 MB.
 */
const adjuntarFacturaSat = async (req, res) => {
  try {
    const factura = await obtenerFactura(req.params.id);
    if (factura.estado === 'anulada') throw httpError(409, 'La factura está anulada');
    let archivo;
    try {
      archivo = leerComprobante(req.body.archivo);
    } catch (error) {
      throw httpError(400, error.message.replace('del comprobante', 'de la factura').replace('El comprobante', 'La factura'));
    }
    const nombre = String(req.body.nombreArchivo || '').trim().slice(0, 150) || null;
    await authPool.query(
      `INSERT INTO facturas_plataforma_sat (factura_id, archivo, mime, nombre_archivo, bytes, subida_por)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (factura_id) DO UPDATE
       SET archivo = EXCLUDED.archivo, mime = EXCLUDED.mime, nombre_archivo = EXCLUDED.nombre_archivo,
           bytes = EXCLUDED.bytes, subida_por = EXCLUDED.subida_por, subida_at = NOW()`,
      [factura.id, archivo.buffer, archivo.mime, nombre, archivo.buffer.length, req.platformAdmin.id]
    );
    res.json({ success: true, message: `Factura de la SAT adjunta a ${factura.numero}` });
  } catch (error) {
    sendError(res, error, 'Error adjuntando la factura de la SAT');
  }
};

/** DELETE /api/platform/facturas/:id/sat — por si se adjuntó otra por error. */
const quitarFacturaSat = async (req, res) => {
  try {
    const { rowCount } = await authPool.query('DELETE FROM facturas_plataforma_sat WHERE factura_id = $1', [Number(req.params.id)]);
    if (!rowCount) throw httpError(404, 'La factura no tiene adjunta la de la SAT');
    res.json({ success: true, message: 'Factura de la SAT quitada' });
  } catch (error) {
    sendError(res, error, 'Error quitando la factura de la SAT');
  }
};

const reenviarFactura = async (req, res) => {
  try {
    const { destino, recordatorio, conFacturaSat } = await enviarFactura(req.params.id, req.body.para);
    res.json({
      success: true,
      message: `${recordatorio ? 'Recordatorio de pago enviado' : (conFacturaSat ? 'Factura de la SAT enviada' : 'Cobro enviado (sin factura de la SAT)')} a ${destino}`
    });
  } catch (error) {
    sendError(res, error, 'Error enviando la factura');
  }
};

const registrarPago = async (req, res) => {
  try {
    const metodo = METODOS_PAGO.has(req.body.metodo) ? req.body.metodo : null;
    if (!metodo) throw httpError(400, 'Elige cómo pagó el cliente');
    const fechaPago = esFecha(req.body.fecha) ? req.body.fecha : hoy();
    const referencia = String(req.body.referencia || '').trim().slice(0, 100) || null;
    const { rows } = await authPool.query(
      `UPDATE facturas_plataforma
       SET estado = 'pagada', pagada_en = $1, metodo_pago = $2, referencia_pago = $3, updated_at = NOW()
       WHERE id = $4 AND estado = 'pendiente'
       RETURNING numero`,
      [fechaPago, metodo, referencia, req.params.id]
    );
    if (!rows[0]) throw httpError(409, 'La factura no existe o ya no está pendiente');
    const agradecimiento = await agradecerPago(req.params.id);
    res.json({ success: true, agradecimiento, message: `Pago de ${rows[0].numero} registrado.${avisoAgradecimiento(agradecimiento)}` });
  } catch (error) {
    sendError(res, error, 'Error registrando el pago');
  }
};

const anularFactura = async (req, res) => {
  try {
    const { rows } = await authPool.query(
      `UPDATE facturas_plataforma SET estado = 'anulada', updated_at = NOW()
       WHERE id = $1 AND estado = 'pendiente' RETURNING numero`,
      [req.params.id]
    );
    if (!rows[0]) throw httpError(409, 'Solo se anulan facturas pendientes');
    res.json({ success: true, message: `Factura ${rows[0].numero} anulada` });
  } catch (error) {
    sendError(res, error, 'Error anulando la factura');
  }
};

/** GET /api/platform/comprobantes/:id/archivo — la foto o el PDF que subió el cliente. */
const verComprobante = async (req, res) => {
  try {
    const { rows } = await authPool.query('SELECT mime, archivo FROM facturas_plataforma_comprobantes WHERE id = $1', [req.params.id]);
    if (!rows[0]) throw httpError(404, 'Comprobante no encontrado');
    res.set({ 'Content-Type': rows[0].mime, 'Cache-Control': 'private, no-cache', 'Content-Disposition': 'inline' });
    res.send(rows[0].archivo);
  } catch (error) {
    sendError(res, error, 'Error obteniendo el comprobante');
  }
};

/**
 * POST /api/platform/comprobantes/:id/aceptar { fecha? }
 * El dinero llegó: el comprobante queda aceptado y su factura pagada por transferencia.
 */
const aceptarComprobante = async (req, res) => {
  let client;
  try {
    client = await authPool.connect();
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT c.id, c.factura_id, c.referencia, c.fecha_pago, c.estado, f.numero, f.estado AS factura_estado
       FROM facturas_plataforma_comprobantes c JOIN facturas_plataforma f ON f.id = c.factura_id
       WHERE c.id = $1 FOR UPDATE OF c, f`,
      [req.params.id]
    );
    const comprobante = rows[0];
    if (!comprobante) throw httpError(404, 'Comprobante no encontrado');
    if (comprobante.estado !== 'pendiente') throw httpError(409, `Este comprobante ya está ${comprobante.estado}`);
    if (comprobante.factura_estado !== 'pendiente') throw httpError(409, `La factura ${comprobante.numero} ya no está pendiente`);
    const fechaPago = esFecha(req.body.fecha) ? req.body.fecha : (fecha(comprobante.fecha_pago) || hoy());
    await client.query(
      `UPDATE facturas_plataforma_comprobantes SET estado = 'aceptado', revisado_por = $2, revisado_at = NOW() WHERE id = $1`,
      [comprobante.id, req.platformAdmin.id]
    );
    await client.query(
      `UPDATE facturas_plataforma
       SET estado = 'pagada', pagada_en = $2, metodo_pago = 'transferencia', referencia_pago = $3, updated_at = NOW()
       WHERE id = $1`,
      [comprobante.factura_id, fechaPago, comprobante.referencia || `Comprobante ${comprobante.id}`]
    );
    await client.query('COMMIT');
    client.release();
    client = null;
    const agradecimiento = await agradecerPago(comprobante.factura_id);
    res.json({
      success: true,
      agradecimiento,
      message: `Comprobante aceptado: la factura ${comprobante.numero} quedó pagada.${avisoAgradecimiento(agradecimiento)}`
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    sendError(res, error, 'Error aceptando el comprobante');
  } finally {
    if (client) client.release();
  }
};

/** POST /api/platform/comprobantes/:id/rechazar { motivo } — el cliente ve el motivo y sube otro. */
const rechazarComprobante = async (req, res) => {
  try {
    const motivo = String(req.body.motivo || '').trim().slice(0, 500);
    if (!motivo) throw httpError(400, 'Escribe por qué se rechaza, por ejemplo «no aparece en la cuenta»');
    const { rows } = await authPool.query(
      `UPDATE facturas_plataforma_comprobantes
       SET estado = 'rechazado', motivo_rechazo = $2, revisado_por = $3, revisado_at = NOW()
       WHERE id = $1 AND estado = 'pendiente' RETURNING id`,
      [req.params.id, motivo, req.platformAdmin.id]
    );
    if (!rows[0]) throw httpError(409, 'El comprobante no existe o ya se revisó');
    res.json({ success: true, message: 'Comprobante rechazado; el cliente verá el motivo y podrá subir otro' });
  } catch (error) {
    sendError(res, error, 'Error rechazando el comprobante');
  }
};

// Indicadores de la cartera para el inicio del panel.
const resumen = async (req, res) => {
  try {
    const { rows } = await authPool.query(
      `SELECT
         (SELECT COUNT(*) FROM organizations WHERE subscription_status = 'active' AND usa_erp)::INTEGER AS activas,
         (SELECT COUNT(*) FROM organizations WHERE subscription_status = 'active' AND NOT usa_erp)::INTEGER AS sin_erp,
         (SELECT COUNT(*) FROM organizations WHERE subscription_status = 'trial' AND trial_ends_at > NOW())::INTEGER AS en_prueba,
         (SELECT COUNT(*) FROM organizations
          WHERE subscription_status IN ('trial', 'active') AND usa_erp
            AND COALESCE(subscription_ends_at, trial_ends_at) BETWEEN NOW() AND NOW() + INTERVAL '15 days')::INTEGER AS por_vencer,
         (SELECT COUNT(*) FROM organizations WHERE subscription_status = 'suspended')::INTEGER AS suspendidas,
         -- Las anuales cuentan su doceava parte.
         (SELECT COALESCE(SUM(CASE WHEN periodicidad = 'anual' THEN cuota_mensual / 12 ELSE cuota_mensual END), 0)
          FROM organizations WHERE subscription_status = 'active') AS ingreso_mensual,
         (SELECT COUNT(*) FROM facturas_plataforma_comprobantes WHERE estado = 'pendiente')::INTEGER AS comprobantes_por_revisar,
         (SELECT COUNT(*) FROM organizations WHERE subscription_status = 'active' AND COALESCE(cuota_mensual, 0) = 0)::INTEGER AS activas_sin_cuota,
         COALESCE(SUM(total) FILTER (WHERE estado = 'pendiente'), 0) AS pendiente,
         (COUNT(*) FILTER (WHERE estado = 'pendiente'))::INTEGER AS facturas_pendientes,
         COALESCE(SUM(total) FILTER (WHERE estado = 'pendiente' AND fecha_vencimiento < (NOW() AT TIME ZONE 'America/Guatemala')::DATE), 0) AS vencido,
         (COUNT(*) FILTER (WHERE estado = 'pendiente' AND fecha_vencimiento < (NOW() AT TIME ZONE 'America/Guatemala')::DATE))::INTEGER AS facturas_vencidas,
         COALESCE(SUM(total) FILTER (WHERE estado = 'pagada'
           AND date_trunc('month', pagada_en) = date_trunc('month', (NOW() AT TIME ZONE 'America/Guatemala')::DATE)), 0) AS cobrado_mes
       FROM facturas_plataforma`
    );
    const r = rows[0];
    res.json({
      success: true,
      resumen: {
        activas: r.activas,
        enPrueba: r.en_prueba,
        porVencer: r.por_vencer,
        suspendidas: r.suspendidas,
        ingresoMensual: Number(r.ingreso_mensual),
        activasSinCuota: r.activas_sin_cuota,
        sinErp: r.sin_erp,
        pendiente: Number(r.pendiente),
        facturasPendientes: r.facturas_pendientes,
        vencido: Number(r.vencido),
        facturasVencidas: r.facturas_vencidas,
        cobradoMes: Number(r.cobrado_mes),
        comprobantesPorRevisar: r.comprobantes_por_revisar
      }
    });
  } catch (error) {
    sendError(res, error, 'Error obteniendo el resumen');
  }
};

module.exports = {
  listarFacturas,
  crearFactura,
  generarMensualidades,
  descargarPdf,
  adjuntarFacturaSat,
  quitarFacturaSat,
  leerFacturaSat,
  enviarArchivoSat,
  reenviarFactura,
  registrarPago,
  anularFactura,
  resumen,
  verComprobante,
  aceptarComprobante,
  rechazarComprobante,
  mapFactura,
  FACTURA_SELECT
};
