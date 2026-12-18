import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/AuthContext'
import { fmtMoney } from '../lib/format'
import { portalApi } from '../lib/portalApi'
import { generarFacturaC } from '../lib/facturaC'
import { facturaParteEnPanel, sincronizarTicketCliente, ticketPedido } from '../lib/documentosCliente'
import { receptorDeCliente, cuitValido, fmtCuit, soloDigitos, NOMBRE_DOC, DOC_CONSUMIDOR, DOC_CUIT, DOC_CUIL, CONDICIONES_IVA } from '../lib/cuit'
import TraerDatosArca from './TraerDatosArca'
import { FACTURAR_PARTES_EN_PRODUCCION, FORMAS_COBRO, DETALLE_FACTURA, CONCEPTOS, resumen, redondear, cargarFacturas, emitirParte, ventaParaFactura, arcaParaFactura, numeroFactura } from '../lib/cobro'

const lbl = { fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.04em' }
const hoy = () => new Date().toLocaleDateString('en-CA')
const fmtFecha = (d) => (d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('es-AR') : '')

const COLS_VENTA = 'id, org_id, numero, fecha, total, canal, cliente_id, cliente_nombre, cliente_telefono, forma_pago, factura_emitida, nro_factura, sena_monto, sena_fecha, sena_forma, saldo_cobrado, saldo_fecha, saldo_forma, cobro_pendiente_portal'
const COLS_PEDIDO = 'id, org_id, codigo, total, cliente_id, cliente_nombre, cliente_telefono, sena_monto, sena_fecha, sena_forma_pago, saldo_cobrado, saldo_fecha, saldo_forma'

/**
 * Seña, saldo y facturación en partes de una venta del portal mayorista (`ventaId`) o de un pedido (`pedidoId`).
 * En los pedidos la seña se carga en su propia pantalla (`editarSena` en false); acá se marca el saldo y se factura.
 */
export default function CobroFacturas({ ventaId = null, pedidoId = null, referencia, titulo = null, editarSena = true, onCambio }) {
  const { orgId } = useAuth()
  const [reg, setReg] = useState(null)
  const [facturas, setFacturas] = useState([])
  const [arca, setArca] = useState(null)
  const [branding, setBranding] = useState(null)
  const [cliente, setCliente] = useState(null)
  const [falta, setFalta] = useState('')          // texto si todavía no se corrió el SQL
  const [cobro, setCobro] = useState(null)        // formulario de seña / saldo
  const [fact, setFact] = useState(null)          // formulario de factura: { concepto, importe, cf, confirmar, solicitudId }
  const [ocupado, setOcupado] = useState(null)
  const [msg, setMsg] = useState(null)
  const [siguiente, setSiguiente] = useState(false)   // false | 'saldo' (recién se cobró el saldo) | 'sena' (recién se cargó la seña)

  const esVenta = !!ventaId
  const esPortal = esVenta && reg?.canal === 'web_mayorista'

  const cargar = useCallback(async () => {
    const consulta = esVenta
      ? supabase.from('ventas').select(COLS_VENTA).eq('id', ventaId).single()
      : supabase.from('pedidos').select(COLS_PEDIDO).eq('id', pedidoId).single()
    const [{ data: r, error }, lista, { data: a }, { data: b }] = await Promise.all([
      consulta,
      cargarFacturas({ ventaId, pedidoId }),
      supabase.from('arca_config').select('user_id, cuit, punto_venta, razon_social, domicilio, iibb, inicio_actividades, modo').eq('user_id', orgId).maybeSingle(),
      supabase.from('branding').select('*').eq('user_id', orgId).maybeSingle(),
    ])
    if (error || lista === null) { setFalta('Para cargar la seña y facturar en partes falta correr supabase_sena_facturas.sql en Supabase.'); return }
    setFalta('')
    setReg(r)
    setFacturas(lista)
    setArca(a ?? null)
    setBranding(b ?? {})
    if (r.cliente_id) {
      const { data: c } = await supabase.from('clientes').select('id, nombre, cuit, cuit_tipo, condicion_iva').eq('id', r.cliente_id).maybeSingle()
      setCliente(c ?? null)
    } else setCliente(null)
    return r
  }, [esVenta, ventaId, pedidoId, orgId])

  useEffect(() => {
    cargar().then((r) => {
      // Un cambio que no llegó al portal se vuelve a mandar al abrir
      if (r?.cobro_pendiente_portal && r.canal === 'web_mayorista') portalApi('order-payment', { venta_id: r.id }).catch(() => {})
    })
  }, [cargar])

  if (falta) return <div style={{ fontSize: 13, color: '#92400e', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 'var(--radius-sm)', padding: '10px 12px' }}>{falta}</div>
  if (!reg) return <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Cargando cobro…</div>

  const modo = arca?.modo === 'produccion' ? 'produccion' : 'homologacion'
  const senaForma = esVenta ? reg.sena_forma : reg.sena_forma_pago
  const r = resumen({ total: reg.total, sena: reg.sena_monto, saldoCobrado: reg.saldo_cobrado, facturas, modo, facturadoAntes: !!reg.factura_emitida })
  const partesFrenadas = modo === 'produccion' && !FACTURAR_PARTES_EN_PRODUCCION
  const pct = r.total > 0 ? Math.min(100, (r.facturado / r.total) * 100) : 0
  const receptorFicha = receptorDeCliente(cliente)

  // Cuánto se facturó de cada parte (seña, saldo o una factura por el total)
  const validas = facturas.filter((f) => f.modo === modo && f.estado !== 'fallida')
  const sumaDe = (concepto) => redondear(validas.filter((f) => f.concepto === concepto).reduce((a, f) => a + Number(f.importe), 0))
  const facturasDe = (concepto) => validas.filter((f) => f.concepto === concepto && f.estado === 'emitida')
  const totalCubierto = !!reg.factura_emitida || (sumaDe('total') > 0 && r.falta === 0)
  const saldoMonto = redondear(Math.max(r.total - r.sena, 0))
  const saldoFacturado = sumaDe('saldo')
  const saldoSinFacturar = redondear(Math.max(Math.min(saldoMonto - saldoFacturado, r.falta), 0))

  const base = { cliente_nombre: reg.cliente_nombre, cliente_telefono: reg.cliente_telefono, forma_pago: null }

  // ── Seña y saldo ───────────────────────────────────────────────────────────
  const abrirCobro = () => setCobro({
    sena: reg.sena_monto ? String(reg.sena_monto) : '', senaForma: senaForma || 'Transferencia', senaFecha: String(reg.sena_fecha ?? '').slice(0, 10) || hoy(),
    saldoCobrado: !!reg.saldo_cobrado, saldoForma: reg.saldo_forma || 'Transferencia', saldoFecha: reg.saldo_fecha || hoy(),
  })

  const guardarCobro = async () => {
    const sena = redondear(cobro.sena)
    if (editarSena && (sena < 0 || sena > r.total)) { setMsg({ tipo: 'error', texto: `La seña tiene que estar entre $0 y el total (${fmtMoney(r.total)}).` }); return }
    setOcupado('cobro'); setMsg(null)
    const recienCobrado = cobro.saldoCobrado && !reg.saldo_cobrado
    const recienSena = editarSena && sena > 0 && sena !== redondear(reg.sena_monto)
    const cambios = {
      saldo_cobrado: cobro.saldoCobrado,
      saldo_fecha: cobro.saldoCobrado ? cobro.saldoFecha : null,
      saldo_forma: cobro.saldoCobrado ? cobro.saldoForma : null,
      ...(editarSena ? { sena_monto: sena, sena_fecha: sena ? cobro.senaFecha : null, sena_forma: sena ? cobro.senaForma : null } : {}),
      ...(esVenta ? { cobro_actualizado: new Date().toISOString(), cobro_pendiente_portal: esPortal } : {}),
    }
    const { error } = await supabase.from(esVenta ? 'ventas' : 'pedidos').update(cambios).eq('id', reg.id)
    if (error) { setOcupado(null); setMsg({ tipo: 'error', texto: 'No se pudo guardar: ' + error.message }); return }
    let texto = 'Cobro guardado.'
    if (esPortal) {
      const p = await portalApi('order-payment', { venta_id: reg.id })
      if (!p.ok) texto = `Cobro guardado. No se pudo avisar al portal (${p.error}): se reintenta al volver a abrir.`
      else if (p.pendiente) texto = 'Cobro guardado. El portal todavía no tiene la versión con seña: se le manda cuando la tenga.'
      else if (p.aplicado === false) texto = 'En el portal había un cambio más nuevo, así que quedó el del portal.'
      else texto = 'Cobro guardado y enviado al portal.'
    }
    setCobro(null); setOcupado(null)
    await cargar()
    if (recienCobrado) setSiguiente('saldo')
    else if (recienSena) { setSiguiente('sena'); setMsg({ tipo: 'ok', texto }) }
    else setMsg({ tipo: 'ok', texto })
    onCambio?.()
  }

  const generarTicket = async () => {
    setOcupado('ticket'); setMsg(null)
    try {
      await ticketPedido(reg.id)
      setMsg({ tipo: 'ok', texto: 'Ticket generado: se bajó el PDF y el cliente lo ve en su panel.' })
      setSiguiente(false)
    } catch (err) {
      setMsg({ tipo: 'error', texto: 'No se pudo generar el ticket: ' + (err.message ?? err) })
    }
    setOcupado(null)
  }

  // ── Facturar ───────────────────────────────────────────────────────────────
  const abrirFactura = (concepto) => {
    setSiguiente(false)
    const sugerido = concepto === 'sena' ? Math.min(r.senaSinFacturar, r.falta) : concepto === 'saldo' ? saldoSinFacturar : r.falta
    setFact({
      concepto, importe: String(sugerido || ''), confirmar: false, solicitudId: crypto.randomUUID(),
      // A quién: consumidor final, el CUIT de la ficha, u otro CUIT escrito ahora
      quien: receptorFicha.docTipo === DOC_CONSUMIDOR ? 'cf' : 'ficha',
      otroTipo: 'CUIT', otroNro: '', otroCond: 'Consumidor Final', otroNombre: '', guardarEnFicha: !!reg.cliente_id,
    })
    setMsg(null)
  }
  const importe = redondear(fact?.importe)
  const errorImporte = !fact ? '' : importe <= 0 ? 'Escribí un importe mayor a cero.' : importe > r.falta ? `No puede superar lo que falta facturar (${fmtMoney(r.falta)}).` : ''
  const receptor = !fact || fact.quien === 'cf' ? { docTipo: DOC_CONSUMIDOR, docNro: '', condIva: 'Consumidor Final' }
    : fact.quien === 'ficha' ? receptorFicha
    : { docTipo: fact.otroTipo === 'CUIL' ? DOC_CUIL : DOC_CUIT, docNro: soloDigitos(fact.otroNro), condIva: fact.otroCond }
  const errorReceptor = fact?.quien === 'otro' && !cuitValido(fact.otroNro) ? `Revisá el ${fact.otroTipo}: tiene que tener 11 números y el último no coincide.` : ''
  const nombreFactura = (fact?.quien === 'otro' && fact.otroNombre.trim()) || reg.cliente_nombre || 'Consumidor Final'

  const emitir = async () => {
    setOcupado('factura'); setMsg(null)
    const res = await emitirParte({ ventaId, pedidoId, concepto: fact.concepto, importe, detalle: DETALLE_FACTURA[fact.concepto](referencia, titulo), receptor, solicitudId: fact.solicitudId, receptorNombre: fact.quien === 'otro' ? fact.otroNombre.trim() : null })
    if (!res.ok) { setOcupado(null); setFact((f) => ({ ...f, confirmar: false })); setMsg({ tipo: 'error', texto: 'No se emitió la factura: ' + res.error }); await cargar(); return }
    const f = res.factura
    // CUIT nuevo: queda en la ficha para la próxima
    if (fact.quien === 'otro' && fact.guardarEnFicha && reg.cliente_id) {
      await supabase.from('clientes').update({ cuit: receptor.docNro, cuit_tipo: fact.otroTipo, condicion_iva: receptor.condIva }).eq('id', reg.cliente_id)
    }
    // Copia para el panel del cliente y aviso al portal. Si fallan, la factura ya está emitida igual.
    if (arca) await facturaParteEnPanel({ factura: f, base, clienteId: reg.cliente_id, arcaConfig: arca, branding, orgId })
    if (esVenta && f.modo === 'produccion') await sincronizarTicketCliente(reg.id)
    if (esPortal && f.modo === 'produccion') await portalApi('order-payment', { venta_id: reg.id, solo_facturas: true }).catch(() => {})
    setFact(null); setOcupado(null)
    await cargar()
    setMsg({ tipo: 'ok', texto: `Factura C ${numeroFactura(f)} emitida por ${fmtMoney(f.importe)}.` })
    onCambio?.()
  }

  const puedeFacturar = r.falta > 0 && !reg.factura_emitida && (!partesFrenadas || r.facturado === 0)

  const bajar = (f) => generarFacturaC({ venta: ventaParaFactura(f, base), arcaConfig: arcaParaFactura(f, arca ?? {}), branding: branding ?? {}, download: true })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {/* Cobro */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <div style={lbl}>Total del pedido</div>
        <strong style={{ fontSize: 18 }}>{fmtMoney(r.total)}</strong>
      </div>
      <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
        {[
          {
            id: 'sena', nombre: 'Seña', monto: r.sena,
            cobro: r.sena > 0 ? { ok: true, texto: ['Cobrada', fmtFecha(reg.sena_fecha), senaForma].filter(Boolean).join(' · ') } : { ok: null, texto: 'Sin seña' },
            facturado: r.sena - r.senaSinFacturar, sinFacturar: r.senaSinFacturar, nros: facturasDe('sena'),
          },
          {
            id: 'saldo', nombre: 'Saldo', monto: saldoMonto,
            cobro: reg.saldo_cobrado ? { ok: true, texto: ['Cobrado', fmtFecha(reg.saldo_fecha), reg.saldo_forma].filter(Boolean).join(' · ') } : { ok: false, texto: 'Falta cobrar' },
            facturado: saldoFacturado, sinFacturar: saldoSinFacturar, nros: facturasDe('saldo'),
          },
        ].filter((p) => p.monto > 0 || p.id === 'saldo').map((p, i) => {
          const factura = totalCubierto
            ? { color: '#15803d', texto: 'Incluida en la factura del total' }
            : p.sinFacturar <= 0 && p.monto > 0
              ? { color: '#15803d', texto: 'Facturada' + (p.nros.length ? ' · N° ' + p.nros.map(numeroFactura).join(', ') : '') }
              : p.facturado > 0
                ? { color: '#b45309', texto: `Facturado ${fmtMoney(p.facturado)} · falta ${fmtMoney(p.sinFacturar)}` }
                : { color: '#b45309', texto: 'Sin facturar' }
          const puede = arca && !fact && !totalCubierto && !partesFrenadas && p.sinFacturar > 0 && r.falta > 0
          return (
            <div key={p.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(118px, auto) minmax(0, 1fr) minmax(0, 1fr) auto', gap: 10, alignItems: 'center', padding: '10px 12px', fontSize: 13, borderTop: i ? '1px solid var(--border)' : 'none' }}>
              <div>
                <div style={{ fontWeight: 600 }}>{p.nombre}</div>
                <div className="num" style={{ fontSize: 14, whiteSpace: 'nowrap' }}>{fmtMoney(p.monto)}</div>
              </div>
              <div style={{ color: p.cobro.ok ? '#15803d' : p.cobro.ok === false ? '#b45309' : 'var(--text-muted)' }}>{p.cobro.texto}</div>
              <div style={{ color: factura.color }}>{factura.texto}</div>
              <div>{puede && <button className="btn btn-sm" onClick={() => abrirFactura(p.id === 'saldo' && r.facturado === 0 && r.sena === 0 ? 'total' : p.id)}>Facturar</button>}</div>
            </div>
          )
        })}
      </div>

      {cobro ? (
        <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {editarSena && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
              <label><div style={lbl}>Seña ($)</div><input className="input" type="number" min={0} value={cobro.sena} onChange={(e) => setCobro((c) => ({ ...c, sena: e.target.value }))} /></label>
              <label><div style={lbl}>Forma</div><select className="select" value={cobro.senaForma} onChange={(e) => setCobro((c) => ({ ...c, senaForma: e.target.value }))}>{FORMAS_COBRO.map((f) => <option key={f}>{f}</option>)}</select></label>
              <label><div style={lbl}>Fecha</div><input className="input" type="date" value={cobro.senaFecha} onChange={(e) => setCobro((c) => ({ ...c, senaFecha: e.target.value }))} /></label>
            </div>
          )}
          {editarSena && <div style={{ fontSize: 13 }}>Saldo: <strong>{cobro.saldoCobrado ? 'cobrado' : fmtMoney(Math.max(r.total - redondear(cobro.sena), 0))}</strong></div>}
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600 }}>
            <input type="checkbox" checked={cobro.saldoCobrado} onChange={(e) => setCobro((c) => ({ ...c, saldoCobrado: e.target.checked }))} /> Saldo cobrado
          </label>
          {cobro.saldoCobrado && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <label><div style={lbl}>Forma</div><select className="select" value={cobro.saldoForma} onChange={(e) => setCobro((c) => ({ ...c, saldoForma: e.target.value }))}>{FORMAS_COBRO.map((f) => <option key={f}>{f}</option>)}</select></label>
              <label><div style={lbl}>Fecha</div><input className="input" type="date" value={cobro.saldoFecha} onChange={(e) => setCobro((c) => ({ ...c, saldoFecha: e.target.value }))} /></label>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-sm" onClick={() => setCobro(null)} disabled={!!ocupado}>Cancelar</button>
            <button className="btn btn-sm btn-primary" onClick={guardarCobro} disabled={!!ocupado}>{ocupado === 'cobro' ? 'Guardando…' : 'Guardar cobro'}</button>
          </div>
        </div>
      ) : (
        <div><button className="btn btn-sm" onClick={abrirCobro} disabled={!!ocupado}>{editarSena ? 'Cargar seña y saldo' : 'Marcar saldo cobrado'}</button></div>
      )}

      {siguiente === 'sena' && arca && !partesFrenadas && !reg.factura_emitida && r.senaSinFacturar > 0 && r.falta > 0 && (
        <div role="status" style={{ border: '1px solid var(--border)', background: 'var(--accent-tenue)', borderRadius: 'var(--radius-sm)', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontWeight: 600 }}>Seña de {fmtMoney(r.sena)} guardada. ¿La facturás ahora?</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-sm btn-primary" onClick={() => abrirFactura('sena')}>
              Facturar la seña ({fmtMoney(Math.min(r.senaSinFacturar, r.falta))})
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => setSiguiente(false)}>Más tarde</button>
          </div>
        </div>
      )}

      {siguiente === 'saldo' && (
        <div role="status" style={{ border: '1px solid #86efac', background: '#f0fdf4', color: '#14532d', borderRadius: 'var(--radius-sm)', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <div style={{ fontWeight: 700, color: '#15803d' }}>✓ Saldo cobrado. ¿Qué sigue?</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {puedeFacturar && (
              <button className="btn btn-sm btn-primary" onClick={() => abrirFactura(r.facturado > 0 ? 'saldo' : 'total')}>
                Facturar {r.facturado > 0 ? 'el saldo' : 'el total'} ({fmtMoney(r.falta)})
              </button>
            )}
            {!esVenta && (
              <button className="btn btn-sm" onClick={generarTicket} disabled={!!ocupado}>{ocupado === 'ticket' ? 'Generando…' : 'Generar ticket'}</button>
            )}
            <button className="btn btn-sm btn-ghost" onClick={() => setSiguiente(false)}>Listo, nada más</button>
          </div>
          {!puedeFacturar && r.falta === 0 && <div style={{ fontSize: 12, color: '#4b5563' }}>Ya está todo facturado.</div>}
        </div>
      )}

      {/* Facturación */}
      <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          <div style={lbl}>Facturación</div>
          <div style={{ fontSize: 13 }}>Facturado <strong>{fmtMoney(r.facturado)}</strong> de {fmtMoney(r.total)} · Falta <strong style={{ color: r.falta > 0 ? '#b45309' : '#15803d' }}>{fmtMoney(r.falta)}</strong></div>
        </div>
        <div style={{ height: 6, background: 'var(--bg-muted)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }} aria-hidden="true">
          <div style={{ width: `${pct}%`, height: '100%', background: r.falta > 0 ? '#f59e0b' : '#16a34a' }} />
        </div>
        {modo === 'homologacion' && (
          <div style={{ fontSize: 12, color: '#92400e', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 'var(--radius-sm)', padding: '6px 10px' }}>
            Modo prueba (homologación): estas facturas no tienen validez fiscal y no van al panel del cliente ni al portal.
          </div>
        )}
        {reg.factura_emitida && <div style={{ fontSize: 13 }}>Ya tiene una factura por el total (N° {String(reg.nro_factura ?? '').padStart(8, '0')}).</div>}
        {facturas.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {facturas.map((f) => (
              <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', opacity: f.estado === 'fallida' ? 0.6 : 1 }}>
                <span style={{ fontWeight: 700, minWidth: 44 }}>{CONCEPTOS[f.concepto]}</span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  {f.estado === 'emitida' ? `Factura C ${numeroFactura(f)} · ${fmtFecha(f.fecha)}` : f.estado === 'pendiente' ? 'Emitiéndose…' : `No se emitió: ${f.error || 'ARCA la rechazó'}`}
                  {f.modo === 'homologacion' && <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, color: '#92400e' }}>PRUEBA</span>}
                </span>
                <strong>{fmtMoney(f.importe)}</strong>
                {f.estado === 'emitida' && <button className="btn btn-sm btn-ghost" onClick={() => bajar(f)} title="Bajar PDF">PDF</button>}
              </div>
            ))}
          </div>
        )}

        {!arca ? (
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Para facturar, cargá los datos de ARCA en Configuración.</div>
        ) : fact ? (
          <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontWeight: 700, fontSize: 14 }}>Facturar {CONCEPTOS[fact.concepto].toLowerCase()}</div>
            <label><div style={lbl}>Importe ($)</div>
              <input className="input" type="number" min={0} step="0.01" value={fact.importe} disabled={fact.confirmar || (partesFrenadas && fact.concepto === 'total')}
                onChange={(e) => setFact((f) => ({ ...f, importe: e.target.value }))} style={{ maxWidth: 180, fontSize: 15, fontWeight: 700 }} /></label>
            {errorImporte && <div style={{ fontSize: 12, color: '#dc2626' }}>{errorImporte}</div>}
            <div style={{ fontSize: 13 }}>Detalle: <strong>{DETALLE_FACTURA[fact.concepto](referencia, titulo)}</strong></div>
            <div style={{ fontSize: 13 }}>
              A nombre de: <strong>{nombreFactura}</strong>
              {' · '}{receptor.docTipo === DOC_CONSUMIDOR ? 'Consumidor Final' : `${NOMBRE_DOC[receptor.docTipo]} ${fmtCuit(receptor.docNro) || '—'} · ${receptor.condIva}`}
            </div>
            <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 13 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="radio" checked={fact.quien === 'cf'} disabled={fact.confirmar} onChange={() => setFact((f) => ({ ...f, quien: 'cf' }))} /> Consumidor final
              </label>
              {cuitValido(cliente?.cuit) && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="radio" checked={fact.quien === 'ficha'} disabled={fact.confirmar} onChange={() => setFact((f) => ({ ...f, quien: 'ficha' }))} /> {NOMBRE_DOC[receptorFicha.docTipo]} de la ficha ({fmtCuit(receptorFicha.docNro)})
                </label>
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="radio" checked={fact.quien === 'otro'} disabled={fact.confirmar} onChange={() => setFact((f) => ({ ...f, quien: 'otro' }))} /> {cuitValido(cliente?.cuit) ? 'Otro CUIT' : 'Con CUIT o CUIL'}
              </label>
            </div>
            {fact.quien === 'otro' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, background: 'var(--bg-muted)', borderRadius: 'var(--radius-sm)', padding: 10 }}>
                <div style={{ display: 'grid', gridTemplateColumns: '90px 1fr', gap: 8 }}>
                  <label><div style={lbl}>Documento</div>
                    <select className="input" value={fact.otroTipo} disabled={fact.confirmar} onChange={(e) => setFact((f) => ({ ...f, otroTipo: e.target.value }))}>
                      <option>CUIT</option><option>CUIL</option>
                    </select></label>
                  <label><div style={lbl}>Número</div>
                    <input className="input" inputMode="numeric" placeholder="Ej: 20-12345678-6" value={fact.otroNro} disabled={fact.confirmar}
                      onChange={(e) => setFact((f) => ({ ...f, otroNro: e.target.value }))} /></label>
                </div>
                {fact.otroNro.trim() && errorReceptor && <div style={{ fontSize: 12, color: '#dc2626' }}>{errorReceptor}</div>}
                {!fact.confirmar && (
                  <TraerDatosArca cuit={fact.otroNro} onDatos={(d) => setFact((f) => ({
                    ...f, otroNombre: d.nombre || f.otroNombre, otroCond: CONDICIONES_IVA.includes(d.condicion_iva) ? d.condicion_iva : f.otroCond,
                  }))} />
                )}
                <label><div style={lbl}>Nombre o razón social en la factura</div>
                  <input className="input" value={fact.otroNombre} placeholder={reg.cliente_nombre || ''} disabled={fact.confirmar}
                    onChange={(e) => setFact((f) => ({ ...f, otroNombre: e.target.value }))} /></label>
                <label><div style={lbl}>Condición frente al IVA</div>
                  <select className="input" value={fact.otroCond} disabled={fact.confirmar} onChange={(e) => setFact((f) => ({ ...f, otroCond: e.target.value }))}>
                    {CONDICIONES_IVA.map((v) => <option key={v}>{v}</option>)}
                  </select></label>
                {reg.cliente_id && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                    <input type="checkbox" checked={fact.guardarEnFicha} disabled={fact.confirmar} onChange={(e) => setFact((f) => ({ ...f, guardarEnFicha: e.target.checked }))} /> Guardar este {fact.otroTipo} en la ficha del cliente
                  </label>
                )}
              </div>
            )}
            {fact.confirmar ? (
              <div style={{ background: modo === 'produccion' ? '#fef2f2' : '#fffbeb', border: `1px solid ${modo === 'produccion' ? '#fecaca' : '#fcd34d'}`, color: modo === 'produccion' ? '#7f1d1d' : '#78350f', borderRadius: 'var(--radius-sm)', padding: '8px 10px', fontSize: 13 }}>
                Se emite en ARCA {modo === 'produccion' ? <strong>en producción (factura real)</strong> : 'en homologación (de prueba)'} una Factura C por <strong>{fmtMoney(importe)}</strong>. Una vez emitida no se puede anular desde el programa.
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
                  <button className="btn btn-sm" onClick={() => setFact((f) => ({ ...f, confirmar: false }))} disabled={!!ocupado}>Volver</button>
                  <button className="btn btn-sm btn-primary" onClick={emitir} disabled={!!ocupado}>{ocupado === 'factura' ? 'Enviando a ARCA…' : 'Confirmar y emitir'}</button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button className="btn btn-sm" onClick={() => setFact(null)}>Cancelar</button>
                <button className="btn btn-sm btn-primary" disabled={!!errorImporte || !!errorReceptor} onClick={() => setFact((f) => ({ ...f, confirmar: true }))}>Emitir factura</button>
              </div>
            )}
          </div>
        ) : r.falta > 0 && !reg.factura_emitida && partesFrenadas ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {r.facturado === 0 && <div><button className="btn btn-sm" onClick={() => abrirFactura('total')}>Facturar el total</button></div>}
            <div style={{ fontSize: 12, color: 'var(--text-muted)', background: 'var(--bg-muted)', borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>
              Facturar la seña y el saldo por separado se habilita cuando tu contador confirme cómo se describe cada factura.
            </div>
          </div>
        ) : r.falta > 0 && !reg.factura_emitida && r.facturado === 0 && r.sena > 0 ? (
          <div><button className="btn btn-sm btn-ghost" onClick={() => abrirFactura('total')}>O facturar todo junto ({fmtMoney(r.falta)})</button></div>
        ) : null}
      </div>

      {msg && <div style={{ fontSize: 13, color: msg.tipo === 'error' ? '#dc2626' : '#15803d' }}>{msg.texto}</div>}
    </div>
  )
}
