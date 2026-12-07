const pool = require('../db/connection');
const { getTenantId } = require('../db/tenantContext');
const { generateId } = require('../utils/helpers');
const { encrypt, decrypt } = require('../utils/secretBox');
const { generarFactura, generarAnulacion, FRASES_POR_DEFECTO, unidadSat } = require('../utils/fel/dte');
const { nitValido, normalizarId, normalizarReceptor, revisarLimiteCf } = require('../utils/fel/identificacion');
const { CATALOGO, obtenerConector, pdfDelCertificador } = require('../utils/fel/certificadores');
const { leerFactura } = require('../utils/fel/lectura');

// Facturación electrónica (FEL). Cada empresa configura su emisor, su régimen de IVA y su
// certificador. En el punto de venta, con facturación activa, el ticket se certifica a consumidor
// final y la factura con el NIT que se escribe.
const TIPO = 'fel';
const AFILIACIONES = new Set(['GEN', 'PEQ']);
const AMBIENTES = new Set(['pruebas', 'produccion']);
// El logo se guarda achicado por el navegador (ancho del ticket); unos 300 KB como máximo.
const LOGO_MAXIMO = 400000;

const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

const sendError = (res, error, fallback) => {
  if (error.expose || (error.status && error.status < 500)) {
    return res.status(error.status || 400).json({ error: error.message });
  }
  console.error(fallback, error);
  res.status(500).json({ error: fallback });
};

const NO_HABILITADA = 'La facturación electrónica no está habilitada para tu empresa; pide a soporte que la active';

// Soporte habilita FEL por empresa (organizations.fel_habilitada, viene en req.organization).
const requireHabilitada = (req, res, next) => {
  if (req.organization?.felHabilitada) return next();
  res.status(403).json({ error: NO_HABILITADA, code: 'FEL_DISABLED' });
};

const text = (value, max) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

const loadConfig = async (db = pool) => {
  const result = await db.query(
    'SELECT activa, config, secreto FROM integraciones WHERE tipo = $1', [TIPO]
  );
  return result.rows[0] || null;
};

const credencialesDe = (row) => {
  if (!row?.secreto) return {};
  try {
    return JSON.parse(decrypt(row.secreto, getTenantId()));
  } catch (error) {
    if (error.status) throw error;
    throw httpError(400, 'Las credenciales del certificador ya no se pueden leer; escríbelas de nuevo en Configuración → Facturación');
  }
};

// Resumen que necesitan el punto de venta y Ventas para ofrecer «Factura».
const estadoPublico = (row) => ({
  activa: Boolean(row?.activa),
  comprobantePorDefecto: row?.config?.comprobantePorDefecto === 'factura' ? 'factura' : 'ticket',
  afiliacionIVA: row?.config?.emisor?.afiliacionIVA || null,
  certificador: row?.config?.certificador || null,
  ambiente: row?.config?.ambiente || null,
  // Datos que se imprimen en el ticket de una factura.
  emisor: row?.config?.emisor ? {
    nit: row.config.emisor.nit,
    nombre: row.config.emisor.nombre,
    nombreComercial: row.config.emisor.nombreComercial,
    direccion: [row.config.emisor.direccion?.direccion, row.config.emisor.direccion?.municipio, row.config.emisor.direccion?.departamento]
      .filter(Boolean).join(', ')
  } : null
});

const normalizeConfig = (body) => {
  const emisor = body.emisor || {};
  const direccion = emisor.direccion || {};
  const config = {
    certificador: text(body.certificador, 30),
    ambiente: text(body.ambiente, 12) || 'pruebas',
    comprobantePorDefecto: body.comprobantePorDefecto === 'factura' ? 'factura' : 'ticket',
    emisor: {
      nit: text(emisor.nit, 13).toUpperCase().replace(/-/g, ''),
      nombre: text(emisor.nombre, 400),
      nombreComercial: text(emisor.nombreComercial, 255),
      codigoEstablecimiento: Number(emisor.codigoEstablecimiento) || 1,
      afiliacionIVA: text(emisor.afiliacionIVA, 3).toUpperCase(),
      correo: text(emisor.correo, 120) || null,
      direccion: {
        direccion: text(direccion.direccion, 200),
        codigoPostal: text(direccion.codigoPostal, 10) || '01001',
        municipio: text(direccion.municipio, 100),
        departamento: text(direccion.departamento, 100),
        pais: 'GT'
      },
      frases: Array.isArray(emisor.frases) ? emisor.frases.slice(0, 10).map((frase) => ({
        tipo: Number(frase.tipo), escenario: Number(frase.escenario)
      })) : null
    },
    // Cómo se imprime la factura en esta empresa. El logo se agrega en saveConfig.
    impresion: {
      // 'ticket': ticket de 80 mm con los datos certificados; 'certificador': PDF del certificador.
      formatoFactura: body.impresion?.formatoFactura === 'ticket' ? 'ticket' : 'certificador',
      // Nombre de la sucursal que se imprime como «Emisor» (por ejemplo, Metro Norte).
      sucursal: text(body.impresion?.sucursal, 60) || null
    }
  };
  const e = config.emisor;
  if (!CATALOGO.some((entry) => entry.id === config.certificador)) throw httpError(400, 'Elige un certificador');
  if (!AMBIENTES.has(config.ambiente)) throw httpError(400, 'El ambiente debe ser pruebas o producción');
  if (!nitValido(e.nit)) throw httpError(400, 'El NIT del emisor no es válido: revisa el dígito verificador');
  if (!e.nombre) throw httpError(400, 'Escribe el nombre o razón social del emisor, como aparece en el RTU');
  if (!e.nombreComercial) throw httpError(400, 'Escribe el nombre comercial del establecimiento');
  if (!Number.isInteger(e.codigoEstablecimiento) || e.codigoEstablecimiento < 1 || e.codigoEstablecimiento > 9999) {
    throw httpError(400, 'El código de establecimiento debe ser un número entre 1 y 9999 (lo ves en tu RTU)');
  }
  if (!AFILIACIONES.has(e.afiliacionIVA)) throw httpError(400, 'Elige el régimen de IVA: general o pequeño contribuyente');
  if (e.correo && !/^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(e.correo)) throw httpError(400, 'El correo del emisor no es válido');
  if (!e.direccion.direccion || !e.direccion.municipio || !e.direccion.departamento) {
    throw httpError(400, 'Completa la dirección del establecimiento: dirección, municipio y departamento');
  }
  if (!/^\d{5}$/.test(e.direccion.codigoPostal)) throw httpError(400, 'El código postal debe tener 5 dígitos');
  if (e.frases && !e.frases.every((f) => Number.isInteger(f.tipo) && f.tipo >= 1 && f.tipo <= 12
      && Number.isInteger(f.escenario) && f.escenario >= 1 && f.escenario <= 99)) {
    throw httpError(400, 'Las frases deben indicar tipo (1-12) y escenario (1-99)');
  }
  if (e.frases?.some((f) => f.tipo === 9 && f.escenario === 22)) {
    throw httpError(400, 'La frase 9-22 es solo para notas de crédito; quítala de las frases de la factura');
  }
  if (!e.frases?.length) e.frases = null;
  return config;
};

const getConfig = async (req, res) => {
  try {
    const row = await loadConfig();
    const credenciales = row ? credencialesDe(row) : {};
    res.status(200).json({
      success: true,
      fel: {
        configurada: Boolean(row),
        ...estadoPublico(row),
        config: row?.config || null,
        // Solo se dice qué credenciales hay guardadas, nunca su valor.
        credencialesGuardadas: Object.keys(credenciales).filter((key) => credenciales[key]),
        catalogo: CATALOGO,
        frasesPorDefecto: FRASES_POR_DEFECTO,
        habilitada: Boolean(process.env.INTEGRATIONS_KEY && process.env.INTEGRATIONS_KEY.length >= 32)
      }
    });
  } catch (error) {
    sendError(res, error, 'Error obteniendo la configuración de facturación');
  }
};

const saveConfig = async (req, res) => {
  try {
    const config = normalizeConfig(req.body);
    const row = await loadConfig();
    const campos = CATALOGO.find((entry) => entry.id === config.certificador).campos;
    const anteriores = row?.config?.certificador === config.certificador ? credencialesDe(row) : {};
    const credenciales = {};
    for (const campo of campos) {
      const nuevo = String(req.body.credenciales?.[campo.id] ?? '').trim();
      credenciales[campo.id] = nuevo || anteriores[campo.id] || '';
    }
    const secreto = campos.length ? encrypt(JSON.stringify(credenciales), getTenantId()) : null;
    // Logo: undefined = se conserva el guardado; null = se quita; texto = imagen nueva.
    const logo = req.body.impresion?.logo;
    if (logo === undefined) {
      config.impresion.logo = row?.config?.impresion?.logo || null;
    } else if (logo === null || logo === '') {
      config.impresion.logo = null;
    } else {
      if (typeof logo !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo)) {
        throw httpError(400, 'El logo debe ser una imagen PNG o JPG');
      }
      if (logo.length > LOGO_MAXIMO) throw httpError(400, 'El logo es demasiado grande; usa una imagen más pequeña');
      config.impresion.logo = logo;
    }
    await pool.query(
      `INSERT INTO integraciones (tipo, activa, config, secreto, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (organization_id, tipo) DO UPDATE
       SET activa = EXCLUDED.activa, config = EXCLUDED.config, secreto = EXCLUDED.secreto, updated_at = NOW()`,
      [TIPO, req.body.activa !== false, config, secreto]
    );
    await getConfig(req, res);
  } catch (error) {
    sendError(res, error, 'Error guardando la configuración de facturación');
  }
};

const getEstado = async (req, res) => {
  try {
    const estado = req.organization?.felHabilitada ? estadoPublico(await loadConfig()) : estadoPublico(null);
    res.status(200).json({ success: true, fel: { ...estado, habilitadaPorSoporte: Boolean(req.organization?.felHabilitada) } });
  } catch (error) {
    sendError(res, error, 'Error obteniendo el estado de facturación');
  }
};

// Revisa antes de cobrar que la factura se podrá emitir (configuración y receptor).
const prepararFactura = async (receptorInput, felHabilitada) => {
  if (!felHabilitada) throw httpError(403, NO_HABILITADA);
  const row = await loadConfig();
  if (!row?.activa) throw httpError(400, 'La facturación electrónica no está activa; configúrala en Configuración → Facturación');
  obtenerConector(row.config.certificador);
  return { row, receptor: normalizarReceptor(receptorInput) };
};

// ¿Se puede certificar ahora? Si no, la venta guarda los datos del cliente y la factura queda pendiente.
const facturacionActiva = async (felHabilitada) => {
  if (!felHabilitada) return false;
  const row = await loadConfig();
  return Boolean(row?.activa);
};

const DOCUMENTO_PUBLICO = `id, venta_id, tipo_dte, estado, certificador, ambiente, receptor_id, receptor_tipo,
  receptor_nombre, total, fecha_emision, uuid, serie, numero, fecha_certificacion, error,
  anulacion_motivo, anulado_at, created_at`;

/**
 * Emite y certifica la factura de una venta ya registrada. Si el certificador la rechaza o no
 * responde, la venta queda igual y el documento queda con estado «error» para reintentar.
 */
const emitirFactura = async (ventaId, receptorInput, userId, felHabilitada) => {
  const { row, receptor } = await prepararFactura(receptorInput, felHabilitada);
  const { config } = row;

  // La dirección del cliente (si la venta tiene uno) va en el XML; si no, «Ciudad».
  const venta = await pool.query(
    `SELECT v.id, v.total, v.estado, v.observaciones, c.direccion AS cliente_direccion
     FROM ventas v LEFT JOIN clientes c ON c.id = v.cliente_id WHERE v.id = $1`,
    [ventaId]
  );
  if (!venta.rows[0]) throw httpError(404, 'Venta no encontrada');
  if (venta.rows[0].estado === 'anulada') throw httpError(409, 'La venta está anulada; no se puede facturar');
  revisarLimiteCf(receptor, venta.rows[0].total);
  const lineas = await pool.query(
    `SELECT vi.cantidad, vi.precio_unitario, COALESCE(a.nombre_articulo, m.nombre, 'Producto') AS descripcion,
            -- Descuento de la línea más su parte del descuento al total.
            COALESCE(vi.descuento, 0) + COALESCE(vi.descuento_general, 0) AS descuento,
            CASE WHEN lower(COALESCE(a.tipo, '')) LIKE 'servicio%' THEN 'S' ELSE 'B' END AS bien_o_servicio,
            COALESCE(a.vende_fraccion, false) AS vende_fraccion, a.unidad_medida
     FROM venta_items vi
     LEFT JOIN codigos_articulos a ON a.id = vi.articulo_id
     LEFT JOIN medicinas m ON m.id = vi.medicina_id
     WHERE vi.venta_id = $1 ORDER BY vi.created_at, vi.id`,
    [ventaId]
  );
  const fechaEmision = new Date();
  // Ventas antiguas del punto de venta guardaban ahí el nombre de la cuenta: eso no es una nota.
  const notas = /^Punto de venta · /.test(venta.rows[0].observaciones || '') ? null : venta.rows[0].observaciones;
  const { xml, tipo, granTotal } = generarFactura({
    emisor: { ...config.emisor },
    // DireccionReceptor: la del cliente o «Ciudad» (municipio y departamento Guatemala, GT).
    receptor: { ...receptor, direccion: { direccion: String(venta.rows[0].cliente_direccion || '').trim().slice(0, 200) || 'Ciudad' } },
    notas,
    fechaEmision,
    items: lineas.rows.map((linea) => ({
      cantidad: Number(linea.cantidad),
      precioUnitario: Number(linea.precio_unitario),
      descuento: Number(linea.descuento),
      descripcion: linea.descripcion,
      // Por fracción: la unidad del artículo (libra → LB); el resto, por unidad (UNI).
      unidad: linea.vende_fraccion ? unidadSat(linea.unidad_medida) : 'UNI',
      bienOServicio: linea.bien_o_servicio
    }))
  });

  // Reservar la venta: el índice único impide dos facturas vigentes a la vez.
  const id = generateId('FEL');
  try {
    await pool.query(
      `INSERT INTO fel_documentos
       (id, venta_id, tipo_dte, estado, certificador, ambiente, receptor_id, receptor_tipo,
        receptor_nombre, total, fecha_emision, xml_enviado, user_id)
       VALUES ($1, $2, $3, 'pendiente', $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, ventaId, tipo, config.certificador, config.ambiente, receptor.id, receptor.tipo,
        receptor.nombre, granTotal, fechaEmision, xml, userId]
    );
  } catch (error) {
    if (error.code === '23505') throw httpError(409, 'Esta venta ya tiene una factura vigente o en proceso');
    throw error;
  }

  try {
    const conector = obtenerConector(config.certificador);
    const resultado = await conector.certificar({
      xml, emisor: config.emisor, credenciales: credencialesDe(row), ambiente: config.ambiente, referencia: id
    });
    await pool.query(
      `UPDATE fel_documentos SET estado = 'certificado', uuid = $2, serie = $3, numero = $4,
       fecha_certificacion = $5, xml_certificado = $6, updated_at = NOW() WHERE id = $1`,
      [id, resultado.uuid, resultado.serie, resultado.numero, resultado.fechaCertificacion, resultado.xmlCertificado]
    );
  } catch (error) {
    const mensaje = error.expose ? error.message : 'El certificador no respondió; intenta de nuevo en unos minutos';
    if (!error.expose) console.error('Error certificando FEL:', error);
    await pool.query(
      `UPDATE fel_documentos SET estado = 'error', error = $2, updated_at = NOW() WHERE id = $1`,
      [id, mensaje]
    );
  }
  const documento = await pool.query(`SELECT ${DOCUMENTO_PUBLICO} FROM fel_documentos WHERE id = $1`, [id]);
  return documento.rows[0];
};

const emitir = async (req, res) => {
  try {
    const documento = await emitirFactura(req.params.ventaId, req.body.receptor, req.user.id, req.organization.felHabilitada);
    res.status(documento.estado === 'certificado' ? 201 : 502).json({
      success: documento.estado === 'certificado',
      documento,
      ...(documento.estado === 'error' ? { error: documento.error } : {})
    });
  } catch (error) {
    sendError(res, error, 'Error emitiendo la factura');
  }
};

const anular = async (req, res) => {
  try {
    const motivo = text(req.body.motivo, 255);
    if (!motivo) throw httpError(400, 'Escribe el motivo de la anulación');
    const row = await loadConfig();
    if (!row) throw httpError(400, 'La facturación electrónica no está configurada');
    const result = await pool.query(
      'SELECT id, estado, uuid, receptor_id, fecha_emision, certificador, ambiente FROM fel_documentos WHERE id = $1',
      [req.params.id]
    );
    const documento = result.rows[0];
    if (!documento) throw httpError(404, 'Factura no encontrada');
    if (documento.estado !== 'certificado') throw httpError(409, 'Solo se puede anular una factura certificada');

    const xml = generarAnulacion({
      emisorNit: row.config.emisor.nit,
      uuid: documento.uuid,
      receptorId: documento.receptor_id,
      fechaEmisionDocumento: documento.fecha_emision,
      motivo
    });
    // Se anula con el mismo certificador y ambiente con que se emitió.
    const conector = obtenerConector(documento.certificador);
    const resultado = await conector.anular({
      xml, emisor: row.config.emisor, credenciales: credencialesDe(row), ambiente: documento.ambiente, referencia: documento.id
    });
    await pool.query(
      `UPDATE fel_documentos SET estado = 'anulado', anulacion_motivo = $2, anulado_at = $3,
       xml_anulacion = $4, updated_at = NOW() WHERE id = $1`,
      [documento.id, motivo, resultado.fechaCertificacion, resultado.xmlCertificado]
    );
    const actualizado = await pool.query(`SELECT ${DOCUMENTO_PUBLICO} FROM fel_documentos WHERE id = $1`, [documento.id]);
    res.status(200).json({ success: true, documento: actualizado.rows[0] });
  } catch (error) {
    sendError(res, error, 'Error anulando la factura');
  }
};

const getXml = async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT serie, numero, estado, xml_enviado, xml_certificado, xml_anulacion FROM fel_documentos WHERE id = $1',
      [req.params.id]
    );
    const documento = result.rows[0];
    if (!documento) throw httpError(404, 'Factura no encontrada');
    const anulacion = req.query.tipo === 'anulacion';
    const xml = anulacion ? documento.xml_anulacion : (documento.xml_certificado || documento.xml_enviado);
    if (!xml) throw httpError(404, 'Ese XML no existe para esta factura');
    const nombre = `${anulacion ? 'anulacion' : 'factura'}-${documento.serie || 'sin-certificar'}-${documento.numero || req.params.id}.xml`;
    res.set({
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="${nombre}"`
    });
    res.status(200).send(xml);
  } catch (error) {
    sendError(res, error, 'Error descargando el XML');
  }
};

/**
 * GET /api/fel/documentos/:id/pdf — PDF oficial del certificador. Se pide la primera vez y se
 * guarda una copia; se vuelve a pedir si la factura cambió de estado (por ejemplo, al anularla).
 */
const getPdf = async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, estado, uuid, serie, numero, certificador, pdf, pdf_estado FROM fel_documentos WHERE id = $1',
      [req.params.id]
    );
    const documento = result.rows[0];
    if (!documento) throw httpError(404, 'Factura no encontrada');
    const descargar = pdfDelCertificador(documento.certificador);
    if (!descargar || !documento.uuid || !['certificado', 'anulado'].includes(documento.estado)) {
      throw httpError(404, 'Esta factura no tiene PDF del certificador');
    }
    let contenido = documento.pdf;
    if (!contenido || documento.pdf_estado !== documento.estado) {
      try {
        contenido = await descargar({ uuid: documento.uuid });
        await pool.query('UPDATE fel_documentos SET pdf = $2, pdf_estado = $3 WHERE id = $1', [documento.id, contenido, documento.estado]);
      } catch (error) {
        // Si el certificador no responde, sirve la copia guardada aunque sea de antes de anularla.
        if (!documento.pdf) throw error;
        contenido = documento.pdf;
      }
    }
    const nombre = `Factura-${documento.serie}-${documento.numero}`.replace(/[^\w.-]+/g, '_');
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${nombre}.pdf"`,
      'Cache-Control': 'private, no-cache'
    });
    res.status(200).send(contenido);
  } catch (error) {
    sendError(res, error, 'Error obteniendo el PDF de la factura');
  }
};

/**
 * GET /api/fel/documentos/:id/impresion — datos para imprimir la factura en ticket, leídos del
 * XML certificado, más el logo y la sucursal de la empresa.
 */
const getImpresion = async (req, res) => {
  try {
    const [result, row] = await Promise.all([
      pool.query(
        `SELECT estado, ambiente, uuid, serie, numero, fecha_certificacion, xml_certificado, xml_enviado,
                anulacion_motivo, anulado_at
         FROM fel_documentos WHERE id = $1`,
        [req.params.id]
      ),
      loadConfig()
    ]);
    const documento = result.rows[0];
    if (!documento) throw httpError(404, 'Factura no encontrada');
    if (!['certificado', 'anulado'].includes(documento.estado)) throw httpError(409, 'La factura no está certificada');
    const datos = leerFactura(documento.xml_certificado || documento.xml_enviado);
    if (!datos) throw httpError(404, 'No se pudo leer el XML de la factura');
    datos.autorizacion = {
      uuid: datos.autorizacion.uuid || documento.uuid,
      serie: datos.autorizacion.serie || documento.serie,
      numero: datos.autorizacion.numero || documento.numero,
      fechaCertificacion: datos.autorizacion.fechaCertificacion || documento.fecha_certificacion
    };
    const impresion = row?.config?.impresion || {};
    res.status(200).json({
      success: true,
      factura: {
        ...datos,
        estado: documento.estado,
        anulacion: documento.estado === 'anulado'
          ? { motivo: documento.anulacion_motivo || '', fecha: documento.anulado_at }
          : null,
        ambiente: documento.ambiente,
        sucursal: impresion.sucursal || null,
        logo: impresion.logo || null
      }
    });
  } catch (error) {
    sendError(res, error, 'Error obteniendo los datos de la factura');
  }
};

// ---------- Consulta del nombre por NIT ----------
// Al escribir el NIT para facturar se llena el nombre registrado en la SAT (por ahora con INFILE).
// Se guarda unas horas por empresa para no consultar el mismo NIT en cada venta.
const CONSULTAS_NIT = new Map();
const CONSULTA_NIT_MS = 12 * 60 * 60 * 1000;

const consultarNit = async (req, res) => {
  try {
    const nit = normalizarId(req.params.nit);
    if (!nit || nit === 'CF' || !nitValido(nit)) throw httpError(400, 'El NIT no es válido: revisa el último dígito');
    const row = await loadConfig();
    if (!row?.activa) throw httpError(409, 'La facturación electrónica no está activa');
    const conector = obtenerConector(row.config.certificador);
    if (typeof conector.consultarNit !== 'function') {
      throw httpError(501, 'Tu certificador no tiene consulta de NIT; escribe el nombre a mano');
    }
    const clave = `${getTenantId()}|${nit}`;
    const guardada = CONSULTAS_NIT.get(clave);
    if (guardada && Date.now() - guardada.en < CONSULTA_NIT_MS) {
      return res.status(200).json({ success: true, ...guardada.datos });
    }
    const datos = await conector.consultarNit({ nit, credenciales: credencialesDe(row) });
    if (CONSULTAS_NIT.size > 5000) CONSULTAS_NIT.clear();
    CONSULTAS_NIT.set(clave, { en: Date.now(), datos });
    res.status(200).json({ success: true, ...datos });
  } catch (error) {
    sendError(res, error, 'Error consultando el NIT');
  }
};

// Formato con que la empresa imprime sus facturas: 'ticket' o 'certificador'.
const formatoFactura = async (felHabilitada) =>
  (felHabilitada ? (await loadConfig())?.config?.impresion?.formatoFactura || 'certificador' : null);

// Datos del emisor que se imprimen en los comprobantes (null si la empresa no configuró FEL).
const datosEmisor = async (felHabilitada) =>
  (felHabilitada ? estadoPublico(await loadConfig()).emisor : null);

module.exports = {
  getConfig, saveConfig, getEstado, emitir, anular, getXml, getPdf, getImpresion, consultarNit, formatoFactura, prepararFactura, emitirFactura, requireHabilitada,
  facturacionActiva, datosEmisor
};
