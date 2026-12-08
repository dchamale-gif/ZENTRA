-- Migración: recetas (restaurantes y cafeterías).
-- Un artículo con receta (un latte, un sándwich) no lleva existencia propia: al venderlo se
-- descuentan sus insumos (café, leche, vaso) en la cantidad de la receta por cada unidad vendida.
-- Lo que se descontó en cada línea de venta queda en venta_item_insumos, para devolver
-- exactamente eso si la venta se edita, se elimina o se anula, aunque la receta cambie después.
-- Idempotente; se aplica en cada arranque del contenedor migrate.

BEGIN;

-- Insumo: se compra y se descuenta por receta, pero no se ofrece al vender (punto de venta y Ventas).
ALTER TABLE codigos_articulos ADD COLUMN IF NOT EXISTS es_insumo BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS articulo_recetas (
    id SERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT app_current_organization_id()
        REFERENCES organizations(id),
    -- El producto que se vende.
    articulo_id VARCHAR(50) NOT NULL REFERENCES codigos_articulos(id) ON DELETE CASCADE,
    -- El insumo que se descuenta, en la unidad del insumo (18 g de café, 0.25 L de leche).
    insumo_id VARCHAR(50) NOT NULL REFERENCES codigos_articulos(id),
    cantidad NUMERIC(12, 3) NOT NULL CHECK (cantidad > 0),
    orden SMALLINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (articulo_id <> insumo_id),
    UNIQUE (articulo_id, insumo_id)
);
CREATE INDEX IF NOT EXISTS idx_articulo_recetas_articulo ON articulo_recetas (articulo_id);
CREATE INDEX IF NOT EXISTS idx_articulo_recetas_insumo ON articulo_recetas (insumo_id);

-- La línea se vendió con receta: su existencia salió de los insumos, no del artículo.
ALTER TABLE venta_items ADD COLUMN IF NOT EXISTS descargo_receta BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS venta_item_insumos (
    id SERIAL PRIMARY KEY,
    organization_id INTEGER NOT NULL DEFAULT app_current_organization_id()
        REFERENCES organizations(id),
    venta_item_id VARCHAR(50) NOT NULL REFERENCES venta_items(id) ON DELETE CASCADE,
    insumo_id VARCHAR(50) NOT NULL REFERENCES codigos_articulos(id),
    cantidad NUMERIC(12, 3) NOT NULL CHECK (cantidad > 0),
    -- Costo del insumo al vender, para el costo real de lo vendido.
    costo_unitario DECIMAL(10, 2),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_venta_item_insumos_item ON venta_item_insumos (venta_item_id);
CREATE INDEX IF NOT EXISTS idx_venta_item_insumos_insumo ON venta_item_insumos (insumo_id);

DO $$
DECLARE
    tenant_table TEXT;
BEGIN
    FOREACH tenant_table IN ARRAY ARRAY['articulo_recetas', 'venta_item_insumos'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tenant_table);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tenant_table);
        EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tenant_table);
        EXECUTE format(
            'CREATE POLICY tenant_isolation ON %I FOR ALL USING (organization_id = app_current_organization_id()) WITH CHECK (organization_id = app_current_organization_id())',
            tenant_table
        );
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zentra_tenant') THEN
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO zentra_tenant', tenant_table);
            EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I TO zentra_tenant', tenant_table || '_id_seq');
        END IF;
    END LOOP;
END $$;

COMMIT;
