// Pedido del portal mayorista modificado mientras está pendiente de pago (por el cliente en el
// portal o desde gestión): se reemplazan los renglones de la venta y el total, sin duplicarla,
// y el stock se corrige por la diferencia (se devuelve lo anterior y se descuenta lo nuevo).
import { expandirCombos } from './combos.ts'

export type Renglon = { sku: string; nombre: string; cantidad: number; subtotal: number; indice: number | null }

/** Renglones de un aviso de WooCommerce/portal (line_items). */
export function renglonesDeLineItems(lineItems: any[]): Renglon[] {
  return (lineItems ?? []).map((li, pos) => {
    const raw = (li?.meta_data ?? []).find((m: any) => m?.key === 'indice')?.value
    const indice = raw === undefined || raw === null || raw === '' || isNaN(Number(raw)) ? pos : Number(raw)
    return { sku: String(li?.sku ?? ''), nombre: String(li?.name ?? ''), cantidad: Number(li?.quantity) || 1, subtotal: Number(li?.total) || 0, indice }
  })
}

/** Renglones de la respuesta de /order del portal (order.items). */
export function renglonesDePedido(items: any[]): Renglon[] {
  return (items ?? []).map((it, pos) => ({
    sku: String(it?.sku ?? ''), nombre: String(it?.nombre ?? ''), cantidad: Number(it?.cantidad) || 1,
    subtotal: Number(it?.subtotal) || 0, indice: it?.indice == null || isNaN(Number(it.indice)) ? pos : Number(it.indice),
  }))
}

const firma = (rs: { sku: string; cantidad: number; subtotal: number }[]) =>
  rs.map((r) => `${r.sku}|${Number(r.cantidad)}|${Math.round(Number(r.subtotal) * 100)}`).sort().join(';')

/** Datos de "modificado" que manda el portal (meta del aviso o campos de /order). */
export function datosModificacion(src: { editable?: unknown; modificado_en?: unknown; modificado_por?: unknown }) {
  const out: Record<string, unknown> = {}
  if (src.editable !== undefined && src.editable !== null && src.editable !== '') {
    out.origen_editable = src.editable === true || String(src.editable) === '1' || String(src.editable) === 'true'
  }
  const en = String(src.modificado_en ?? '').trim()
  // Hora del portal (Argentina) "YYYY-MM-DD HH:MM:SS"
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(en)) {
    const d = new Date(en.replace(' ', 'T').slice(0, 19) + '-03:00')
    if (!isNaN(d.getTime())) out.modificado_en = d.toISOString()
  }
  const por = String(src.modificado_por ?? '').trim()
  if (por === 'cliente' || por === 'gestion') out.modificado_por = por
  return out
}

/** Guarda editable / modificado (mejor esfuerzo: si falta el SQL no hace nada). */
export async function guardarModificacion(admin: any, ventaId: number | string, datos: Record<string, unknown>) {
  if (!Object.keys(datos).length) return
  await admin.from('ventas').update(datos).eq('id', ventaId).then(() => {}, () => {})
}

async function moverStock(admin: any, itemsCrudos: { producto_id: string | null; cantidad: number }[], signo: 1 | -1) {
  const items = await expandirCombos(admin, itemsCrudos)
  const porProducto: Record<string, number> = {}
  for (const it of items) if (it.producto_id) porProducto[it.producto_id] = (porProducto[it.producto_id] || 0) + Number(it.cantidad)
  const ids = Object.keys(porProducto)
  if (!ids.length) return
  const { data } = await admin.from('productos').select('id, stock_actual').in('id', ids)
  await Promise.all((data ?? []).map((p: any) =>
    admin.from('productos').update({ stock_actual: (Number(p.stock_actual) || 0) + signo * porProducto[p.id] }).eq('id', p.id)))
}

export type EstadoRenglon = { indice: number; produccion: string }

/**
 * Estado de fabricación de un producto que sigue en el pedido después de modificarlo.
 * Misma cantidad o menos: queda como estaba. Más cantidad: si ya estaba listo o en stock,
 * las unidades nuevas faltan hacerlas → vuelve a "a fabricar"; si estaba programado, sigue programado.
 */
export function estadoTrasModificar(anterior: string | null | undefined, cantAntes: number, cantAhora: number): string {
  const est = anterior || 'a_fabricar'
  if (cantAhora <= cantAntes) return est
  return est === 'listo' || est === 'en_stock' ? 'a_fabricar' : est
}

/**
 * Aplica a la venta los productos nuevos del pedido. Solo con la venta pendiente de pago, sin seña,
 * sin saldo cobrado y sin facturas (lo mismo que exige el portal).
 * Los productos que ya estaban se conservan (con su fabricación); solo se agregan los nuevos,
 * se quitan los que ya no están y se corrigen cantidades. Devuelve la fabricación que hay que
 * volver a mandarle al portal (el portal la reinicia al modificar).
 */
export async function reemplazarRenglones(admin: any, ventaId: number | string, renglones: Renglon[], total: number): Promise<{ cambiado: boolean; motivo?: string; estados?: EstadoRenglon[] }> {
  const { data: venta } = await admin.from('ventas')
    .select('id, estado, estado_web, factura_emitida, sena_monto, saldo_cobrado, cobrado_cc').eq('id', ventaId).maybeSingle()
  if (!venta) return { cambiado: false, motivo: 'no existe la venta' }
  if (venta.estado === 'anulado' || venta.estado_web !== 'esperando_pago') return { cambiado: false, motivo: 'no está pendiente de pago' }
  if (venta.factura_emitida || Number(venta.sena_monto) > 0 || venta.saldo_cobrado || Number(venta.cobrado_cc) > 0) return { cambiado: false, motivo: 'ya tiene pago o factura' }
  const { data: facs } = await admin.from('facturas').select('id').eq('venta_id', ventaId).in('estado', ['pendiente', 'emitida']).limit(1)
  if (facs?.length) return { cambiado: false, motivo: 'ya tiene facturas' }

  const { data: viejos, error: errViejos } = await admin.from('venta_items')
    .select('id, producto_id, cantidad, sku, subtotal, produccion, origen_indice').eq('venta_id', ventaId).order('id')
  if (errViejos) throw new Error('No se pudieron leer los productos de la venta: ' + errViejos.message)
  if (!renglones.length || firma(viejos ?? []) === firma(renglones)) {
    return { cambiado: false }
  }

  const stockAntes = (viejos ?? []).map((v: any) => ({ producto_id: v.producto_id, cantidad: Number(v.cantidad) }))
  const skus = [...new Set(renglones.map((r) => r.sku).filter(Boolean))]
  const { data: prods } = skus.length ? await admin.from('productos').select('id, sku').in('sku', skus) : { data: [] as any[] }
  const idPorSku = Object.fromEntries((prods ?? []).map((p: any) => [p.sku, p.id]))

  // Cada producto del pedido nuevo se empareja con el mismo SKU que ya estaba en la venta.
  const usados = new Set<number>()
  const actualizar: { id: number; cambios: Record<string, unknown> }[] = []
  const insertar: Record<string, unknown>[] = []
  const estados: EstadoRenglon[] = []
  for (const r of renglones) {
    const viejo = r.sku ? (viejos ?? []).find((v: any) => v.sku === r.sku && !usados.has(v.id)) : null
    const precio = r.cantidad ? r.subtotal / r.cantidad : r.subtotal
    if (viejo) {
      usados.add(viejo.id)
      const produccion = estadoTrasModificar(viejo.produccion, Number(viejo.cantidad), r.cantidad)
      actualizar.push({ id: viejo.id, cambios: { cantidad: r.cantidad, subtotal: r.subtotal, precio_unitario: precio, descripcion: r.nombre || 'Ítem', origen_indice: r.indice, produccion } })
      if (r.indice != null && produccion !== 'a_fabricar') estados.push({ indice: r.indice, produccion })
    } else {
      const productoId = r.sku ? idPorSku[r.sku] ?? null : null
      insertar.push({
        venta_id: ventaId, tipo: productoId ? 'producto' : 'custom', producto_id: productoId,
        descripcion: r.nombre || 'Ítem', sku: r.sku || '', cantidad: r.cantidad,
        precio_unitario: precio, subtotal: r.subtotal, es_libre: !productoId,
        origen_indice: r.indice, produccion: 'a_fabricar',
      })
    }
  }
  const quitar = (viejos ?? []).filter((v: any) => !usados.has(v.id)).map((v: any) => v.id)

  // Primero se agregan los nuevos: si falla, la venta queda como estaba.
  let insertados: any[] = []
  if (insertar.length) {
    const { data, error } = await admin.from('venta_items').insert(insertar).select('id')
    if (error) throw new Error('No se pudieron agregar los productos nuevos: ' + error.message)
    insertados = data ?? []
  }
  for (const a of actualizar) {
    const { error } = await admin.from('venta_items').update(a.cambios).eq('id', a.id)
    if (error) throw new Error('No se pudo actualizar un producto: ' + error.message)
  }
  if (quitar.length) {
    const { error } = await admin.from('venta_items').delete().in('id', quitar)
    if (error) {
      if (insertados.length) await admin.from('venta_items').delete().in('id', insertados.map((v: any) => v.id))
      throw new Error('No se pudieron quitar los productos sacados: ' + error.message)
    }
  }
  const t = Math.round(Number(total) * 100) / 100
  await admin.from('ventas').update({ total: t, subtotal_items: t }).eq('id', ventaId)

  // Stock: vuelve lo anterior y se descuenta lo nuevo (en total, solo se mueve la diferencia).
  const nuevos = renglones.map((r) => ({ producto_id: r.sku ? idPorSku[r.sku] ?? null : null, cantidad: r.cantidad }))
  await moverStock(admin, stockAntes, 1)
  await moverStock(admin, nuevos, -1)
  return { cambiado: true, estados }
}

/**
 * Le devuelve al portal la fabricación de los productos que siguieron en el pedido
 * (el portal la reinicia al modificar). Mejor esfuerzo: si falla, queda el aviso en el registro.
 */
export async function devolverFabricacionAlPortal(tienda: { url?: string; webhook_secret?: string }, orderId: number, estados: EstadoRenglon[]) {
  if (!estados.length || !tienda?.url || !tienda?.webhook_secret) return
  let base = String(tienda.url).trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(base)) {
    const host = base.split('/')[0].split(':')[0].toLowerCase()
    base = (host === 'localhost' || host === '127.0.0.1' || /\.(local|test|localhost)$/.test(host) ? 'http://' : 'https://') + base
  }
  for (const e of estados) {
    try {
      const res = await fetch(`${base}/wp-json/mayorista/v1/order-item-status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-webhook-secret': tienda.webhook_secret },
        body: JSON.stringify({ order_id: orderId, item: String(e.indice), status: e.produccion }),
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) console.warn('[pedido_items] fabricación al portal', orderId, e, res.status)
    } catch (err) {
      console.warn('[pedido_items] fabricación al portal', orderId, e, err)
    }
  }
}
