import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/AuthContext'
import { fmtMoney } from '../../lib/format'
import VentaDetalle from '../Ventas/VentaDetalle'
import ImageThumb from '../../components/ImageThumb'
import WooPanel from './woo/WooPanel'
import MercadoLibrePanel from './MercadoLibrePanel'
import ClientesPortal from './ClientesPortal'
import CobroFacturas from '../../components/CobroFacturas'
import EditarPedido from './EditarPedido'
import { portalApi, imprimirEtiqueta, ventanaPreparando, ventanaError } from '../../lib/portalApi'
import {
  ESTADOS_WEB, FASES, estadoWebDe, ordenWooId, perteneceATienda,
  cambiarEstadoWeb, cargarItemsDeVentas, cargarItemsPedidos, estadisticasClientes, guardarComoCliente,
  eliminarPedidosCancelados, ESTADOS_PRODUCCION, resumenProduccion,
} from '../../lib/pedidosWeb'
import TiendaLogo from '../../components/TiendaLogo'
import { TIPOS_TIENDA, ORDEN_TIPOS } from '../../lib/tiendas'

const FORMA_LABEL = {
  efectivo: 'Efectivo', debito: 'Débito', credito: 'Crédito',
  transferencia: 'Transferencia', cuenta_corriente: 'Cta. corriente',
}

const COLUMNAS_BASE = 'id, numero, canal, fecha, hora, created_at, cliente_id, cliente_nombre, cliente_email, cliente_telefono, cliente_direccion, total, forma_pago, estado, estado_web, origen_estado, origen_pago, origen_ref, tienda_id, factura_emitida, notas'
// Datos del pedido del portal mayorista (supabase_mayorista_pedidos.sql)
const CLAVE_PAPEL = 'mayorista_etiqueta_papel'

// Bultos de la etiqueta (supabase_etiqueta_bultos.sql): si falta la columna se carga sin ella
const COL_BULTOS = ', etiqueta_bultos'
const COLUMNAS = COLUMNAS_BASE + ', sena_monto, saldo_cobrado, origen_numero, origen_logistica, origen_tracking, origen_tracking_url, origen_estado_portal, cliente_dni, cliente_empresa, cliente_direccion_envio, contacto_preferido, origen_editable, modificado_en, modificado_por'

// Número con el que se reconoce el pedido: el del portal (2026-0014) o el de WooCommerce (#123)
const numeroPedido = (v) => v.origen_numero ? `Pedido ${v.origen_numero}` : ordenWooId(v) ? `Pedido #${ordenWooId(v)}` : `Venta N° ${v.numero}`

const ESTADO_PORTAL = {
  pendiente: 'Pendiente', confirmado: 'Confirmado', en_produccion: 'En producción',
  despachado: 'Despachado', cancelado: 'Cancelado',
}

const fmtFecha = (f) => (f ? f.slice(0, 10).split('-').reverse().join('/') : '—')

function Badge({ children, color, bg }) {
  return (
    <span style={{
      display: 'inline-block', fontSize: 11, fontWeight: 700, padding: '2px 8px',
      borderRadius: 'var(--radius-sm)', background: bg, color, whiteSpace: 'nowrap',
    }}>{children}</span>
  )
}

// Qué se puede hacer con un pedido según la fase en la que está.
// Facturar y despachar recién se habilitan cuando el pedido está listo.
const SIGUIENTE = {
  esperando_pago: { a: 'en_preparacion', label: 'Confirmar pago' },
  en_preparacion: { a: 'listo',          label: 'Marcar listo para despachar' },
  listo:          { a: 'completado',     label: 'Marcar despachado' },
}

// Pasos de un pedido del portal mayorista: qué está hecho y qué sigue.
function PasosPedido({ v, e, fact, prod, onFacturar }) {
  const despachado = e === 'completado'
  const listo = despachado || e === 'listo' || !!prod?.todoListo
  const pasos = [
    { id: 'sena', titulo: 'Seña', hecho: Number(v.sena_monto) > 0 || !!v.saldo_cobrado, opcional: true,
      ayuda: 'Si el cliente dejó seña, cargala abajo en "Seña, saldo y facturas" y facturala.' },
    { id: 'fab', titulo: 'Fabricación', hecho: listo,
      detalle: prod && !listo ? `${prod.listos} de ${prod.total} listos` : null,
      ayuda: 'Marcá cada producto como listo (o usá "Marcar todos como") en la lista de productos.' },
    { id: 'saldo', titulo: 'Cobrar saldo', hecho: !!v.saldo_cobrado,
      ayuda: 'Cuando el cliente pague el resto, tocá "Cargar seña y saldo" y marcá "Saldo cobrado".' },
    { id: 'fact', titulo: 'Facturar', hecho: fact.completa,
      detalle: !fact.completa && fact.monto > 0 ? `falta ${fmtMoney(fact.falta)}` : null,
      ayuda: fact.monto > 0 ? 'Ya facturaste una parte: facturá lo que falta.' : 'Facturá el pedido, todo junto o por partes.',
      accion: !fact.completa ? { texto: fact.monto > 0 ? 'Facturar lo que falta' : 'Ir a facturar', fn: onFacturar } : null },
    { id: 'desp', titulo: 'Despachar', hecho: despachado,
      ayuda: 'Con todo listo, tocá "Despachar" y cargá el seguimiento si lo tenés.' },
  ]
  // La seña es opcional: si ya se avanzó a un paso posterior, no se pide.
  const siguiente = pasos.find((p, i) => !p.hecho && !(p.opcional && pasos.slice(i + 1).some((q) => q.hecho)))
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap' }}>
        {pasos.map((p, i) => {
          const actual = siguiente?.id === p.id
          const saltado = !p.hecho && p.opcional && !actual
          return (
            <div key={p.id} style={{
              flex: '1 1 110px', padding: '8px 10px', fontSize: 12, borderLeft: i ? '1px solid var(--border)' : 'none',
              background: actual ? 'var(--bg-muted)' : 'transparent',
            }}>
              <div style={{ fontWeight: 700, color: p.hecho ? '#15803d' : actual ? 'var(--text)' : 'var(--text-muted)' }}>
                {p.hecho ? '✓ ' : `${i + 1}. `}{p.titulo}
              </div>
              <div style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                {p.hecho ? 'Hecho' : saltado ? 'Sin seña' : p.detalle || (actual ? 'Sigue esto' : 'Pendiente')}
              </div>
            </div>
          )
        })}
      </div>
      {siguiente ? (
        <div style={{ borderTop: '1px solid var(--border)', padding: '10px 12px', display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', fontSize: 13 }}>
          <span><strong>Próximo paso:</strong> {siguiente.ayuda}</span>
          {siguiente.accion && <button className="btn btn-sm btn-primary" onClick={siguiente.accion.fn}>{siguiente.accion.texto}</button>}
        </div>
      ) : (
        <div style={{ borderTop: '1px solid var(--border)', padding: '10px 12px', fontSize: 13, color: '#15803d', fontWeight: 600 }}>Pedido completo: cobrado, facturado y despachado.</div>
      )}
    </div>
  )
}

// Foto + código + cantidad de cada producto del pedido
function ItemsPedido({ items, grande = false, onProduccion = null, ocupado = false }) {
  if (!items) return <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Cargando productos…</div>
  if (!items.length) return <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Este pedido no tiene productos cargados.</div>
  const foto = grande ? 76 : 48
  const sinIndice = !!onProduccion && items.some(i => i.indice == null)
  return (
    <div style={{ display: 'flex', flexDirection: grande ? 'column' : 'row', gap: grande ? 10 : 8, flexWrap: 'wrap' }}>
      {sinIndice && (
        <div style={{ fontSize: 12, color: '#78350f', background: '#fef3c7', borderRadius: 'var(--radius-sm)', padding: '6px 10px', width: '100%' }}>
          Para cambiar la fabricación de este pedido tocá primero «Actualizar desde el portal».
        </div>
      )}
      {items.map(it => (
        <div key={it.id} style={{
          display: 'flex', gap: 10, alignItems: 'center',
          ...(grande
            ? { padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--surface)' }
            : { padding: '4px 10px 4px 4px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg)' }),
        }}>
          {it.imagen ? (
            <ImageThumb src={it.imagen} size={foto} radius={6} alt={it.descripcion} />
          ) : (
            <div style={{ width: foto, height: foto, borderRadius: 'var(--radius-sm)', background: 'var(--bg-muted)', color: 'var(--text-muted)', fontSize: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', flexShrink: 0 }}>
              Sin foto
            </div>
          )}
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: grande ? 15 : 13 }}>{it.codigo || 'Sin código'}</span>
              {ESTADOS_PRODUCCION[it.produccion] && (
                <span style={{ fontSize: 10, fontWeight: 700, padding: '1px 7px', borderRadius: 'var(--radius-sm)', color: ESTADOS_PRODUCCION[it.produccion].color, background: ESTADOS_PRODUCCION[it.produccion].bg }}>
                  {ESTADOS_PRODUCCION[it.produccion].label}
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: grande ? 'normal' : 'nowrap', maxWidth: grande ? 'none' : 170 }}>{it.descripcion}</div>
            {onProduccion && it.indice != null && (
              <select className="input" style={{ marginTop: 5, padding: '3px 8px', fontSize: 12, width: 'auto' }}
                disabled={ocupado} value={it.produccion || ''}
                onChange={e => e.target.value && onProduccion(it.indice, e.target.value)}>
                {!it.produccion && <option value="">Fabricación…</option>}
                {Object.entries(ESTADOS_PRODUCCION).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
              </select>
            )}
          </div>
          <div style={{ fontWeight: 800, fontSize: grande ? 22 : 16, color: 'var(--primary)', flexShrink: 0 }}>×{it.cantidad}</div>
        </div>
      ))}
    </div>
  )
}

function Kpi({ label, value, sub, color }) {
  return (
    <div style={{ flex: '1 1 150px', padding: '12px 14px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--surface)' }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color: color || 'var(--text)', marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 1 }}>{sub}</div>}
    </div>
  )
}

export default function Tiendas() {
  const { orgId } = useAuth()
  const [tiendas, setTiendas]   = useState([])
  const [ventas, setVentas]     = useState([])
  const [facturadoVenta, setFacturadoVenta] = useState({})   // venta_id → importe facturado (seña + saldo + total)
  const [loading, setLoading]   = useState(true)
  const [errorSql, setErrorSql] = useState('')
  const [sel, setSel]           = useState('todas')       // 'todas' o id de tienda
  const [tab, setTab]           = useState('pedidos')     // 'pedidos' | 'clientes'
  const [filtro, setFiltro]     = useState('todos')
  const [q, setQ]               = useState('')
  const [limite, setLimite]     = useState(60)
  const [trabajando, setTrabajando] = useState(null)
  const [msg, setMsg]           = useState(null)
  const [detalleId, setDetalleId] = useState(null)
  const [pedidoId, setPedidoId]   = useState(null)        // pedido abierto en el detalle
  const [itemsPedido, setItemsPedido] = useState({})      // { [ventaId]: renglones con foto y código }
  const [versionItems, setVersionItems] = useState(0)     // sube cuando el portal avisa un cambio
  const versionVista = useRef(0)
  const [items, setItems]       = useState([])
  const [cargandoItems, setCargandoItems] = useState(false)
  const [grupoSel, setGrupoSel] = useState(null)
  const [guardando, setGuardando] = useState(false)
  const [despachoId, setDespachoId] = useState(null)      // pedido del portal que se está despachando
  const [trackingTxt, setTrackingTxt] = useState('')
  const [notificarCli, setNotificarCli] = useState(true)
  const [portalOcupado, setPortalOcupado] = useState(null)  // acción en curso sobre un pedido del portal
  const [bultos, setBultos] = useState(null)               // { ventaId, n, cargando } mientras se elige cuántas etiquetas
  const [bultosDe, setBultosDe] = useState({})             // venta_id → bultos que guardó el portal
  // Papel de la etiqueta. Misma clave que el panel del portal, así las dos pantallas recuerdan lo mismo.
  const [papel, setPapel] = useState(() => { try { return localStorage.getItem(CLAVE_PAPEL) === 'termica' ? 'termica' : 'a4' } catch { return 'a4' } })
  const elegirPapel = (p) => { setPapel(p); try { localStorage.setItem(CLAVE_PAPEL, p) } catch { /* sin almacenamiento: vale para esta vez */ } }
  const [edicionTrack, setEdicionTrack]   = useState({ id: null, texto: '', avisar: false })  // seguimiento en edición
  const [pendientesPortal, setPendientesPortal] = useState(0) // clientes del portal esperando aprobación
  const [editandoId, setEditandoId] = useState(null)          // pedido del portal con los productos en edición

  const cargar = async (silencioso = false) => {
    if (!silencioso) setLoading(true)
    const pedirVentas = (cols) => supabase.from('ventas').select(cols).not('origen_ref', 'is', null)
      .order('created_at', { ascending: false }).limit(1000)
    const [t, v0] = await Promise.all([
      supabase.from('tiendas').select('*').eq('user_id', orgId).order('created_at'),
      pedirVentas(COLUMNAS + COL_BULTOS).then((r) => (r.error ? pedirVentas(COLUMNAS) : r)),
    ])
    setTiendas(t.data || [])
    // Facturas por partes ya emitidas (del mismo modo de ARCA que se usa ahora)
    const [{ data: cfgArca }, { data: facs }] = await Promise.all([
      supabase.from('arca_config').select('modo').eq('user_id', orgId).maybeSingle(),
      supabase.from('facturas').select('venta_id, importe, modo').eq('estado', 'emitida').not('venta_id', 'is', null).limit(10000),
    ])
    const modoArca = cfgArca?.modo === 'produccion' ? 'produccion' : 'homologacion'
    const sumas = {}
    for (const x of facs || []) if (x.modo === modoArca) sumas[x.venta_id] = (sumas[x.venta_id] || 0) + Number(x.importe)
    setFacturadoVenta(sumas)
    // Si todavía falta el SQL del portal mayorista, se cargan los pedidos sin esos datos.
    let v = v0
    let avisoSql = ''
    if (v.error) {
      avisoSql = v.error.message
      v = await pedirVentas(COLUMNAS_BASE)
    }
    if (v.error) {
      setErrorSql(v.error.message)
      setVentas([])
    } else if (avisoSql) {
      setErrorSql(avisoSql)
      setVentas(v.data || [])
    } else {
      setErrorSql('')
      setVentas(v.data || [])
    }
    setLoading(false)
  }
  useEffect(() => { if (orgId) cargar() }, [orgId])

  // Los cambios que llegan del portal (estado, tracking, fabricación) se ven sin recargar:
  // por tiempo real y, como respaldo, al volver a la pestaña.
  useEffect(() => {
    if (!orgId) return
    const refrescar = () => { setVersionItems(n => n + 1); cargar(true) }
    let timer
    const pronto = () => { clearTimeout(timer); timer = setTimeout(refrescar, 800) }
    const canal = supabase.channel('tiendas-pedidos')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ventas' }, pronto)
      .subscribe()
    const alVolver = () => { if (document.visibilityState === 'visible') pronto() }
    document.addEventListener('visibilitychange', alVolver)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', alVolver)
      supabase.removeChannel(canal)
    }
  }, [orgId])   // eslint-disable-line react-hooks/exhaustive-deps

  // Las tiendas inactivas no se muestran. Si la elegida dejó de estar activa, se vuelve a "Todas".
  const tiendasActivas = useMemo(() => tiendas.filter(t => t.activa !== false), [tiendas])
  const tiendaSel = useMemo(
    () => (sel === 'todas' ? null : tiendasActivas.find(t => String(t.id) === String(sel)) || null),
    [sel, tiendasActivas],
  )
  const selActual = tiendaSel ? String(tiendaSel.id) : 'todas'
  const tiendaDeVenta = (v) => tiendas.find(t => perteneceATienda(v, t)) || null
  // Cada panel solo existe cuando está elegida SU tienda (con "Todas" quedan Pedidos y Clientes).
  const tiendaML = tiendaSel?.tipo === 'mercadolibre' ? tiendaSel : null
  const tiendaPortal = tiendaSel?.tipo === 'mayorista' ? tiendaSel : null
  const tiendaWoo = tiendaSel?.tipo === 'woocommerce' ? tiendaSel : null
  // El aviso de clientes del portal esperando aprobación se ve en la tarjeta de la tienda mayorista, esté elegida o no.
  const tiendaPortalAviso = tiendasActivas.find(t => t.tipo === 'mayorista') || null

  // Aviso de clientes del portal esperando aprobación (mejor esfuerzo: si falla, no se muestra nada)
  useEffect(() => {
    if (!tiendaPortalAviso) return
    let vivo = true
    portalApi('leads', { tienda_id: tiendaPortalAviso.id, status: 'pendiente' }).then(r => {
      if (vivo && r.ok) setPendientesPortal(Number(r.conteos?.pendiente ?? r.leads?.length ?? 0))
    })
    return () => { vivo = false }
  }, [tiendaPortalAviso?.id])   // eslint-disable-line react-hooks/exhaustive-deps

  // Seguimiento que se está editando en el detalle: arranca con el que ya tiene el pedido
  const textoTrack  = (v) => (edicionTrack.id === v.id ? edicionTrack.texto : (v.origen_tracking || ''))
  const avisarTrack = (v) => edicionTrack.id === v.id && edicionTrack.avisar

  const ventasSel = useMemo(
    () => (tiendaSel ? ventas.filter(v => perteneceATienda(v, tiendaSel)) : ventas),
    [ventas, tiendaSel],
  )

  // ── KPIs y conteos ────────────────────────────────────────────────────────
  const resumen = (lista) => {
    const mes = new Date().toISOString().slice(0, 7)
    let esperando = 0, montoEsperando = 0, enPrep = 0, listos = 0, pedidosMes = 0, factMes = 0
    for (const v of lista) {
      const e = estadoWebDe(v)
      if (e === 'esperando_pago') { esperando++; montoEsperando += Number(v.total) || 0 }
      if (e === 'en_preparacion') enPrep++
      if (e === 'listo') listos++
      if (e !== 'cancelado' && (v.fecha || '').startsWith(mes)) { pedidosMes++; factMes += Number(v.total) || 0 }
    }
    // Pendientes = lo que todavía necesita atención: esperando pago + por preparar + listos para despachar.
    // (Las ventas anuladas ya vienen como 'cancelado' y no suman.)
    return { esperando, montoEsperando, enPrep, listos, pendientes: esperando + enPrep + listos, pedidosMes, factMes }
  }
  const kpi = useMemo(() => resumen(ventasSel), [ventasSel])

  const conteos = useMemo(() => {
    const c = { todos: ventasSel.length, ...Object.fromEntries(Object.keys(ESTADOS_WEB).map(k => [k, 0])) }
    for (const v of ventasSel) c[estadoWebDe(v)]++
    return c
  }, [ventasSel])

  const visibles = useMemo(() => {
    const txt = q.trim().toLowerCase()
    return ventasSel.filter(v => {
      if (filtro !== 'todos' && estadoWebDe(v) !== filtro) return false
      if (!txt) return true
      return [v.cliente_nombre, v.cliente_email, v.origen_ref, String(v.numero ?? '')]
        .some(x => (x || '').toLowerCase().includes(txt))
    })
  }, [ventasSel, filtro, q])

  useEffect(() => { setLimite(60) }, [sel, filtro, q, tab])

  // ── Cambio de estado ──────────────────────────────────────────────────────
  const accionar = async (venta, nuevo, extra = {}) => {
    if (nuevo === 'cancelado' && !window.confirm('¿Cancelar este pedido? Se anula la venta y se devuelve el stock.')) return false
    if (nuevo === 'completado' && !facturacion(venta).completa &&
        !window.confirm('Este pedido todavía no está facturado. ¿Marcarlo como despachado igual?')) return false
    setTrabajando(venta.id)
    setMsg(null)
    const r = await cambiarEstadoWeb({ venta, tienda: tiendaDeVenta(venta), nuevo, ...extra })
    setTrabajando(null)
    if (!r.ok) { setMsg({ tipo: 'error', texto: 'No se pudo cambiar el estado: ' + r.error }); return false }
    const etiqueta = ESTADOS_WEB[nuevo].label
    if (r.portal) {
      let texto = `Pedido: ${etiqueta}. Se actualizó en el portal mayorista.`
      if (extra.tracking?.trim()) texto += ` Seguimiento: ${extra.tracking.trim()}.`
      if (r.portal.email_sent === true) texto += ' Se avisó al cliente por email.'
      else if (extra.notificar && r.portal.email_sent === false) texto += ' No se pudo enviar el aviso al cliente.'
      setMsg({ tipo: 'ok', texto })
    }
    else if (r.woo?.ok) setMsg({ tipo: 'ok', texto: `Pedido: ${etiqueta}. También se actualizó en WooCommerce.` })
    else if (r.woo?.motivo === 'no aplica') setMsg({ tipo: 'ok', texto: `Pedido: ${etiqueta}.` })
    else setMsg({ tipo: 'aviso', texto: `Pedido: ${etiqueta} en el programa, pero no se pudo avisar a WooCommerce (${r.woo?.motivo}). Cambialo también allá.` })
    cargar(true)
    return true
  }

  // Despachar un pedido del portal: pide el N° de seguimiento y si se avisa al cliente
  const abrirDespacho = (v) => {
    setTrackingTxt(v.origen_tracking || '')
    setNotificarCli(true)
    setDespachoId(v.id)
  }
  const confirmarDespacho = async () => {
    const v = ventas.find(x => x.id === despachoId)
    if (!v) return
    const ok = await accionar(v, 'completado', { tracking: trackingTxt, notificar: notificarCli })
    if (ok) setDespachoId(null)
  }

  // ── Acciones sobre un pedido del portal mayorista (todo pasa por la función portal-api) ──
  // Cada una muestra el resultado en el cartel y refresca la lista. Si el portal falla no se cambia nada.
  const accionPortal = async (venta, clave, accion, datos, textoOk, { recargarItems = true } = {}) => {
    setPortalOcupado(clave)
    setMsg(null)
    const r = await portalApi(accion, { venta_id: venta.id, ...datos })
    setPortalOcupado(null)
    if (!r.ok) { setMsg({ tipo: 'error', texto: r.error }); return null }
    if (textoOk) setMsg({ tipo: 'ok', texto: typeof textoOk === 'function' ? textoOk(r) : textoOk })
    cargar(true)
    if (recargarItems) setVersionItems(n => n + 1)
    return r
  }

  // La opción elegida se ve al instante; si el portal la rechaza, vuelve a la anterior.
  // No se releen los productos enseguida: el portal tarda en guardar y mostraría el valor viejo
  // (cuando termina avisa y la lista se actualiza sola).
  const cambiarFabricacion = async (venta, item, status) => {
    const antes = itemsPedido[venta.id]
    const aplicar = (its) => its?.map((it) => (item === 'all' || String(it.indice) === String(item) ? { ...it, produccion: status } : it))
    setItemsPedido((p) => ({ ...p, [venta.id]: aplicar(p[venta.id]) }))
    const r = await accionPortal(venta, 'fab', 'order-item-status', { item: String(item), status }, (res) => {
      const fase = res.estado_web && res.estado_web !== estadoWebDe(venta) ? ` El pedido pasó a «${ESTADOS_WEB[res.estado_web]?.label || res.estado_web}».` : ''
      return 'Fabricación actualizada en el portal.' + fase
    }, { recargarItems: false })
    if (!r) setItemsPedido((p) => ({ ...p, [venta.id]: antes }))
    return r
  }

  // Un pedido del portal se puede modificar mientras esté pendiente de pago y sin seña, saldo ni facturas.
  const motivoNoEditable = (v) => {
    if (estadoWebDe(v) !== 'esperando_pago') return 'El pago ya está acreditado: no se pueden cambiar los productos.'
    if (Number(v.sena_monto) > 0 || v.saldo_cobrado || v.factura_emitida || facturadoVenta[v.id] > 0) return 'Ya tiene pago, seña o factura registrada: no se pueden cambiar los productos.'
    if (v.origen_editable === false) return 'El portal ya no permite cambiar los productos de este pedido.'
    return ''
  }
  const pedidoModificado = (v, r) => {
    setEditandoId(null)
    setMsg({ tipo: r.aviso ? 'error' : 'ok', texto: r.aviso || `Pedido modificado. Total nuevo: ${fmtMoney(r.order?.total ?? 0)}.` })
    cargar(true)
    setVersionItems(n => n + 1)
  }

  const avisarCliente = (venta) =>
    accionPortal(venta, 'aviso', 'order-notify', {}, (r) => {
      const partes = []
      partes.push(r.email_sent ? 'Se envió el email' : 'No se pudo enviar el email')
      partes.push(r.wa_sent ? 'se envió el WhatsApp' : 'no se envió el WhatsApp')
      return partes.join(' y ') + '.'
    }).then(r => {
      // Si el WhatsApp no salió solo, se abre el link para mandarlo a mano
      if (r && !r.wa_sent && r.wa_link) window.open(r.wa_link, '_blank', 'noopener')
    })

  const guardarSeguimiento = (venta) =>
    accionPortal(venta, 'track', 'order-tracking', { tracking: textoTrack(venta).trim(), notificar: avisarTrack(venta) },
      (r) => (r.tracking ? `Seguimiento guardado: ${r.tracking}.` : 'Se borró el seguimiento.') +
             (avisarTrack(venta) ? (r.email_sent ? ' Se avisó al cliente por email.' : ' No se pudo avisar al cliente.') : ''))

  const actualizarDesdePortal = (venta) =>
    accionPortal(venta, 'sync', 'order', {}, 'Pedido actualizado con los datos del portal.')

  // Antes de imprimir se elige cuántos bultos van: arranca con lo que guardó el portal, o 1.
  const elegirBultos = async (venta) => {
    setBultos({ ventaId: venta.id, n: bultosDe[venta.id] || venta.etiqueta_bultos || 1, cargando: true })
    setMsg(null)
    let r
    try { r = await portalApi('order-label', { venta_id: venta.id }) } catch (err) { r = { ok: false, error: err.message } }
    const guardado = Number(r?.label?.bultos) || 0
    if (guardado) setBultosDe((m) => ({ ...m, [venta.id]: guardado }))
    setBultos((b) => (b?.ventaId === venta.id ? { ...b, n: guardado || b.n, cargando: false } : b))
  }

  const cantBultos = (v) => bultosDe[v.id] || v.etiqueta_bultos || 0

  const imprimirEtiquetaPedido = async (venta, cantidad) => {
    setBultos(null)
    // La ventana se abre en el clic (si no, el navegador la bloquea) y se completa cuando llegan los datos.
    // Si el portal falla la ventana NO se cierra: muestra el motivo (y el cartel de la pantalla también).
    const win = window.open('', '_blank')
    if (!win) { setMsg({ tipo: 'error', texto: 'El navegador bloqueó la ventana de impresión. Permitila para este sitio y probá de nuevo.' }); return }
    ventanaPreparando(win)
    setPortalOcupado('etiqueta')
    setMsg(null)
    let r
    try {
      r = await portalApi('order-label', { venta_id: venta.id, ...(cantidad ? { bultos: cantidad } : {}) })
    } catch (err) {
      r = { ok: false, error: err.message }
    }
    setPortalOcupado(null)
    if (!r.ok || !r.label) {
      const motivo = r.error || 'El portal no devolvió los datos de la etiqueta.'
      ventanaError(win, motivo)
      setMsg({ tipo: 'error', texto: 'No se pudo preparar la etiqueta: ' + motivo })
      return
    }
    if (cantidad) setBultosDe((m) => ({ ...m, [venta.id]: cantidad }))
    imprimirEtiqueta(r.label, win, cantidad, papel)
    if (papel === 'a4') setMsg({ tipo: 'ok', texto: 'Al imprimir en A4: papel A4, escala 100 % (sin "Ajustar a la página") y sin encabezados ni pies de página.' })
  }

  // ── Eliminar pedidos cancelados (uno o todos los de la vista) ─────────────
  const eliminarCancelados = async (lista, pregunta) => {
    if (!lista.length || !window.confirm(pregunta)) return
    setMsg(null)
    const r = await eliminarPedidosCancelados(lista)
    if (r.error) setMsg({ tipo: 'error', texto: `No se pudo eliminar todo (${r.eliminadas} eliminados). ${r.error}` })
    else if (r.bloqueadas?.length) setMsg({
      tipo: 'error',
      texto: `${r.eliminadas} eliminado${r.eliminadas !== 1 ? 's' : ''}. ${r.bloqueadas.length} NO se eliminó porque el portal falló: ${r.bloqueadas[0].error}` +
             (r.omitidas ? ` (${r.omitidas} más no se eliminaron porque ya tienen factura.)` : ''),
    })
    else setMsg({
      tipo: 'ok',
      texto: `${r.eliminadas} pedido${r.eliminadas !== 1 ? 's' : ''} cancelado${r.eliminadas !== 1 ? 's' : ''} eliminado${r.eliminadas !== 1 ? 's' : ''}.` +
             (r.omitidas ? ` ${r.omitidas} no se eliminaron porque ya tienen factura.` : ''),
    })
    setPedidoId(null)
    cargar(true)
  }

  // ── Productos de los pedidos (foto, código, cantidad) ─────────────────────
  // Se cargan solo los de los pedidos que están a la vista y el que está abierto.
  const idsAVer = useMemo(() => {
    const ids = tab === 'pedidos' ? visibles.slice(0, limite).map(v => v.id) : []
    if (pedidoId) ids.push(pedidoId)
    return [...new Set(ids)]
  }, [tab, visibles, limite, pedidoId])

  useEffect(() => {
    // Si llegó un aviso del portal se vuelven a pedir todos (sin vaciar la lista mientras tanto).
    const refresco = versionVista.current !== versionItems
    versionVista.current = versionItems
    const faltan = refresco ? idsAVer : idsAVer.filter(id => !(id in itemsPedido))
    if (!faltan.length) return
    let vivo = true
    cargarItemsPedidos(faltan).then(r => {
      if (!vivo) return
      setItemsPedido(prev => {
        const sig = { ...prev }
        for (const id of faltan) sig[id] = r[id] || []
        return sig
      })
    })
    return () => { vivo = false }
  }, [idsAVer, versionItems])   // eslint-disable-line react-hooks/exhaustive-deps

  // ── Clientes: items de los pedidos para las estadísticas ──────────────────
  useEffect(() => {
    if (tab !== 'clientes') return
    let vivo = true
    const ids = ventasSel.filter(v => estadoWebDe(v) !== 'cancelado').map(v => v.id)
    setCargandoItems(true)
    cargarItemsDeVentas(ids).then(r => { if (vivo) { setItems(r); setCargandoItems(false) } })
    return () => { vivo = false }
  }, [tab, ventasSel])

  const grupos = useMemo(() => estadisticasClientes(ventasSel, items), [ventasSel, items])
  const recurrentes = grupos.filter(g => g.cantidadPedidos > 1).length

  const gruposFiltrados = useMemo(() => {
    const txt = q.trim().toLowerCase()
    if (!txt) return grupos
    return grupos.filter(g => [g.nombre, g.email, g.telefono].some(x => (x || '').toLowerCase().includes(txt)))
  }, [grupos, q])

  const guardarCliente = async (g) => {
    setGuardando(true)
    try {
      await guardarComoCliente({ grupo: g, orgId })
      setMsg({ tipo: 'ok', texto: `${g.nombre || 'El comprador'} quedó guardado en Clientes.` })
      setGrupoSel(null)
      cargar(true)
    } catch (err) {
      setMsg({ tipo: 'error', texto: 'No se pudo guardar el cliente: ' + err.message })
    }
    setGuardando(false)
  }

  // El grupo abierto se vuelve a buscar en la lista para reflejar cambios
  const grupoAbierto = grupoSel ? (grupos.find(g => g.key === grupoSel) || null) : null

  const pagoTexto = (v) => v.origen_pago || FORMA_LABEL[v.forma_pago] || v.forma_pago || '—'

  // Resumen de una línea: el detalle completo (fotos, códigos) se ve al abrir el pedido
  const resumenItems = (v) => {
    const its = itemsPedido[v.id]
    if (!its || !its.length) return ''
    const unidades = its.reduce((s, i) => s + i.cantidad, 0)
    const prod = resumenProduccion(its)
    return `${its.length} producto${its.length !== 1 ? 's' : ''} · ${unidades} unidad${unidades !== 1 ? 'es' : ''}` +
      (prod ? ` · Fabricación ${prod.listos}/${prod.total}` : '')
  }

  // Botones según la fase: confirmar pago -> armar -> listo -> facturar y despachar
  const botonesPedido = (v) => {
    const e = estadoWebDe(v)
    const ocupado = trabajando === v.id
    const sig = SIGUIENTE[e]
    const esMay = tiendaDeVenta(v)?.tipo === 'mayorista'
    const abreDespacho = esMay && sig?.a === 'completado'
    return (
      <>
        {sig && (
          <button className="btn btn-sm btn-primary" disabled={ocupado}
            onClick={() => (abreDespacho ? abrirDespacho(v) : accionar(v, sig.a))}>
            {ocupado ? '…' : abreDespacho ? 'Despachar' : sig.label}
          </button>
        )}
        {esMay && e === 'en_preparacion' && (
          <button className="btn btn-sm" disabled={ocupado} onClick={() => abrirDespacho(v)}>Despachar</button>
        )}
        {e === 'listo' && !facturacion(v).completa && (
          <button className="btn btn-sm" style={{ borderColor: '#2563eb', color: '#2563eb' }} onClick={() => irAFacturar(v)}>
            {facturacion(v).monto > 0 ? 'Facturar lo que falta' : 'Facturar'}
          </button>
        )}
        {e === 'listo' && (
          <button className="btn btn-sm btn-ghost" disabled={ocupado} onClick={() => accionar(v, 'en_preparacion')}>Volver a preparación</button>
        )}
        {sig && (
          <button className="btn btn-sm btn-ghost" disabled={ocupado} style={{ color: 'var(--danger)' }} onClick={() => accionar(v, 'cancelado')}>Cancelar</button>
        )}
        {e === 'cancelado' && !facturacion(v).alguna && (
          <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }}
            onClick={() => eliminarCancelados([v], '¿Eliminar este pedido cancelado? Se borra definitivamente del programa.')}>
            Eliminar
          </button>
        )}
      </>
    )
  }

  // Cartel de resultado. Se muestra también DENTRO de las ventanas (detalle y despacho),
  // porque si no queda tapado por ellas y parece que el botón no hizo nada.
  const avisoMsg = msg && (
    <div style={{
      display: 'flex', justifyContent: 'space-between', gap: 10, padding: '10px 14px', marginBottom: 14, borderRadius: 'var(--radius-sm)', fontSize: 13,
      background: msg.tipo === 'error' ? '#fee2e2' : msg.tipo === 'aviso' ? '#fef3c7' : '#dcfce7',
      color: msg.tipo === 'error' ? '#7f1d1d' : msg.tipo === 'aviso' ? '#78350f' : '#14532d',
    }}>
      <span>{msg.texto}</span>
      <span style={{ cursor: 'pointer', fontWeight: 700 }} onClick={() => setMsg(null)}>✕</span>
    </div>
  )

  // Facturación de un pedido: por el total (vieja) o sumando las facturas de seña y saldo
  const facturacion = (v) => {
    const monto = Math.round((facturadoVenta[v.id] || 0) * 100) / 100
    const total = Number(v.total) || 0
    const completa = !!v.factura_emitida || (total > 0 && monto >= total - 0.01)
    const falta = completa ? 0 : Math.max(Math.round((total - monto) * 100) / 100, 0)
    return { completa, monto, falta, alguna: !!v.factura_emitida || monto > 0 }
  }
  const textoFactura = (v) => {
    const fa = facturacion(v)
    return fa.completa ? 'Facturada' : fa.monto > 0 ? `Facturado ${fmtMoney(fa.monto)} · falta ${fmtMoney(fa.falta)}` : 'Sin facturar'
  }
  // "Facturar": en el portal mayorista lleva al detalle, a la parte de seña, saldo y facturas
  const irAFacturar = (v) => {
    if (tiendaDeVenta(v)?.tipo !== 'mayorista') { setDetalleId(v.id); return }
    setPedidoId(v.id)
    setTimeout(() => document.getElementById('cobro-' + v.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 250)
  }
  const pedidoAbierto = pedidoId ? (ventas.find(v => v.id === pedidoId) || null) : null

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap', marginBottom: 18 }}>
        <div>
          <h1 style={{ fontSize: 24, marginBottom: 4 }}>Tiendas</h1>
          <p style={{ color: 'var(--text-muted)', margin: 0, fontSize: 13 }}>
            Pedidos de tus sitios web, su estado de pago y quiénes te compran. Las tiendas se configuran en Configuración → Integraciones.
          </p>
        </div>
        <button className="btn btn-sm" onClick={() => cargar()} disabled={loading}>Actualizar</button>
      </div>

      {errorSql && (
        <div style={{ padding: '12px 14px', marginBottom: 14, borderRadius: 'var(--radius-sm)', background: '#fef3c7', border: '1px solid #fcd34d', color: '#78350f', fontSize: 13 }}>
          Falta correr un SQL en Supabase (SQL Editor): <strong>supabase_tiendas_pedidos.sql</strong> y, para el portal mayorista, <strong>supabase_mayorista_pedidos.sql</strong>. Detalle: {errorSql}
        </div>
      )}

      {avisoMsg}

      {loading ? (
        <div style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>Cargando...</div>
      ) : (
        <>
          {/* Selector de tienda: "Todas" y después agrupadas por tipo (web, portal, Mercado Libre) */}
          {(() => {
            const tarjeta = (t) => {
              // "Todas" suma solo lo de las tiendas que se muestran (no los pedidos de tiendas inactivas).
              const lista = t.id === 'todas' ? ventas.filter(v => !tiendas.some(x => x.activa === false && perteneceATienda(v, x))) : ventas.filter(v => perteneceATienda(v, t))
              const r = resumen(lista)
              const activa = selActual === String(t.id)
              const avisoPortal = tiendaPortalAviso && t.id === tiendaPortalAviso.id && pendientesPortal > 0
              const tipo = TIPOS_TIENDA[t.tipo]
              return (
                <div key={t.id} onClick={() => { setSel(String(t.id)); setFiltro('todos'); setTab('pedidos') }}
                  style={{
                    cursor: 'pointer', padding: '12px 14px', borderRadius: 'var(--radius-sm)', background: 'var(--surface)',
                    border: `2px solid ${activa ? 'var(--primary)' : 'var(--border)'}`,
                    borderLeft: `5px solid ${tipo ? tipo.color : activa ? 'var(--primary)' : 'var(--border)'}`,
                    flex: '1 1 230px', maxWidth: 360, minWidth: 0,
                  }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
                    {t.id !== 'todas' && <TiendaLogo tienda={t} size={34} />}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <strong style={{ fontSize: 14, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.nombre}</strong>
                      {tipo && <div style={{ fontSize: 11, color: tipo.color, fontWeight: 600 }}>{tipo.label}</div>}
                    </div>
                    {r.pendientes > 0 && (
                      <span title={`${r.pendientes} venta${r.pendientes !== 1 ? 's' : ''} pendiente${r.pendientes !== 1 ? 's' : ''}`}
                        style={{ background: '#dc2626', color: '#fff', borderRadius: 'var(--radius-sm)', minWidth: 22, height: 22, padding: '0 7px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700 }}>
                        {r.pendientes}
                      </span>
                    )}
                  </div>
                  {avisoPortal && <div style={{ marginBottom: 4 }}><Badge color="#fff" bg="#dc2626">{pendientesPortal} por aprobar</Badge></div>}
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.6 }}>
                    <div>{r.pedidosMes} pedido{r.pedidosMes !== 1 ? 's' : ''} este mes · {fmtMoney(r.factMes)}</div>
                    <div style={{ color: r.pendientes ? '#b45309' : 'var(--text-muted)', fontWeight: r.pendientes ? 700 : 400 }}>
                      {r.pendientes
                        ? [r.esperando ? `${r.esperando} esperando pago` : '', (r.enPrep + r.listos) ? `${r.enPrep + r.listos} por preparar o despachar` : ''].filter(Boolean).join(' · ')
                        : 'Todo al día'}
                    </div>
                  </div>
                </div>
              )
            }
            const grupos = ORDEN_TIPOS.map(tp => ({ tp, lista: tiendasActivas.filter(t => t.tipo === tp) })).filter(g => g.lista.length)
            const otras = tiendasActivas.filter(t => !ORDEN_TIPOS.includes(t.tipo))
            if (otras.length) grupos.push({ tp: 'otras', lista: otras })
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 18 }}>
                <div style={{ display: 'flex' }}>{tarjeta({ id: 'todas', nombre: 'Todas las tiendas', tipo: null })}</div>
                <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  {grupos.map(g => (
                    <div key={g.tp} style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: `${g.lista.length} 1 ${g.lista.length * 240}px`, minWidth: 0 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: TIPOS_TIENDA[g.tp]?.color ?? 'var(--text-muted)' }}>
                        {TIPOS_TIENDA[g.tp]?.grupo ?? 'Otras'}
                      </div>
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>{g.lista.map(tarjeta)}</div>
                    </div>
                  ))}
                </div>
              </div>
            )
          })()}

          {/* KPIs */}
          {tab !== 'woo' && tab !== 'portal' && tab !== 'ml' && <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
            <Kpi label="Esperando pago" value={kpi.esperando} sub={kpi.esperando ? fmtMoney(kpi.montoEsperando) : 'nada pendiente'} color={kpi.esperando ? '#b45309' : undefined} />
            <Kpi label="En preparación" value={kpi.enPrep} sub="pagados, por armar" color="#0e7490" />
            <Kpi label="Listos para despachar" value={kpi.listos} sub="para facturar y enviar" color="#6d28d9" />
            <Kpi label="Pedidos del mes" value={kpi.pedidosMes} />
            <Kpi label="Facturación del mes" value={fmtMoney(kpi.factMes)} />
          </div>}

          {/* Pestañas */}
          <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', marginBottom: 14 }}>
            {[['pedidos', 'Pedidos'], ['clientes', 'Clientes'], ...(tiendaPortal ? [['portal', 'Clientes del portal']] : []), ...(tiendaML ? [['ml', 'Publicaciones']] : []), ...(tiendaWoo ? [['woo', 'Panel WooCommerce']] : [])].map(([id, label]) => (
              <button key={id} onClick={() => setTab(id)} style={{
                padding: '9px 20px', border: 'none', background: 'none', cursor: 'pointer', fontSize: 14,
                fontWeight: tab === id ? 600 : 400, color: tab === id ? 'var(--primary)' : 'var(--text-muted)',
                borderBottom: tab === id ? '2px solid var(--primary)' : '2px solid transparent', marginBottom: -1,
              }}>{label}{id === 'portal' && pendientesPortal > 0 && (
                <span style={{ marginLeft: 6, background: '#dc2626', color: '#fff', borderRadius: 'var(--radius-sm)', fontSize: 11, fontWeight: 700, padding: '1px 7px' }}>{pendientesPortal}</span>
              )}</button>
            ))}
          </div>

          {/* Filtros */}
          {tab !== 'woo' && tab !== 'portal' && tab !== 'ml' && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
            {tab === 'pedidos' && [['todos', 'Todos'], ...Object.entries(ESTADOS_WEB).map(([k, v]) => [k, v.label])].map(([k, label]) => (
              <button key={k} onClick={() => setFiltro(k)} className="btn btn-sm" style={{
                background: filtro === k ? 'var(--primary)' : undefined, color: filtro === k ? 'var(--on-primary)' : undefined,
                borderColor: filtro === k ? 'var(--primary)' : undefined,
              }}>{label} ({conteos[k] ?? 0})</button>
            ))}
            <input className="input" style={{ flex: '1 1 200px', maxWidth: 320, padding: '6px 10px', fontSize: 13 }}
              placeholder={tab === 'pedidos' ? 'Buscar por cliente, email o N° de pedido…' : 'Buscar cliente…'}
              value={q} onChange={e => setQ(e.target.value)} />
            {tab === 'pedidos' && filtro === 'cancelado' && (() => {
              const borrables = visibles.filter(v => !facturacion(v).alguna)
              if (!borrables.length) return null
              return (
                <button className="btn btn-sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
                  onClick={() => eliminarCancelados(
                    borrables,
                    `¿Eliminar ${borrables.length} pedido${borrables.length !== 1 ? 's' : ''} cancelado${borrables.length !== 1 ? 's' : ''}? Se borran definitivamente del programa. Los que ya tienen factura no se tocan.`,
                  )}>
                  Eliminar cancelados ({borrables.length})
                </button>
              )
            })()}
          </div>}

          {/* ── CLIENTES DEL PORTAL MAYORISTA ─────────────────────────── */}
          {tab === 'portal' && tiendaPortal && (
            <ClientesPortal tienda={tiendaPortal} onPendientes={setPendientesPortal} />
          )}

          {/* ── PANEL WOOCOMMERCE ─────────────────────────────────────── */}
          {tab === 'ml' && tiendaML && <MercadoLibrePanel />}

          {tab === 'woo' && tiendaWoo && (
            <WooPanel tiendas={tiendas} tiendaSelId={sel} ventas={ventas} onCambio={() => cargar(true)} />
          )}

          {/* ── PEDIDOS ─────────────────────────────────────────────────── */}
          {tab === 'pedidos' && (
            visibles.length === 0 ? (
              <div style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)', border: '1px dashed var(--border)', borderRadius: 'var(--radius-sm)' }}>
                {ventasSel.length === 0 ? 'Todavía no entró ningún pedido de la web.' : 'No hay pedidos con ese filtro.'}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {visibles.slice(0, limite).map(v => {
                  const e = estadoWebDe(v)
                  const est = ESTADOS_WEB[e]
                  const t = tiendaDeVenta(v)
                  return (
                    <div key={v.id} onClick={() => setPedidoId(v.id)} title="Ver el detalle del pedido" style={{
                      display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px', cursor: 'pointer',
                      border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--surface)',
                      opacity: e === 'cancelado' ? 0.6 : 1,
                    }}>
                      <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                          {t && <TiendaLogo tienda={t} size={22} />}
                          <strong style={{ fontSize: 14 }}>{v.cliente_nombre || 'Consumidor Final'}</strong>
                          <Badge color={est.color} bg={est.bg}>{est.label}</Badge>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>
                          {numeroPedido(v)} · {fmtFecha(v.fecha)} {v.hora || ''}
                          {sel === 'todas' && t ? ` · ${t.nombre}` : ''}
                          {resumenItems(v) ? ` · ${resumenItems(v)}` : ''}
                        </div>
                      </div>
                      <div style={{ flex: '0 1 150px', fontSize: 12, color: 'var(--text-muted)' }}>
                        <div>{pagoTexto(v)}</div>
                        <div style={{ color: facturacion(v).completa ? '#15803d' : facturacion(v).monto > 0 ? '#b45309' : 'var(--text-muted)' }}>{textoFactura(v)}</div>
                      </div>
                      <div style={{ flex: '0 0 auto', fontWeight: 800, fontSize: 16, minWidth: 90, textAlign: 'right' }}>{fmtMoney(v.total)}</div>
                      <div onClick={(ev) => ev.stopPropagation()} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', flex: '1 1 auto', justifyContent: 'flex-end' }}>
                        {botonesPedido(v)}
                      </div>
                      <span style={{ color: 'var(--text-muted)', fontSize: 22, lineHeight: 1 }}>›</span>
                    </div>
                  )
                })}
                {visibles.length > limite && (
                  <button className="btn btn-sm" style={{ alignSelf: 'center' }} onClick={() => setLimite(l => l + 60)}>
                    Ver más ({visibles.length - limite} restantes)
                  </button>
                )}
              </div>
            )
          )}

          {/* ── CLIENTES ────────────────────────────────────────────────── */}
          {tab === 'clientes' && (
            cargandoItems && !items.length ? (
              <div style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)' }}>Calculando estadísticas…</div>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
                  <Kpi label="Compradores" value={grupos.length} />
                  <Kpi label="Recurrentes" value={recurrentes} sub={grupos.length ? `${Math.round((recurrentes / grupos.length) * 100)}% compró más de una vez` : ''} color="#15803d" />
                  <Kpi label="Ticket promedio" value={fmtMoney(grupos.length ? grupos.reduce((s, g) => s + g.total, 0) / Math.max(1, grupos.reduce((s, g) => s + g.cantidadPedidos, 0)) : 0)} />
                </div>
                {gruposFiltrados.length === 0 ? (
                  <div style={{ padding: 30, textAlign: 'center', color: 'var(--text-muted)', border: '1px dashed var(--border)', borderRadius: 'var(--radius-sm)' }}>
                    Todavía no hay compradores para mostrar.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {gruposFiltrados.slice(0, limite).map(g => (
                      <div key={g.key} onClick={() => setGrupoSel(g.key)} style={{
                        display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px', cursor: 'pointer',
                        border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--surface)',
                      }}>
                        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                            <strong style={{ fontSize: 14 }}>{g.nombre || 'Sin nombre'}</strong>
                            {g.cantidadPedidos > 1 && <Badge color="#15803d" bg="#dcfce7">Recurrente</Badge>}
                            {g.clienteId && <Badge color="#0e7490" bg="#cffafe">En Clientes</Badge>}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>{g.email || g.telefono || 'Sin datos de contacto'}</div>
                        </div>
                        <div style={{ flex: '0 1 180px', fontSize: 12, color: 'var(--text-muted)' }}>
                          <div>{g.cantidadPedidos} pedido{g.cantidadPedidos !== 1 ? 's' : ''} · última {fmtFecha(g.ultima)}</div>
                          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            Compra más: {g.topProductos[0]?.nombre || '—'}
                          </div>
                        </div>
                        <div style={{ fontWeight: 800, fontSize: 16, minWidth: 100, textAlign: 'right' }}>{fmtMoney(g.total)}</div>
                      </div>
                    ))}
                    {gruposFiltrados.length > limite && (
                      <button className="btn btn-sm" style={{ alignSelf: 'center' }} onClick={() => setLimite(l => l + 60)}>
                        Ver más ({gruposFiltrados.length - limite} restantes)
                      </button>
                    )}
                  </div>
                )}
              </>
            )
          )}
        </>
      )}

      {/* Detalle de un comprador */}
      {grupoAbierto && (
        <div className="modal-overlay" onClick={(e) => { if (e.target === e.currentTarget) setGrupoSel(null) }}>
          <div className="modal" style={{ maxWidth: 640 }}>
            <div className="modal-header">
              <h3>{grupoAbierto.nombre || 'Comprador'}</h3>
              <button className="btn btn-ghost btn-sm" onClick={() => setGrupoSel(null)}>✕</button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ fontSize: 13, color: 'var(--text-muted)', lineHeight: 1.7 }}>
                {grupoAbierto.email && <div>{grupoAbierto.email}</div>}
                {grupoAbierto.telefono && <div>{grupoAbierto.telefono}</div>}
                {grupoAbierto.direccion && <div>{grupoAbierto.direccion}</div>}
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Kpi label="Pedidos" value={grupoAbierto.cantidadPedidos} />
                <Kpi label="Total comprado" value={fmtMoney(grupoAbierto.total)} />
                <Kpi label="Ticket promedio" value={fmtMoney(grupoAbierto.ticketPromedio)} />
                <Kpi label="Primera compra" value={fmtFecha(grupoAbierto.primera)} sub={`última: ${fmtFecha(grupoAbierto.ultima)}`} />
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8 }}>Qué compra</div>
                {grupoAbierto.topProductos.length === 0 ? (
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Sin detalle de productos.</div>
                ) : grupoAbierto.topProductos.slice(0, 8).map(p => {
                  const max = grupoAbierto.topProductos[0].cantidad || 1
                  return (
                    <div key={p.nombre} style={{ marginBottom: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13 }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.nombre}</span>
                        <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>×{p.cantidad} · {fmtMoney(p.total)}</span>
                      </div>
                      <div style={{ height: 6, borderRadius: 'var(--radius-sm)', background: 'var(--border)', marginTop: 3, overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${Math.max(4, (p.cantidad / max) * 100)}%`, background: 'var(--primary)', borderRadius: 'var(--radius-sm)' }} />
                      </div>
                    </div>
                  )
                })}
              </div>

              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8 }}>Pedidos</div>
                {grupoAbierto.pedidos.map(v => {
                  const est = ESTADOS_WEB[estadoWebDe(v)]
                  return (
                    <div key={v.id} onClick={() => setDetalleId(v.id)} style={{
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '8px 0',
                      borderBottom: '1px solid var(--border)', cursor: 'pointer', fontSize: 13,
                    }}>
                      <span>{fmtFecha(v.fecha)} · {numeroPedido(v)}</span>
                      <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <Badge color={est.color} bg={est.bg}>{est.label}</Badge>
                        <strong>{fmtMoney(v.total)}</strong>
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn" onClick={() => setGrupoSel(null)}>Cerrar</button>
              {grupoAbierto.clienteId ? (
                <span style={{ fontSize: 13, color: '#15803d', alignSelf: 'center' }}>Ya está guardado en Clientes</span>
              ) : (
                <button className="btn btn-primary" disabled={guardando} onClick={() => guardarCliente(grupoAbierto)}>
                  {guardando ? 'Guardando…' : 'Guardar en Clientes'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Detalle del pedido: fases + qué preparar (foto, código, cantidad) */}
      {pedidoAbierto && (() => {
        const v = pedidoAbierto
        const e = estadoWebDe(v)
        const est = ESTADOS_WEB[e]
        const idxActual = FASES.indexOf(e)
        const t = tiendaDeVenta(v)
        const esMay = t?.tipo === 'mayorista'
        return (
          <div className="modal-overlay" onClick={(ev) => { if (ev.target === ev.currentTarget) setPedidoId(null) }}>
            <div className="modal" style={{ maxWidth: 680 }}>
              <div className="modal-header">
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0 }}>{v.cliente_nombre || 'Consumidor Final'}</h3>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                    {numeroPedido(v)} · {fmtFecha(v.fecha)} {v.hora || ''}{t ? ` · ${t.nombre}` : ''}
                  </div>
                </div>
                <button className="btn btn-ghost btn-sm" onClick={() => setPedidoId(null)}>✕</button>
              </div>

              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                {avisoMsg}
                {/* Avance del pedido */}
                {e === 'cancelado' ? (
                  <div><Badge color={est.color} bg={est.bg}>{est.label}</Badge></div>
                ) : (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {FASES.map((f, i) => {
                      const fase = ESTADOS_WEB[f]
                      const hecha = i < idxActual
                      const actual = i === idxActual
                      return (
                        <div key={f} style={{
                          flex: '1 1 130px', padding: '8px 10px', borderRadius: 'var(--radius-sm)', fontSize: 12, fontWeight: 700, textAlign: 'center',
                          background: actual ? fase.bg : hecha ? '#dcfce7' : 'var(--bg-muted)',
                          color: actual ? fase.color : hecha ? '#15803d' : 'var(--text-muted)',
                          border: `2px solid ${actual ? fase.color : 'transparent'}`,
                        }}>
                          {hecha ? '✓ ' : `${i + 1}. `}{fase.label}
                        </div>
                      )
                    })}
                  </div>
                )}

                {esMay && e !== 'cancelado' && <PasosPedido v={v} e={e} fact={facturacion(v)} prod={resumenProduccion(itemsPedido[v.id])} onFacturar={() => irAFacturar(v)} />}
                {!esMay && e === 'listo' && !facturacion(v).completa && (
                  <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-sm)', background: '#ede9fe', color: '#4c1d95', fontSize: 13 }}>
                    El pedido está armado. Ahora podés <strong>facturarlo</strong> y despacharlo.
                  </div>
                )}
                {(e === 'esperando_pago' || e === 'en_preparacion') && (
                  <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-muted)', color: 'var(--text-muted)', fontSize: 13 }}>
                    {e === 'esperando_pago'
                      ? 'Falta confirmar el pago (transferencia) antes de empezar a preparar el pedido.'
                      : 'Se factura recién cuando el pedido esté listo para despachar.'}
                  </div>
                )}

                {/* Qué hay que preparar */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>Productos del pedido</div>
                    {esMay && e !== 'cancelado' && editandoId !== v.id && v.origen_editable === true && !motivoNoEditable(v) && (
                      <button className="btn btn-sm" onClick={() => setEditandoId(v.id)} disabled={!!portalOcupado || !itemsPedido[v.id]}>Modificar pedido</button>
                    )}
                  </div>
                  {esMay && v.modificado_en && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>
                      Modificado el {new Date(v.modificado_en).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      {v.modificado_por === 'cliente' ? ' por el cliente' : v.modificado_por === 'gestion' ? ' por CC Design' : ''}
                    </div>
                  )}
                  {esMay && e !== 'cancelado' && e !== 'completado' && motivoNoEditable(v) && e === 'esperando_pago' && (
                    <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>{motivoNoEditable(v)}</div>
                  )}
                  {editandoId === v.id && (
                    <div style={{ marginBottom: 10 }}>
                      <EditarPedido venta={v} items={itemsPedido[v.id]} tienda={t} onCerrar={() => setEditandoId(null)} onGuardado={(r) => pedidoModificado(v, r)} />
                    </div>
                  )}
                  {(() => {
                    const prod = resumenProduccion(itemsPedido[v.id])
                    if (!prod) return null
                    return (
                      <div style={{ marginBottom: 8, padding: '8px 12px', borderRadius: 'var(--radius-sm)', fontSize: 13, fontWeight: 600,
                        background: prod.todoListo ? 'rgba(34,197,94,0.15)' : 'var(--bg-muted)', color: prod.todoListo ? '#15803d' : 'var(--text-muted)' }}>
                        {prod.todoListo
                          ? 'Fabricación terminada: todo está listo para despachar.'
                          : `Fabricación: ${prod.listos} de ${prod.total} productos listos.`}
                      </div>
                    )
                  })()}
                  {esMay && e !== 'cancelado' && e !== 'completado' && (itemsPedido[v.id]?.length > 0) && (
                    <div style={{ marginBottom: 8, display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                      <span style={{ color: 'var(--text-muted)' }}>Marcar todos como</span>
                      <select className="input" style={{ padding: '4px 8px', fontSize: 13, width: 'auto' }} value=""
                        disabled={!!portalOcupado}
                        onChange={ev => ev.target.value && cambiarFabricacion(v, 'all', ev.target.value)}>
                        <option value="">Elegir…</option>
                        {Object.entries(ESTADOS_PRODUCCION).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
                      </select>
                    </div>
                  )}
                  <ItemsPedido items={itemsPedido[v.id]} grande ocupado={!!portalOcupado}
                    onProduccion={esMay && e !== 'cancelado' && e !== 'completado' ? (indice, st) => cambiarFabricacion(v, indice, st) : null} />
                </div>

                {esMay && (
                  <div id={'cobro-' + v.id} style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 14, scrollMarginTop: 12 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 10 }}>Seña, saldo y facturas</div>
                    <CobroFacturas key={v.id} ventaId={v.id} referencia={v.origen_numero || `V-${v.numero}`} onCambio={() => cargar(true)} />
                  </div>
                )}

                {/* Comprador, pago y (portal mayorista) entrega */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, fontSize: 13 }}>
                  {esMay && (
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 4 }}>Pedido del portal</div>
                      <div style={{ lineHeight: 1.7, color: 'var(--text-muted)' }}>
                        <div>N° <strong style={{ color: 'var(--text)' }}>{v.origen_numero || '—'}</strong></div>
                        <div>Fecha: {fmtFecha(v.fecha)} {v.hora || ''}</div>
                        <div>Estado en el portal: <strong style={{ color: 'var(--text)' }}>{ESTADO_PORTAL[v.origen_estado_portal] || v.origen_estado_portal || '—'}</strong></div>
                      </div>
                    </div>
                  )}
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 4 }}>Comprador</div>
                    <div style={{ lineHeight: 1.7, color: 'var(--text-muted)' }}>
                      {esMay && v.cliente_empresa && <div><strong style={{ color: 'var(--text)' }}>{v.cliente_empresa}</strong> (razón social)</div>}
                      {esMay && v.cliente_dni && <div>DNI: {v.cliente_dni}</div>}
                      {v.cliente_email && <div>{v.cliente_email}</div>}
                      {v.cliente_telefono && <div>{v.cliente_telefono}</div>}
                      {esMay && v.contacto_preferido && <div>Contacto preferido: {v.contacto_preferido}</div>}
                      {!esMay && v.cliente_direccion && <div>{v.cliente_direccion}</div>}
                      {!v.cliente_email && !v.cliente_telefono && !v.cliente_direccion && <div>Sin datos de contacto</div>}
                    </div>
                  </div>
                  {esMay && (
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 4 }}>Entrega</div>
                      <div style={{ lineHeight: 1.7, color: 'var(--text-muted)' }}>
                        <div>{v.cliente_direccion_envio || v.cliente_direccion || 'Sin dirección de entrega'}</div>
                        <div>Logística: <strong style={{ color: 'var(--text)' }}>{v.origen_logistica || '—'}</strong></div>
                        <div>
                          Seguimiento:{' '}
                          {v.origen_tracking
                            ? (v.origen_tracking_url
                                ? <a href={v.origen_tracking_url} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 700 }}>{v.origen_tracking}</a>
                                : <strong style={{ color: 'var(--text)' }}>{v.origen_tracking}</strong>)
                            : '—'}
                        </div>
                        {e !== 'cancelado' && (
                          <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <input className="input" style={{ flex: 1, padding: '5px 8px', fontSize: 13 }} placeholder="N° de seguimiento"
                                value={textoTrack(v)} onChange={ev => setEdicionTrack({ id: v.id, texto: ev.target.value, avisar: avisarTrack(v) })} />
                              <button className="btn btn-sm" disabled={!!portalOcupado || textoTrack(v).trim() === (v.origen_tracking || '')}
                                onClick={() => guardarSeguimiento(v)}>
                                {portalOcupado === 'track' ? '…' : 'Guardar'}
                              </button>
                            </div>
                            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer', userSelect: 'none' }}>
                              <input type="checkbox" checked={avisarTrack(v)} onChange={ev => setEdicionTrack({ id: v.id, texto: textoTrack(v), avisar: ev.target.checked })} />
                              Avisar al cliente
                            </label>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  <div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 4 }}>Pago</div>
                    <div style={{ lineHeight: 1.7, color: 'var(--text-muted)' }}>
                      <div>{pagoTexto(v)}</div>
                      <div style={{ fontWeight: 800, fontSize: 18, color: 'var(--text)' }}>{fmtMoney(v.total)}</div>
                      <div style={{ color: facturacion(v).completa ? '#15803d' : facturacion(v).monto > 0 ? '#b45309' : undefined }}>{textoFactura(v)}</div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="modal-footer" style={{ flexWrap: 'wrap' }}>
                {botonesPedido(v)}
                {esMay && (
                  <>
                    {bultos?.ventaId === v.id ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 10px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-muted)' }}>
                        <span style={{ fontSize: 13, fontWeight: 600 }}>Cantidad de bultos</span>
                        <button className="btn btn-sm" aria-label="Un bulto menos" disabled={bultos.cargando || bultos.n <= 0}
                          onClick={() => setBultos((b) => ({ ...b, n: b.n - 1 }))}>−</button>
                        <input className="input" type="number" min={0} max={99} aria-label="Cantidad de bultos" value={bultos.cargando ? '' : bultos.n}
                          placeholder="…" disabled={bultos.cargando}
                          onChange={(e) => setBultos((b) => ({ ...b, n: Math.min(99, Math.max(0, Math.trunc(Number(e.target.value) || 0))) }))}
                          style={{ width: 56, textAlign: 'center', fontSize: 15, fontWeight: 700, padding: '4px 6px' }} />
                        <button className="btn btn-sm" aria-label="Un bulto más" disabled={bultos.cargando || bultos.n >= 99}
                          onClick={() => setBultos((b) => ({ ...b, n: b.n + 1 }))}>+</button>
                        <button className="btn btn-sm btn-primary" disabled={bultos.cargando || !!portalOcupado} onClick={() => imprimirEtiquetaPedido(v, bultos.n)}>
                          {bultos.n === 0 ? 'Imprimir sin numerar' : bultos.n === 1 ? 'Imprimir 1 etiqueta' : `Imprimir ${bultos.n} etiquetas`}
                        </button>
                        <select className="select" aria-label="Papel" value={papel} onChange={(e) => elegirPapel(e.target.value)} style={{ fontSize: 13, padding: '4px 6px' }}>
                          <option value="a4">Hoja A4 (4 por hoja)</option>
                          <option value="termica">Etiquetera 100 × 150 mm</option>
                        </select>
                        <button className="btn btn-sm btn-ghost" onClick={() => setBultos(null)}>Cancelar</button>
                      </div>
                    ) : (
                      <button className="btn btn-sm" disabled={!!portalOcupado} onClick={() => elegirBultos(v)}>
                        {portalOcupado === 'etiqueta' ? '…' : `Imprimir etiqueta${cantBultos(v) ? ` · ${cantBultos(v)} ${cantBultos(v) === 1 ? 'bulto' : 'bultos'}` : ''}`}
                      </button>
                    )}
                    {e !== 'cancelado' && (
                      <button className="btn btn-sm" disabled={!!portalOcupado} onClick={() => avisarCliente(v)}>
                        {portalOcupado === 'aviso' ? '…' : 'Avisar al cliente'}
                      </button>
                    )}
                    <button className="btn btn-sm" disabled={!!portalOcupado} onClick={() => actualizarDesdePortal(v)}>
                      {portalOcupado === 'sync' ? '…' : 'Actualizar desde el portal'}
                    </button>
                  </>
                )}
                <button className="btn btn-sm" onClick={() => setDetalleId(v.id)}>{v.factura_emitida ? 'Ver factura' : 'Ver venta'}</button>
                <button className="btn btn-sm" onClick={() => setPedidoId(null)}>Cerrar</button>
              </div>
            </div>
          </div>
        )
      })()}

      {/* Despachar un pedido del portal mayorista */}
      {despachoId && (() => {
        const v = ventas.find(x => x.id === despachoId)
        if (!v) return null
        const ocupado = trabajando === v.id
        return (
          <div className="modal-overlay" onClick={(ev) => { if (ev.target === ev.currentTarget && !ocupado) setDespachoId(null) }}>
            <div className="modal" style={{ maxWidth: 460 }}>
              <div className="modal-header">
                <h3 style={{ margin: 0 }}>Despachar pedido</h3>
                <button className="btn btn-ghost btn-sm" disabled={ocupado} onClick={() => setDespachoId(null)}>✕</button>
              </div>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {avisoMsg}
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  {numeroPedido(v)} · {v.cliente_nombre || 'Consumidor Final'}
                  {v.origen_logistica ? ` · ${v.origen_logistica}` : ''}
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--text-muted)', marginBottom: 5 }}>
                    N° de seguimiento (opcional)
                  </label>
                  <input className="input" style={{ width: '100%' }} autoFocus value={trackingTxt}
                    onChange={e => setTrackingTxt(e.target.value)} placeholder="Ej: TEST123" />
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none', fontSize: 13 }}>
                  <input type="checkbox" checked={notificarCli} onChange={e => setNotificarCli(e.target.checked)} />
                  Avisar al cliente
                </label>
                {!facturacion(v).completa && (
                  <div style={{ padding: '8px 10px', borderRadius: 'var(--radius-sm)', background: '#fef3c7', color: '#78350f', fontSize: 12 }}>
                    {facturacion(v).monto > 0 ? `Falta facturar ${fmtMoney(facturacion(v).falta)} de este pedido.` : 'Este pedido todavía no está facturado.'}
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button className="btn" disabled={ocupado} onClick={() => setDespachoId(null)}>Cancelar</button>
                <button className="btn btn-primary" disabled={ocupado} onClick={confirmarDespacho}>
                  {ocupado ? 'Despachando…' : 'Despachar'}
                </button>
              </div>
            </div>
          </div>
        )
      })()}

      {detalleId && (
        <VentaDetalle
          ventaId={detalleId}
          onClose={() => setDetalleId(null)}
          onUpdated={() => cargar(true)}
        />
      )}
    </div>
  )
}
