const express = require('express');
// Si la existencia va en las dos direcciones con la web, cada movimiento se lleva a la web.
const { sincronizarTrasMovimiento } = require('../controllers/integracionesController');
const clientesController = require('../controllers/clientesController');
const ventasController = require('../controllers/ventasController');
const comprobantesController = require('../controllers/comprobantesController');
const { authMiddleware, rolePermissionMiddleware } = require('../middleware/auth');

const router = express.Router();
router.use(authMiddleware);
router.get('/', rolePermissionMiddleware(['ventas_view']), ventasController.getVentas);
// Encabezado de los comprobantes: lo usan Ventas y el punto de venta.
router.get('/empresa', rolePermissionMiddleware(['ventas_view', 'pos_view']), comprobantesController.getEmpresa);
router.put('/empresa/logo', rolePermissionMiddleware(['admin_config']), comprobantesController.saveLogo);
router.get('/receptores', rolePermissionMiddleware(['ventas_view']), ventasController.getReceptores);
router.post('/receptores', rolePermissionMiddleware(['ventas_create']), clientesController.createCliente);
router.post('/', sincronizarTrasMovimiento, rolePermissionMiddleware(['ventas_create']), ventasController.createVenta);
router.post('/:id/factura-externa', rolePermissionMiddleware(['ventas_edit']), ventasController.registrarFacturaExterna);
router.put('/:id', sincronizarTrasMovimiento, rolePermissionMiddleware(['ventas_edit']), ventasController.updateVenta);
router.post('/:id/anular', sincronizarTrasMovimiento, rolePermissionMiddleware(['ventas_delete']), ventasController.anularVenta);
router.delete('/:id', sincronizarTrasMovimiento, rolePermissionMiddleware(['ventas_delete']), ventasController.deleteVenta);

module.exports = router;

