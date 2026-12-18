// Factura C automática de una venta de Mercado Libre cuando ML la marca como despachada.
// Solo si el negocio lo activó (ml_cuentas.facturar_al_despachar) y ARCA está en producción.
// El PDF lo arma el programa y lo sube a la venta de ML (no se puede armar acá).
import { accesoArca, ultimoNro, emitirFactura, fechaHoyARCCYYMMDD, fechaISO, condicionIvaId, consultarPadron } from './arca.ts'
import { mlFetch } from './ml.ts'
import { sendPushToOrg } from './webpush.ts'

const fmtMoney = (n: number) => '$ ' + n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const DOC_CUIT = 80
const DOC_CUIL = 86
const DOC_DNI = 96
const DOC_CONSUMIDOR = 99
const NOMBRE_COND: Record<number, string> = { 1: 'Responsable Inscripto', 4: 'IVA Exento', 5: 'Consumidor Final', 6: 'Responsable Monotributo' }

export async function facturarVentaML(admin: any, org: string, ventaId: number, orderId: number | string) {
  const { data: cuenta } = await admin.from('ml_cuentas').select('facturar_al_despachar').eq('org_id', org).maybeSingle()
  if (!cuenta?.facturar_al_despachar) return

  // Se "toma" la venta: si llegan dos avisos a la vez (orden y envío), factura uno solo.
  const { data: venta } = await admin.from('ventas')
    .update({ ml_facturando: new Date().toISOString(), ml_factura_error: null })
    .eq('id', ventaId).eq('org_id', org).eq('factura_emitida', false).is('ml_facturando', null)
    .select('id, total, cliente_nombre').maybeSingle()
  if (!venta) return

  // Si un error deja la venta tomada, no se reintenta sola: se factura a mano desde la venta
  // (así nunca sale dos veces si ARCA llegó a autorizarla).
  const fallar = async (texto: string, liberar = false) => {
    await admin.from('ventas').update({ ml_factura_error: texto, ...(liberar ? { ml_facturando: null } : {}) }).eq('id', ventaId)
    await sendPushToOrg(admin, org, {
      title: 'Venta de Mercado Libre sin facturar',
      body: `${venta.cliente_nombre || 'Venta'} · ${fmtMoney(Number(venta.total))}: ${texto}`,
      url: '/tiendas', tag: 'factura-ml-' + ventaId,
    }).catch(() => {})
  }

  try {
    const { data: partes } = await admin.from('facturas').select('id').eq('venta_id', ventaId).in('estado', ['pendiente', 'emitida']).limit(1)
    if (partes?.length) return await fallar('ya tiene facturas cargadas a mano.', true)

    const a = await accesoArca(admin, org)
    if (a.homo) return await fallar('ARCA está en modo prueba: no se factura sola.', true)

    // Comprador: con DNI va a su nombre; con CUIT/CUIL, con la condición frente al IVA que informa ML
    // (TAX_TYPE es el mismo código de ARCA) o, si no la manda, la de la constancia de ARCA.
    const bi = await mlFetch(admin, org, `/orders/${orderId}/billing_info`)
    const info = bi.data?.billing_info ?? {}
    const extra: Record<string, string> = Object.fromEntries((info.additional_info ?? []).map((x: any) => [x.type, String(x.value ?? '')]))
    const tipoDoc = String(info.doc_type ?? extra.DOC_TYPE ?? '').toUpperCase()
    const nroDoc = String(info.doc_number ?? extra.DOC_NUMBER ?? '').replace(/\D/g, '')
    const conCuit = tipoDoc === 'CUIT' || tipoDoc === 'CUIL' || nroDoc.length === 11
    let docTipo = DOC_CONSUMIDOR, docNro = '0', condId: number | null = 5
    if (conCuit) {
      if (nroDoc.length !== 11) return await fallar('el CUIT que cargó el comprador no es válido: facturala a mano desde la venta.', true)
      docTipo = tipoDoc === 'CUIL' ? DOC_CUIL : DOC_CUIT
      docNro = nroDoc
      const codigoML = Number(extra.TAX_TYPE)
      condId = [1, 4, 5, 6].includes(codigoML) ? codigoML : condicionIvaId(extra.TAXPAYER_TYPE_ID)
      if (!condId) {
        try { condId = condicionIvaId((await consultarPadron(admin, org, nroDoc)).condicion_iva) } catch { condId = null }
      }
      if (!condId) return await fallar('no se pudo saber la condición frente al IVA del comprador con CUIT: facturala a mano desde la venta.', true)
    } else if (tipoDoc === 'DNI' && nroDoc.length >= 7) {
      docTipo = DOC_DNI
      docNro = nroDoc
    }

    const total = Math.round(Number(venta.total) * 100) / 100
    const nro = (await ultimoNro(a.wsfeUrl, a.token, a.sign, a.cuit, a.ptoVta, 11)) + 1
    const fecha = fechaHoyARCCYYMMDD()
    const r = await emitirFactura({
      url: a.wsfeUrl, token: a.token, sign: a.sign, cuit: a.cuit, ptoVta: a.ptoVta, cbteTipo: 11,
      concepto: a.cfg.concepto ?? 1, docTipo, docNro, importe: total, fecha, nroFactura: nro, condIvaId: condId,
    })
    const { error } = await admin.from('ventas').update({
      cae: r.cae, cae_vto: r.caeVto, nro_factura: r.nroFactura, factura_emitida: true, comprobante: 'factura_c',
      factura_fecha: fechaISO(fecha), factura_doc_tipo: docTipo, factura_doc_nro: docTipo === DOC_CONSUMIDOR ? null : docNro,
      factura_cond_iva: NOMBRE_COND[condId ?? 5] ?? 'Consumidor Final', ml_facturando: null, ml_factura_error: null,
    }).eq('id', ventaId)
    // ARCA ya la autorizó: si no se pudo guardar, queda en el registro para recuperarla.
    if (error) console.error('[ml-facturar] CAE sin guardar', ventaId, r, error)
  } catch (err) {
    console.warn('[ml-facturar]', ventaId, err)
    await fallar('no se pudo facturar (' + (err instanceof Error ? err.message : String(err)).slice(0, 200) + '). Revisala y facturala a mano.')
  }
}
