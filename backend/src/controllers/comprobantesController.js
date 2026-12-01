const authPool = require('../db/authConnection');
const { datosEmisor, formatoFactura } = require('./felController');
const { sendError } = require('./ventasController');

// El logo llega achicado por el navegador (ancho del ticket); unos 300 KB como máximo.
const LOGO_MAXIMO = 400000;

/**
 * GET /api/ventas/empresa
 * Encabezado de los comprobantes impresos y en PDF: los datos de la empresa y, si tiene
 * facturación electrónica configurada, los del emisor (nombre comercial, NIT y dirección fiscal).
 */
const getEmpresa = async (req, res) => {
  try {
    const [organizacion, emisor, formato] = await Promise.all([
      authPool.query(
        'SELECT nombre, nit, telefono, direccion, email, logo_comprobantes FROM organizations WHERE id = $1',
        [req.organization.id]
      ),
      datosEmisor(req.organization.felHabilitada),
      formatoFactura(req.organization.felHabilitada)
    ]);
    const org = organizacion.rows[0] || {};
    res.status(200).json({
      success: true,
      empresa: {
        nombre: emisor?.nombreComercial || org.nombre || req.organization.name || '',
        razonSocial: emisor?.nombre && emisor.nombre !== emisor.nombreComercial ? emisor.nombre : null,
        nit: emisor?.nit || org.nit || null,
        direccion: emisor?.direccion || org.direccion || null,
        telefono: org.telefono || null,
        email: org.email || null,
        // Va arriba y centrado en todos los formatos.
        logo: org.logo_comprobantes || null,
        // Cómo imprime sus facturas electrónicas: 'ticket' (80 mm) o 'certificador' (PDF).
        formatoFactura: formato
      }
    });
  } catch (error) {
    sendError(res, error, 'Error obteniendo los datos de la empresa');
  }
};

/**
 * PUT /api/ventas/empresa/logo  { logo: 'data:image/png;base64,…' | null }
 * Lo cambia el administrador en Configuración → Comprobantes impresos.
 */
const saveLogo = async (req, res) => {
  try {
    const { logo } = req.body || {};
    if (logo !== null && logo !== '') {
      if (typeof logo !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(logo)) {
        return res.status(400).json({ error: 'El logo debe ser una imagen PNG o JPG' });
      }
      if (logo.length > LOGO_MAXIMO) {
        return res.status(400).json({ error: 'El logo es demasiado grande; usa una imagen más pequeña' });
      }
    }
    await authPool.query(
      'UPDATE organizations SET logo_comprobantes = $2, updated_at = NOW() WHERE id = $1',
      [req.organization.id, logo || null]
    );
    res.status(200).json({ success: true, logo: logo || null });
  } catch (error) {
    sendError(res, error, 'Error guardando el logo');
  }
};

module.exports = { getEmpresa, saveLogo };
