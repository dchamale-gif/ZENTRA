-- Logo de la empresa para sus comprobantes impresos (ticket, carta y ticket de factura).
-- Se guarda como data URL PNG/JPG, achicado por el navegador al ancho del ticket.
BEGIN;

ALTER TABLE organizations ADD COLUMN IF NOT EXISTS logo_comprobantes TEXT;

ALTER TABLE organizations DROP CONSTRAINT IF EXISTS organizations_logo_comprobantes_formato;
ALTER TABLE organizations ADD CONSTRAINT organizations_logo_comprobantes_formato
    CHECK (logo_comprobantes IS NULL OR
           (logo_comprobantes ~ '^data:image/(png|jpeg);base64,' AND length(logo_comprobantes) <= 400000));

COMMIT;
