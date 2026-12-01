-- Factura de la SAT de cada cobro del panel de soporte: BotEngine la emite a mano en la
-- Agencia Virtual y la adjunta aquí (PDF o foto). Reemplaza al PDF que generaba el ERP en el
-- correo y en la descarga del cliente. Aparte de facturas_plataforma para que la lista no cargue
-- los archivos.
BEGIN;

CREATE TABLE IF NOT EXISTS facturas_plataforma_sat (
    factura_id INTEGER PRIMARY KEY REFERENCES facturas_plataforma(id) ON DELETE CASCADE,
    archivo BYTEA NOT NULL,
    mime VARCHAR(40) NOT NULL,
    nombre_archivo VARCHAR(150),
    bytes INTEGER NOT NULL,
    subida_por INTEGER REFERENCES platform_admins(id) ON DELETE SET NULL,
    subida_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Igual que las facturas: solo el rol de autenticación (panel y suscripción del cliente) la toca.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zentra_auth') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON facturas_plataforma_sat TO zentra_auth;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zentra_tenant') THEN
        REVOKE ALL ON facturas_plataforma_sat FROM zentra_tenant;
    END IF;
END $$;

COMMIT;
