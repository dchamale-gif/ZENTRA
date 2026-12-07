-- Anular una venta ya cobrada (2026-12-07): la venta queda con estado 'anulada', se devuelve la
-- existencia y su cobro se descuenta del corte de caja con un cobro negativo (origen 'anulacion')
-- del mismo cajero, que entra en su siguiente cierre. Los cierres ya aprobados no se modifican.

ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulada_at TIMESTAMP;
ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulada_por INTEGER;
ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulada_por_nombre VARCHAR(200);
ALTER TABLE ventas ADD COLUMN IF NOT EXISTS anulacion_motivo VARCHAR(255);

-- Solo las anulaciones pueden ser negativas; los demás cobros siguen siendo mayores que cero.
ALTER TABLE pagos_factura DROP CONSTRAINT IF EXISTS pagos_factura_monto_check;
ALTER TABLE pagos_factura ADD CONSTRAINT pagos_factura_monto_check
  CHECK (monto > 0 OR (origen = 'anulacion' AND monto < 0));
