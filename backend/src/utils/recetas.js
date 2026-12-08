// Recetas: un artículo con receta (un latte, un sándwich) no lleva existencia propia; al venderlo
// se descuentan sus insumos. Aquí viven las consultas que comparten artículos, punto de venta y ventas.

const httpError = (status, message) => Object.assign(new Error(message), { status, expose: true });

const redondear3 = (valor) => Math.round(Number(valor) * 1000) / 1000;

// Columnas por artículo (va después de FROM codigos_articulos): cuántos insumos tiene su receta,
// para cuántas unidades alcanzan hoy los insumos y cuánto cuesta prepararlo.
const RECETA_LATERAL = `
  LEFT JOIN LATERAL (
    SELECT COUNT(*)::int AS insumos,
           MIN(FLOOR(GREATEST(COALESCE(i.cantidad_disponible, 0), 0)::numeric / r.cantidad))::float8 AS alcanza,
           ROUND(SUM(COALESCE(i.precio_costo, 0) * r.cantidad), 2)::float8 AS costo
    FROM articulo_recetas r
    JOIN codigos_articulos i ON i.id = r.insumo_id
    WHERE r.articulo_id = codigos_articulos.id
  ) receta ON true`;

const RECETA_COLUMNS = 'receta.insumos AS receta_insumos, receta.alcanza AS receta_alcanza, receta.costo AS receta_costo';

// Existencia con la que se vende: la propia o, si tiene receta, para cuántas alcanzan los insumos.
const EXISTENCIA_VENDIBLE = 'CASE WHEN receta.insumos > 0 THEN COALESCE(receta.alcanza, 0) ELSE COALESCE(codigos_articulos.cantidad_disponible, 0) END';

const leerReceta = async (db, articuloId) => {
  const { rows } = await db.query(
    `SELECT r.insumo_id, r.cantidad::float8 AS cantidad, i.codigo, i.nombre_articulo, i.unidad_medida,
            COALESCE(i.precio_costo, 0)::float8 AS costo_unitario, COALESCE(i.cantidad_disponible, 0)::float8 AS existencia,
            i.vende_fraccion, COALESCE(i.activo, true) AS activo
     FROM articulo_recetas r
     JOIN codigos_articulos i ON i.id = r.insumo_id
     WHERE r.articulo_id = $1
     ORDER BY r.orden, r.id`,
    [articuloId]
  );
  const insumos = rows.map((row) => ({
    insumoId: row.insumo_id,
    codigo: row.codigo,
    nombre: row.nombre_articulo,
    unidad: row.unidad_medida,
    cantidad: row.cantidad,
    costoUnitario: row.costo_unitario,
    costo: Math.round(row.costo_unitario * row.cantidad * 100) / 100,
    existencia: row.existencia,
    vendeFraccion: row.vende_fraccion,
    activo: row.activo
  }));
  const costo = Math.round(rows.reduce((suma, row) => suma + row.costo_unitario * row.cantidad, 0) * 100) / 100;
  const alcanza = insumos.length
    ? Math.min(...insumos.map((insumo) => Math.floor(Math.max(insumo.existencia, 0) / insumo.cantidad)))
    : null;
  return { insumos, costo, alcanza };
};

/**
 * Reemplaza la receta del artículo. insumos: [{ insumoId, cantidad }]; vacío la quita.
 * Un insumo no puede tener receta propia ni el artículo ser insumo de otra receta (sin recetas
 * dentro de recetas). El costo del artículo pasa a ser el de su receta.
 */
const guardarReceta = async (client, articuloId, entrada) => {
  if (!Array.isArray(entrada)) throw httpError(400, 'Envía los insumos de la receta en una lista');
  if (entrada.length > 50) throw httpError(400, 'Una receta admite hasta 50 insumos');
  const articulo = (await client.query(
    'SELECT id, nombre_articulo FROM codigos_articulos WHERE id = $1 FOR UPDATE', [articuloId]
  )).rows[0];
  if (!articulo) throw httpError(404, 'Artículo no encontrado');

  const vistos = new Set();
  const lineas = [];
  for (const [index, linea] of entrada.entries()) {
    const insumoId = String(linea?.insumoId || '').trim();
    const cantidad = Number(linea?.cantidad);
    if (!insumoId) throw httpError(400, `Línea ${index + 1}: elige el insumo`);
    if (insumoId === articuloId) throw httpError(400, `«${articulo.nombre_articulo}» no puede ser insumo de sí mismo`);
    if (vistos.has(insumoId)) throw httpError(400, `Línea ${index + 1}: ese insumo ya está en la receta; suma las cantidades en una sola línea`);
    vistos.add(insumoId);
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 999999 || redondear3(cantidad) !== cantidad) {
      throw httpError(400, `Línea ${index + 1}: escribe una cantidad mayor que cero, con hasta 3 decimales`);
    }
    lineas.push({ insumoId, cantidad });
  }

  if (lineas.length) {
    const ids = lineas.map((linea) => linea.insumoId);
    const { rows } = await client.query(
      `SELECT i.id, i.nombre_articulo, i.vende_fraccion, i.unidad_medida,
              EXISTS (SELECT 1 FROM articulo_recetas r WHERE r.articulo_id = i.id) AS tiene_receta
       FROM codigos_articulos i WHERE i.id = ANY($1)`,
      [ids]
    );
    const porId = new Map(rows.map((row) => [row.id, row]));
    for (const [index, linea] of lineas.entries()) {
      const insumo = porId.get(linea.insumoId);
      if (!insumo) throw httpError(400, `Línea ${index + 1}: el insumo ya no existe; vuelve a elegirlo`);
      if (insumo.tiene_receta) {
        throw httpError(400, `«${insumo.nombre_articulo}» tiene su propia receta; usa sus insumos directamente`);
      }
      if (!insumo.vende_fraccion && !Number.isInteger(linea.cantidad)) {
        throw httpError(400, `«${insumo.nombre_articulo}» se cuenta por unidades enteras y pusiste ${linea.cantidad}. Para usar fracciones, marca en el insumo «Se vende por fracción» (por ejemplo en kilos o litros)`);
      }
    }
    const usadoEn = (await client.query(
      `SELECT a.nombre_articulo FROM articulo_recetas r JOIN codigos_articulos a ON a.id = r.articulo_id
       WHERE r.insumo_id = $1 LIMIT 1`,
      [articuloId]
    )).rows[0];
    if (usadoEn) {
      throw httpError(400, `«${articulo.nombre_articulo}» es insumo de «${usadoEn.nombre_articulo}»; un insumo no puede tener receta`);
    }
  }

  await client.query('DELETE FROM articulo_recetas WHERE articulo_id = $1', [articuloId]);
  for (const [orden, linea] of lineas.entries()) {
    await client.query(
      'INSERT INTO articulo_recetas (articulo_id, insumo_id, cantidad, orden) VALUES ($1, $2, $3, $4)',
      [articuloId, linea.insumoId, linea.cantidad, orden]
    );
  }
  const receta = await leerReceta(client, articuloId);
  if (receta.insumos.length) {
    // El margen y los reportes de utilidad usan el costo del artículo: es el de su receta.
    await client.query('UPDATE codigos_articulos SET precio_costo = $1, updated_at = NOW() WHERE id = $2', [receta.costo, articuloId]);
  }
  return receta;
};

/**
 * Descuenta los insumos de una línea de venta con receta (dentro de la transacción de la venta).
 * Devuelve lo descontado, o null si el artículo no tiene receta.
 */
const descontarInsumos = async (client, { articuloId, nombre, cantidad }) => {
  const receta = (await client.query(
    'SELECT insumo_id, cantidad::float8 AS cantidad FROM articulo_recetas WHERE articulo_id = $1 ORDER BY orden, id',
    [articuloId]
  )).rows;
  if (!receta.length) return null;
  const descontado = [];
  for (const linea of receta) {
    const requerido = redondear3(linea.cantidad * cantidad);
    const insumo = (await client.query(
      `SELECT nombre_articulo, COALESCE(cantidad_disponible, 0)::float8 AS existencia, vende_fraccion, unidad_medida, precio_costo
       FROM codigos_articulos WHERE id = $1 FOR UPDATE`,
      [linea.insumo_id]
    )).rows[0];
    if (!insumo) throw httpError(400, `La receta de «${nombre}» usa un insumo que ya no existe; revisa la receta`);
    const unidad = insumo.unidad_medida ? ` ${insumo.unidad_medida}` : '';
    if (insumo.existencia + 0.0005 < requerido) {
      throw httpError(409, `No alcanza «${insumo.nombre_articulo}» para ${cantidad} × «${nombre}»: hay ${redondear3(insumo.existencia)}${unidad} y se necesitan ${requerido}${unidad}. Registra la compra o un ajuste de inventario del insumo.`);
    }
    if (!insumo.vende_fraccion && !Number.isInteger(requerido)) {
      throw httpError(400, `«${insumo.nombre_articulo}» se cuenta por unidades enteras y ${cantidad} × «${nombre}» necesita ${requerido}; revisa la receta o la cantidad`);
    }
    await client.query(
      'UPDATE codigos_articulos SET cantidad_disponible = COALESCE(cantidad_disponible, 0) - $1, updated_at = NOW() WHERE id = $2',
      [requerido, linea.insumo_id]
    );
    descontado.push({ insumoId: linea.insumo_id, cantidad: requerido, costoUnitario: insumo.precio_costo });
  }
  return descontado;
};

module.exports = { RECETA_LATERAL, RECETA_COLUMNS, EXISTENCIA_VENDIBLE, leerReceta, guardarReceta, descontarInsumos };
