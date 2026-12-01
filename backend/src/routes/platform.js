const express = require('express');
const platformController = require('../controllers/platformController');
const clientes = require('../controllers/soporteClientesController');
const facturas = require('../controllers/facturasPlataformaController');
const equipo = require('../controllers/equipoSoporteController');
const { platformAuthMiddleware, sesionSoporte } = require('../middleware/platformAuth');

const router = express.Router();

// Caddy lo consulta antes de cada petición al portal de automatizaciones (/pruebas).
// Va antes del middleware: también acepta la sesión de «Entrar como cliente».
router.get('/sesion', sesionSoporte);

router.use(platformAuthMiddleware);

// Equipo de soporte: cuentas que entran a este panel.
router.get('/equipo', equipo.listar);
router.post('/equipo', equipo.crear);
router.post('/equipo/:id/password', equipo.cambiarPassword);
router.post('/equipo/:id/estado', equipo.cambiarEstado);
router.post('/organizations', platformController.createOrganization);
router.post('/contratos/vista-previa', platformController.previewContractDocuments);
router.get('/organizations', platformController.listOrganizations);
router.get('/organizations/:id', platformController.getOrganization);
router.post('/organizations/:id/license', platformController.updateLicense);
router.post('/organizations/:id/users-limit', platformController.updateUserLimit);
router.get('/modules', platformController.listModules);
router.post('/organizations/:id/modules', platformController.updateModules);
router.post('/organizations/:id/correo', platformController.resendOnboardingEmail);
router.post('/organizations/:id/baja', platformController.deactivateOrganization);
router.post('/organizations/:id/eliminar', platformController.deleteOrganization);
// Borra ventas, compras, caja... anteriores a una fecha (pruebas antes de operar). Sin «ejecutar», solo cuenta.
router.post('/organizations/:id/borrar-movimientos', platformController.borrarMovimientos);
// Clientes que no usan el ERP (bots, web...): activarles el ERP o marcarlos activos/inactivos.
router.post('/organizations/:id/activar-erp', platformController.activarErp);
router.post('/organizations/:id/estado-cliente', platformController.estadoClienteSinErp);
router.get('/website-analytics', platformController.getWebsiteAnalytics);

// CRM: ficha de la empresa, usuarios, notas y entrada como cliente.
router.get('/organizations/:id/ficha', clientes.ficha);
router.post('/organizations/:id/datos', clientes.actualizarDatos);
router.post('/organizations/:id/usuarios', clientes.crearUsuario);
router.post('/organizations/:id/usuarios/:userId', clientes.actualizarUsuario);
router.post('/organizations/:id/usuarios/:userId/password', clientes.restablecerPassword);
router.post('/organizations/:id/notas', clientes.crearNota);
router.delete('/organizations/:id/notas/:notaId', clientes.borrarNota);
router.post('/organizations/:id/entrar', clientes.entrar);

// Facturación de BotEngine a sus clientes.
router.get('/resumen', facturas.resumen);
router.get('/facturas', facturas.listarFacturas);
router.post('/facturas', facturas.crearFactura);
router.post('/facturas/mensualidades', facturas.generarMensualidades);
router.get('/facturas/:id/pdf', facturas.descargarPdf);
// Factura emitida a mano en la SAT: reemplaza al PDF del ERP en el correo y la descarga.
router.put('/facturas/:id/sat', facturas.adjuntarFacturaSat);
router.delete('/facturas/:id/sat', facturas.quitarFacturaSat);
router.post('/facturas/:id/enviar', facturas.reenviarFactura);
router.post('/facturas/:id/pago', facturas.registrarPago);
router.post('/facturas/:id/anular', facturas.anularFactura);
// Comprobantes de transferencia que suben los clientes desde el ERP.
router.get('/comprobantes/:id/archivo', facturas.verComprobante);
router.post('/comprobantes/:id/aceptar', facturas.aceptarComprobante);
router.post('/comprobantes/:id/rechazar', facturas.rechazarComprobante);

module.exports = router;
