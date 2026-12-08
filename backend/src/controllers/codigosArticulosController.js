const pool = require('../db/connection');
const { LOW_STOCK_THRESHOLD, validateArticleNumbers, dbInputErrorMessage, unidadInvalida } = require('../utils/inventory');
const { parseFotoBase64, guardarFoto, FOTO_VERSION_COLUMN } = require('../utils/fotos');
const { RECETA_LATERAL, RECETA_COLUMNS, leerReceta, guardarReceta } = require('../utils/recetas');

const ARTICLE_COLUMNS = `
  id, codigo, nombre_articulo, descripcion, categoria, familia,
  precio_unitario, cantidad_disponible, activo, created_at, updated_at,
  tipo, subfamilia, precio_costo, unidad_medida, codigo_barras,
  codigo_alternativo, descripcion2, margen, vende_fraccion, es_insumo
`;

// Precio de venta cambiado a mano: si el ERP manda los precios, se publica también en la web.
// Se requiere aquí (y no arriba) porque integracionesController depende de este archivo.
const publicarPrecioEnWeb = (articulo) => {
  const { precioWebDesdeErp } = require('./integracionesController');
  precioWebDesdeErp({ codigo: articulo.codigo, precio: Number(articulo.precio_unitario) })
    .catch((error) => console.error('No se publicó el precio en la web:', error.message));
};

// Margen de beneficio propio del artículo (%), si viene en el formulario; vacío = el de la empresa.
// Devuelve undefined si no viene, null si viene vacío o el número; lanza un 400 si no es válido.
const leerMargen = (body) => {
  if (!Object.prototype.hasOwnProperty.call(body, 'margen')) return undefined;
  if (body.margen === null || body.margen === '') return null;
  const margen = Math.round(Number(body.margen) * 100) / 100;
  if (!Number.isFinite(margen) || margen < 0 || margen > 1000) {
    throw Object.assign(new Error('El margen debe estar entre 0 % y 1000 %'), { status: 400 });
  }
  return margen;
};

const guardarMargen = async (db, id, body, row) => {
  const margen = leerMargen(body);
  if (margen === undefined) return;
  await db.query('UPDATE codigos_articulos SET margen = $1 WHERE id = $2', [margen, id]);
  if (row) row.margen = margen;
};

const getNextCodigo = async (databaseClient) => {
  const result = await databaseClient.query(
    `SELECT codigo
     FROM codigos_articulos
     WHERE codigo ~ '[0-9]+$'
     ORDER BY ((regexp_match(codigo, '([0-9]+)$'))[1])::BIGINT DESC, codigo DESC
     LIMIT 1`
  );
  const lastCodigo = result.rows[0]?.codigo;
  const parts = lastCodigo?.match(/^(.*?)(\d+)$/);

  if (!parts) return 'ART-001';

  const nextNumber = Number(parts[2]) + 1;
  return `${parts[1]}${String(nextNumber).padStart(parts[2].length, '0')}`;
};

// ==========================================
// CODIGOS ARTICULOS CONTROLLER
// ==========================================

/**
 * GET /api/codigos-articulos
 * Listar todos los artículos
 */
const getArticulos = async (req, res) => {
  try {
    const { categoria, familia, activo, search } = req.query;
    
    let query = `SELECT ${ARTICLE_COLUMNS}, ${FOTO_VERSION_COLUMN}, ${RECETA_COLUMNS} FROM codigos_articulos ${RECETA_LATERAL} WHERE 1=1`;
    const params = [];
    let paramIndex = 1;

    // Filtrar por estado
    if (activo !== undefined) {
      query += ` AND activo = $${paramIndex}`;
      params.push(activo === 'true' || activo === true);
      paramIndex++;
    }

    // Filtrar por categoría
    if (categoria) {
      query += ` AND categoria = $${paramIndex}`;
      params.push(categoria);
      paramIndex++;
    }

    // Filtrar por familia
    if (familia) {
      query += ` AND familia = $${paramIndex}`;
      params.push(familia);
      paramIndex++;
    }

    // Búsqueda por nombre, código o descripción
    if (search) {
      query += ` AND (nombre_articulo ILIKE $${paramIndex} 
                   OR codigo ILIKE $${paramIndex}
                   OR codigo_barras ILIKE $${paramIndex}
                   OR descripcion ILIKE $${paramIndex})`;
      params.push(`%${search}%`);
      paramIndex++;
    }

    // Ordenar por nombre
    query += ' ORDER BY nombre_articulo ASC';

    const result = await pool.query(query, params);

    res.status(200).json({
      success: true,
      total: result.rows.length,
      articulos: result.rows
    });
  } catch (error) {
    console.error('Error en getArticulos:', error);
    res.status(500).json({ error: 'Error obteniendo artículos' });
  }
};

/**
 * GET /api/codigos-articulos/:id
 * Obtener un artículo específico
 */
const getArticuloById = async (req, res) => {
  try {
    const { id } = req.params;

    const result = await pool.query(
      `SELECT ${ARTICLE_COLUMNS}, ${FOTO_VERSION_COLUMN}, ${RECETA_COLUMNS} FROM codigos_articulos ${RECETA_LATERAL} WHERE id = $1`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Artículo no encontrado' });
    }

    res.status(200).json({
      success: true,
      articulo: result.rows[0]
    });
  } catch (error) {
    console.error('Error en getArticuloById:', error);
    res.status(500).json({ error: 'Error obteniendo artículo' });
  }
};

/**
 * GET /api/codigos-articulos/siguiente-codigo
 * Previsualizar el siguiente código interno
 */
const getSiguienteCodigo = async (req, res) => {
  try {
    const codigo = await getNextCodigo(pool);
    res.status(200).json({ success: true, codigo });
  } catch (error) {
    console.error('Error en getSiguienteCodigo:', error);
    res.status(500).json({ error: 'Error generando el siguiente código' });
  }
};

/**
 * POST /api/codigos-articulos
 * Crear nuevo artículo
 */
const createArticulo = async (req, res) => {
  let client;

  try {
    const {
      nombre_articulo,
      descripcion,
      categoria,
      familia,
      subfamilia,
      precio_unitario,
      precio_costo,
      cantidad_disponible,
      unidad_medida,
      codigo_barras,
      codigo_alternativo,
      descripcion2,
      tipo,
      activo = true,
      foto
    } = req.body;
    const vendeFraccion = req.body.vende_fraccion === true;
    const esInsumo = req.body.es_insumo === true;

    // Validar campos requeridos
    if (!String(nombre_articulo || '').trim()) {
      return res.status(400).json({ 
        error: 'Nombre del artículo es requerido'
      });
    }
    leerMargen(req.body);
    const numberError = validateArticleNumbers(req.body, { fraccion: vendeFraccion }) || unidadInvalida(unidad_medida);
    if (numberError) return res.status(400).json({ error: numberError });
    if (foto) parseFotoBase64(foto);

    client = await pool.connect();
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('codigos_articulos_codigo_correlativo'))");
    const codigo = await getNextCodigo(client);

    const idMetadata = await client.query(
      `SELECT data_type, column_default, is_identity
       FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'codigos_articulos'
         AND column_name = 'id'`
    );
    const idColumn = idMetadata.rows[0];
    const requiresManualId = idColumn &&
      ['character varying', 'character', 'text'].includes(idColumn.data_type) &&
      !idColumn.column_default && idColumn.is_identity !== 'YES';
    const generatedId = `ART-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const values = [codigo, nombre_articulo, descripcion || null, categoria || null, familia || null,
      subfamilia || null, precio_unitario ?? 0, precio_costo ?? 0, cantidad_disponible ?? 0,
      unidad_medida || null, codigo_barras || null, codigo_alternativo || null,
      descripcion2 || null, tipo || 'producto', activo, vendeFraccion, esInsumo];

    const result = await client.query(
      `INSERT INTO codigos_articulos
       (${requiresManualId ? 'id, ' : ''}codigo, nombre_articulo, descripcion, categoria, familia, subfamilia,
        precio_unitario, precio_costo, cantidad_disponible, unidad_medida,
        codigo_barras, codigo_alternativo, descripcion2, tipo, activo, vende_fraccion, es_insumo,
        created_at, updated_at)
       VALUES (${requiresManualId ? '$1, ' : ''}${values.map((_, index) => `$${index + (requiresManualId ? 2 : 1)}`).join(', ')}, NOW(), NOW())
       RETURNING ${ARTICLE_COLUMNS}`,
      requiresManualId ? [generatedId, ...values] : values
    );
    await guardarFoto(client, result.rows[0].id, foto || undefined);
    await guardarMargen(client, result.rows[0].id, req.body, result.rows[0]);

    await client.query('COMMIT');

    res.status(201).json({
      success: true,
      message: 'Artículo creado exitosamente',
      articulo: result.rows[0]
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    if (error.status === 400) return res.status(400).json({ error: error.message });
    const inputError = dbInputErrorMessage(error);
    if (inputError) return res.status(400).json({ error: inputError });
    console.error('Error en createArticulo:', error);
    res.status(500).json({ error: 'Error creando artículo' });
  } finally {
    if (client) client.release();
  }
};

/**
 * PUT /api/codigos-articulos/:id
 * Actualizar artículo
 */
const updateArticulo = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      codigo,
      nombre_articulo,
      descripcion,
      categoria,
      familia,
      subfamilia,
      precio_unitario,
      precio_costo,
      cantidad_disponible,
      unidad_medida,
      codigo_barras,
      codigo_alternativo,
      descripcion2,
      tipo,
      activo,
      foto
    } = req.body;

    leerMargen(req.body);
    if (nombre_articulo !== undefined && !String(nombre_articulo).trim()) {
      return res.status(400).json({ error: 'Nombre del artículo es requerido' });
    }
    if (foto) parseFotoBase64(foto);

    // Verificar que existe
    const existing = await pool.query(
      'SELECT id, precio_unitario, cantidad_disponible, margen, vende_fraccion FROM codigos_articulos WHERE id = $1',
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Artículo no encontrado' });
    }
    // Se vende por fracción: lo que dice el formulario o, si no viene, lo que ya tenía.
    const vendeFraccion = typeof req.body.vende_fraccion === 'boolean' ? req.body.vende_fraccion : existing.rows[0].vende_fraccion;
    const numberError = validateArticleNumbers(req.body, { fraccion: vendeFraccion }) || unidadInvalida(unidad_medida);
    if (numberError) return res.status(400).json({ error: numberError });
    const existenciaFinal = cantidad_disponible ?? existing.rows[0].cantidad_disponible;
    if (!vendeFraccion && !Number.isInteger(Number(existenciaFinal))) {
      return res.status(400).json({ error: `La existencia es ${Number(existenciaFinal)}: para vender por unidades enteras, primero ajústala a un número entero.` });
    }

    // Precio y existencia tienen su propio permiso (módulos Precios y Ajustes de inventario):
    // desde la ficha solo los cambia quien los tiene; el resto de la ficha, quien edita artículos.
    const actual = existing.rows[0];
    const permisos = req.userPermissions || [];
    const cambia = (nuevo, anterior) => nuevo !== undefined && nuevo !== null && nuevo !== ''
      && Math.round(Number(nuevo) * 100) !== Math.round(Number(anterior ?? 0) * 100);
    const margenNuevo = leerMargen(req.body);
    const cambiaMargen = margenNuevo !== undefined
      && (margenNuevo === null ? actual.margen !== null : cambia(margenNuevo, actual.margen) || actual.margen === null);
    if (!permisos.includes('precios_edit') && (cambia(precio_unitario, actual.precio_unitario) || cambiaMargen)) {
      return res.status(403).json({ error: 'No tienes permiso para cambiar precios; pide acceso al módulo Precios' });
    }
    if (!permisos.includes('ajustes_edit') && cambia(cantidad_disponible, actual.cantidad_disponible)) {
      return res.status(403).json({ error: 'La existencia se cambia con un ajuste de inventario; pide acceso al módulo Ajustes de inventario' });
    }

    const result = await pool.query(
      `UPDATE codigos_articulos 
       SET codigo = COALESCE($1, codigo),
           nombre_articulo = COALESCE($2, nombre_articulo),
           descripcion = COALESCE($3, descripcion),
           categoria = COALESCE($4, categoria),
           familia = COALESCE($5, familia),
           subfamilia = COALESCE($6, subfamilia),
           precio_unitario = COALESCE($7, precio_unitario),
           precio_costo = COALESCE($8, precio_costo),
           cantidad_disponible = COALESCE($9, cantidad_disponible),
           unidad_medida = COALESCE($10, unidad_medida),
           codigo_barras = COALESCE($11, codigo_barras),
           codigo_alternativo = COALESCE($12, codigo_alternativo),
           descripcion2 = COALESCE($13, descripcion2),
           tipo = COALESCE($14, tipo),
           activo = COALESCE($15, activo),
           vende_fraccion = $17,
           es_insumo = COALESCE($18, es_insumo),
           updated_at = NOW()
       WHERE id = $16
      RETURNING ${ARTICLE_COLUMNS}`,
      [codigo, nombre_articulo, descripcion, categoria, familia, subfamilia,
       precio_unitario, precio_costo, cantidad_disponible, unidad_medida,
       codigo_barras, codigo_alternativo, descripcion2, tipo, activo, id, vendeFraccion,
       typeof req.body.es_insumo === 'boolean' ? req.body.es_insumo : null]
    );
    await guardarFoto(pool, id, foto);
    await guardarMargen(pool, id, req.body, result.rows[0]);
    if (precio_unitario !== undefined && precio_unitario !== null) publicarPrecioEnWeb(result.rows[0]);

    res.status(200).json({
      success: true,
      message: 'Artículo actualizado exitosamente',
      articulo: result.rows[0]
    });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    const inputError = dbInputErrorMessage(error);
    if (inputError) return res.status(400).json({ error: inputError });
    console.error('Error en updateArticulo:', error);
    res.status(500).json({ error: 'Error actualizando artículo' });
  }
};

/**
 * GET /api/codigos-articulos/:id/foto
 * Devuelve la imagen. Con ?v=<foto_version> el navegador la guarda sin volver a pedirla.
 */
const getFoto = async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT mime_type, datos, hash FROM articulo_fotos WHERE articulo_id = $1',
      [req.params.id]
    );
    const foto = result.rows[0];
    if (!foto) return res.status(404).json({ error: 'El artículo no tiene foto' });
    const etag = `"${foto.hash}"`;
    res.set({
      'Content-Type': foto.mime_type,
      ETag: etag,
      'Cache-Control': req.query.v === foto.hash ? 'private, max-age=31536000, immutable' : 'private, no-cache'
    });
    if (req.headers['if-none-match'] === etag) return res.status(304).end();
    res.status(200).send(foto.datos);
  } catch (error) {
    console.error('Error en getFoto:', error);
    res.status(500).json({ error: 'Error obteniendo la foto' });
  }
};

/**
 * PUT /api/codigos-articulos/:id/foto  { foto: "<base64>" }
 * DELETE /api/codigos-articulos/:id/foto
 */
const setFoto = async (req, res) => {
  try {
    const foto = req.method === 'DELETE' ? null : req.body.foto;
    if (req.method !== 'DELETE' && !foto) {
      return res.status(400).json({ error: 'Envía la foto en base64 en el campo «foto»' });
    }
    const existing = await pool.query('SELECT id FROM codigos_articulos WHERE id = $1', [req.params.id]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Artículo no encontrado' });
    await guardarFoto(pool, req.params.id, foto);
    const version = await pool.query('SELECT hash FROM articulo_fotos WHERE articulo_id = $1', [req.params.id]);
    res.status(200).json({ success: true, foto_version: version.rows[0]?.hash || null });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error('Error en setFoto:', error);
    res.status(500).json({ error: 'Error guardando la foto' });
  }
};

/**
 * DELETE /api/codigos-articulos/:id
 * Eliminar artículo (soft delete)
 */
const deleteArticulo = async (req, res) => {
  try {
    const { id } = req.params;

    const result = await pool.query(
      `UPDATE codigos_articulos 
       SET activo = false, updated_at = NOW() 
       WHERE id = $1 
       RETURNING id, nombre_articulo`,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Artículo no encontrado' });
    }

    res.status(200).json({
      success: true,
      message: 'Artículo eliminado exitosamente',
      articulo: result.rows[0]
    });
  } catch (error) {
    console.error('Error en deleteArticulo:', error);
    res.status(500).json({ error: 'Error eliminando artículo' });
  }
};

/**
 * PUT /api/codigos-articulos/:id/cantidad
 * Actualizar cantidad disponible
 */
const actualizarCantidad = async (req, res) => {
  try {
    const { id } = req.params;
    const { cantidad_disponible } = req.body;

    if (cantidad_disponible === undefined) {
      return res.status(400).json({ error: 'Cantidad es requerida' });
    }
    const fraccion = await pool.query('SELECT vende_fraccion FROM codigos_articulos WHERE id = $1', [id]);
    const numberError = validateArticleNumbers({ cantidad_disponible }, { fraccion: Boolean(fraccion.rows[0]?.vende_fraccion) });
    if (numberError) return res.status(400).json({ error: numberError });

    const result = await pool.query(
      `UPDATE codigos_articulos 
       SET cantidad_disponible = $1, updated_at = NOW() 
       WHERE id = $2 
         RETURNING ${ARTICLE_COLUMNS}`,
      [cantidad_disponible, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Artículo no encontrado' });
    }

    res.status(200).json({
      success: true,
      articulo: result.rows[0]
    });
  } catch (error) {
    console.error('Error en actualizarCantidad:', error);
    res.status(500).json({ error: 'Error actualizando cantidad' });
  }
};

/**
 * GET /api/codigos-articulos/stock/bajo
 * Obtener artículos con existencia baja (cantidad <= LOW_STOCK_THRESHOLD)
 */
const getArticulosStockBajo = async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT ${ARTICLE_COLUMNS} FROM codigos_articulos
       WHERE activo = true AND cantidad_disponible <= $1
         -- Los artículos con receta no llevan existencia propia: avisan sus insumos.
         AND NOT EXISTS (SELECT 1 FROM articulo_recetas r WHERE r.articulo_id = codigos_articulos.id)
       ORDER BY cantidad_disponible ASC`,
      [LOW_STOCK_THRESHOLD]
    );

    res.status(200).json({
      success: true,
      total: result.rows.length,
      articulos: result.rows
    });
  } catch (error) {
    console.error('Error en getArticulosStockBajo:', error);
    res.status(500).json({ error: 'Error obteniendo artículos con stock bajo' });
  }
};

/**
 * GET /api/codigos-articulos/:id/receta
 * Insumos de la receta con su costo y para cuántas unidades alcanzan.
 */
const getReceta = async (req, res) => {
  try {
    const existe = await pool.query('SELECT id FROM codigos_articulos WHERE id = $1', [req.params.id]);
    if (!existe.rows.length) return res.status(404).json({ error: 'Artículo no encontrado' });
    res.status(200).json({ success: true, receta: await leerReceta(pool, req.params.id) });
  } catch (error) {
    console.error('Error en getReceta:', error);
    res.status(500).json({ error: 'Error obteniendo la receta' });
  }
};

/**
 * PUT /api/codigos-articulos/:id/receta  { insumos: [{ insumoId, cantidad }] }
 * Reemplaza la receta; una lista vacía la quita y el artículo vuelve a llevar existencia propia.
 */
const setReceta = async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const receta = await guardarReceta(client, req.params.id, req.body.insumos);
    await client.query('COMMIT');
    res.status(200).json({
      success: true,
      receta,
      message: receta.insumos.length
        ? `Receta guardada: cuesta Q${receta.costo.toFixed(2)} prepararlo y al venderlo se descuentan sus ${receta.insumos.length} insumos`
        : 'Receta quitada: el artículo vuelve a descontar su propia existencia'
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    if (error.expose) return res.status(error.status).json({ error: error.message });
    console.error('Error en setReceta:', error);
    res.status(500).json({ error: 'Error guardando la receta' });
  } finally {
    if (client) client.release();
  }
};

module.exports = {
  getReceta,
  setReceta,
  getArticulos,
  getArticuloById,
  getFoto,
  setFoto,
  getSiguienteCodigo,
  createArticulo,
  updateArticulo,
  deleteArticulo,
  actualizarCantidad,
  getArticulosStockBajo,
  getNextCodigo
};
