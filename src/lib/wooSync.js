import { supabase } from './supabase.js'
import { precioVenta } from './pricing.js'
import { promoParaSync, calcularLineaConPromo, etiquetaOferta } from './promos.js'

// Biblioteca de imágenes compartidas (las que se repiten en todos los
// productos). Se cachea unos segundos para que un re-sync masivo no la pida
// una vez por producto.
let _compartidas = { ts: 0, data: null }
export async function cargarImagenesCompartidas({ force = false } = {}) {
  if (!force && _compartidas.data && Date.now() - _compartidas.ts < 30000) return _compartidas.data
  const { data, error } = await supabase
    .from('imagenes_compartidas').select('id, url').eq('activa', true).order('orden').order('id')
  if (error) return []   // tabla todavía no creada: se sincroniza sin compartidas
  _compartidas = { ts: Date.now(), data: data || [] }
  return _compartidas.data
}

/**
 * Resuelve categorias_web_ids (ids de subcategorías) a sus nombres, para
 * mandarlos como texto en el payload de sync. Usar antes de syncToWoo /
 * syncManyToWoo en cualquier lugar que dispare un re-sync masivo, para no
 * perder las categorías asignadas de cada producto.
 */
export function conCategoriasWeb(producto, subcategorias) {
  return {
    ...producto,
    categorias_web: (producto.categorias_web_ids || [])
      .map(id => subcategorias.find(s => String(s.id) === String(id))?.nombre)
      .filter(Boolean),
  }
}

/**
 * ¿Este producto se publica en esta tienda web?
 * - Tienda con subcategorías elegidas (tienda.subcategorias_ids): van todos los productos de esas subcategorías,
 *   salvo los excluidos a mano (producto.tiendas_excluidas), más los sumados a mano (producto.tiendas_ids).
 * - Tienda sin subcategorías: solo los productos que la tienen tildada (producto.tiendas_ids), como siempre.
 */
export function publicaEnTienda(producto, tienda) {
  const id = String(tienda.id)
  const tildada = (producto.tiendas_ids || []).map(String).includes(id)
  const subs = (tienda.subcategorias_ids || []).map(String)
  if (tienda.tipo !== 'woocommerce' || !subs.length) return tildada
  if ((producto.tiendas_excluidas || []).map(String).includes(id)) return false
  return tildada || subs.includes(String(producto.subcategoria_id))
}

/** ¿La tienda publica por subcategoría? */
export const publicaPorSubcategoria = (tienda) => tienda.tipo === 'woocommerce' && (tienda.subcategorias_ids || []).length > 0

/** Tiendas web activas y conectadas (las que reciben productos). */
const tiendasWeb = (tiendas) => (tiendas || []).filter(t => t.tipo === 'woocommerce' && t.activa && t.url && t.webhook_secret)

/** ¿Va a alguna tienda web? (para armar la lista de "Sincronizar todo" y los re-sync masivos) */
export const vaAAlgunaTienda = (producto, tiendas) => tiendasWeb(tiendas).some(t => publicaEnTienda(producto, t))

/**
 * Despublica (no borra) un SKU en las tiendas indicadas: manda activo=false.
 * Si la tienda no tiene ese SKU, WordPress no hace nada.
 */
export async function despublicarEnTiendas(sku, tiendas) {
  for (const tienda of tiendasWeb(tiendas)) {
    try {
      await fetch(tienda.url.replace(/\/$/, '') + '/wp-json/accel-sync/v1/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-webhook-secret': tienda.webhook_secret },
        body: JSON.stringify({ type: 'UPDATE', record: { sku, activo: false } }),
        signal: AbortSignal.timeout(15000),
      })
    } catch (err) {
      console.warn(`[wooSync] No se pudo despublicar ${sku} en "${tienda.nombre}":`, err.message)
    }
  }
}

/**
 * Envía un producto a todas las tiendas WooCommerce activas donde se publica (ver publicaEnTienda).
 * Se llama en background después de guardar — los errores no interrumpen el flujo.
 *
 * @param {object[]} tiendas  - Tiendas con: id, tipo, activa, url, webhook_secret, lista_id
 * @param {object[]} listas   - Listas de precios completas (para calcular precio por tienda)
 * @param {object}   producto - { sku, nombre, costo_base, imagen_web_url, imagen_url, activo, tiendas_ids }
 * @returns {Promise<boolean>} true si se sincronizó al menos una tienda sin error
 */
export async function syncToWoo({ tiendas, listas, producto, compartidas, antes }) {
  const wooTiendas = tiendasWeb(tiendas).filter(t => publicaEnTienda(producto, t))

  // Si antes se publicaba en una tienda por subcategoría y ahora no (cambió de subcategoría o se excluyó), se despublica.
  if (antes) {
    const salen = tiendasWeb(tiendas).filter(t => publicaPorSubcategoria(t) && publicaEnTienda(antes, t) && !publicaEnTienda(producto, t))
    if (salen.length) await despublicarEnTiendas(antes.sku || producto.sku, salen)
  }

  let ok = true

  // Imágenes compartidas: cada una lleva una `key` fija (shared-<id>) para que
  // WordPress la suba UNA vez a la biblioteca de medios y la reutilice en todos
  // los productos, en vez de descargar una copia por producto y por guardado.
  const usaCompartidas = wooTiendas.length > 0 && producto.usar_imagenes_compartidas !== false
  const listaCompartidas = usaCompartidas ? (compartidas ?? await cargarImagenesCompartidas()) : []
  const sharedGallery = listaCompartidas.map((im, i) => ({ key: `shared-${im.id}`, url: im.url, position: i }))

  for (const tienda of wooTiendas) {
    const lista  = listas.find(l => String(l.id) === String(tienda.lista_id))
    const costo  = Number(producto.costo_base) || 0
    const base   = lista ? precioVenta(costo, lista) : costo
    // Las ofertas "por unidad" (%, $) se reflejan como precio tachado + nuevo
    // precio (regular_price/sale_price). Las "por cantidad" (2x1, 3x2, 2da
    // unidad a %) no cambian el precio — se mandan aparte en `oferta` para
    // que WordPress arme la regla de carrito. `oferta_badge` trae el texto
    // ya armado (ej. "-20%", "2x1") para no tener que recalcularlo allá.
    //
    // Importante: usamos promoParaSync (sin filtro de fecha) y mandamos la
    // fecha de inicio/fin aparte, para que WooCommerce programe la oferta de
    // forma nativa y se active/desactive sola el día que corresponde — si
    // filtráramos acá por fecha, la oferta solo se activaría si justo hay una
    // sincronización ese día puntual.
    const promo = promoParaSync(producto, 'web')
    const esOferta = promo && (promo.tipo === 'descuento_pct' || promo.tipo === 'descuento_monto')
    const precioOferta = esOferta ? calcularLineaConPromo(base, 1, promo).subtotal : null
    const round2 = (n) => Math.round(n * 100) / 100
    const pctOff = esOferta && base > 0 ? Math.round((1 - precioOferta / base) * 100) : null

    const esOfertaPorCantidad = promo && (promo.tipo === 'nxm' || promo.tipo === 'segunda_unidad_pct')
    const ofertaCantidad = esOfertaPorCantidad ? {
      tipo:        producto.promo_tipo,
      valor:       producto.promo_valor,
      lleva:       producto.promo_lleva,
      paga:        producto.promo_paga,
      fecha_desde: producto.promo_fecha_desde || null,
      fecha_hasta: producto.promo_fecha_hasta || null,
    } : null

    const payload = {
      type: 'UPDATE',
      record: {
        sku:              producto.sku,
        name:             producto.nombre,
        description:      producto.descripcion || '',
        // Compatibilidad: precio final (con oferta aplicada, si la hay)
        price:            String(round2(esOferta ? precioOferta : base)),
        // Para que WooCommerce muestre precio tachado + nuevo precio + "Sale!":
        // regular_price = precio de lista, sale_price = precio con oferta
        // (vacío = sin oferta, no tocar el precio regular).
        regular_price:    String(round2(base)),
        sale_price:       esOferta ? String(round2(precioOferta)) : '',
        on_sale:          !!esOferta,
        // Fecha de vigencia de la oferta simple — WooCommerce la programa
        // nativamente (se activa/desactiva sola, sin re-sincronizar).
        sale_price_dates_from: esOferta ? (producto.promo_fecha_desde || null) : null,
        sale_price_dates_to:   esOferta ? (producto.promo_fecha_hasta || null) : null,
        discount_percent: pctOff,
        oferta:           ofertaCantidad,
        oferta_badge:     etiquetaOferta(promo),
        // La foto principal de la web es SOLO la de la pestaña Web. La miniatura del producto (imagen_url) es
        // para Gestión y el portal mayorista: no se usa de respaldo acá.
        image_url:        producto.imagen_web_url || '',
        gallery_urls:     producto.imagenes_web || [],
        video_url:        producto.video_url || '',
        shared_gallery:   sharedGallery,
        categories:       producto.categorias_web || [],
        activo:           producto.activo !== false,
        seo_title:        producto.seo_titulo || '',
        seo_description:  producto.seo_descripcion || '',
        weight:           producto.peso_kg ?? '',
        dimensions: {
          length: producto.paquete_largo ?? '',
          width:  producto.paquete_ancho ?? '',
          height: producto.paquete_alto  ?? '',
        },
      },
    }

    const webhookUrl = tienda.url.replace(/\/$/, '') + '/wp-json/accel-sync/v1/webhook'

    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type':      'application/json',
          'x-webhook-secret':  tienda.webhook_secret,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        console.warn(`[wooSync] ${tienda.nombre} → HTTP ${res.status}`, text)
        ok = false
      } else {
        console.log(`[wooSync] ${tienda.nombre} → OK (SKU: ${producto.sku})`)
      }
    } catch (err) {
      console.warn(`[wooSync] No se pudo conectar con "${tienda.nombre}":`, err.message)
      ok = false
    }
  }

  return ok
}

/**
 * Sincroniza en lote una lista de productos (los que tengan tiendas_ids asignadas).
 * Pensado para re-sincronizaciones masivas: cambio de lista de precios, cambio de
 * precio de un material que afecta a muchos productos, botón "Sincronizar todo", etc.
 * Ejecuta los envíos de a poco (en tandas) para no saturar el servidor de WordPress.
 *
 * @returns {Promise<{ total: number, sincronizados: number, errores: number }>}
 */
export async function syncManyToWoo(productos, { tiendas, listas }, { batchSize = 5 } = {}) {
  const candidatos = (productos || []).filter(p => vaAAlgunaTienda(p, tiendas))
  let sincronizados = 0
  let errores = 0
  const compartidas = candidatos.length ? await cargarImagenesCompartidas({ force: true }) : []

  for (let i = 0; i < candidatos.length; i += batchSize) {
    const tanda = candidatos.slice(i, i + batchSize)
    const resultados = await Promise.all(
      tanda.map(producto =>
        syncToWoo({ tiendas, listas, producto, compartidas }).catch(() => false)
      )
    )
    for (const r of resultados) r ? sincronizados++ : errores++
  }

  return { total: candidatos.length, sincronizados, errores }
}
