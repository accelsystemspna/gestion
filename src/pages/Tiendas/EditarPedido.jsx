import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { fmtMoney } from '../../lib/format'
import { precioVenta } from '../../lib/pricing'
import { traerMultiplosPortal } from '../../lib/mayoristaSync'
import { portalApi } from '../../lib/portalApi'
import ImageThumb from '../../components/ImageThumb'

const COLS = 'id, sku, nombre, costo_base, imagen_url, imagen_web_url, alto_producto, multiplo_mayorista, activo'
const round2 = (n) => Math.round(n * 100) / 100

// Mismo criterio que el portal si no informa el múltiplo: alto entre 24 y 36 cm → 3; el resto → 2.
function multiploLocal(p) {
  if ([2, 3].includes(Number(p?.multiplo_mayorista))) return Number(p.multiplo_mayorista)
  const alto = Number(p?.alto_producto) || 0
  return alto > 24 && alto < 36 ? 3 : 2
}

/**
 * Edición de los productos de un pedido del portal mayorista que todavía no está pagado.
 * Agregar (buscando), cambiar cantidades (respetando el múltiplo) y quitar. Al guardar, el portal
 * recalcula precios y total, y la venta se actualiza con lo que devolvió.
 */
export default function EditarPedido({ venta, items, tienda, onCerrar, onGuardado }) {
  const [filas, setFilas] = useState(null)       // [{ sku, nombre, cantidad, producto }]
  const [lista, setLista] = useState(null)
  const [multiplos, setMultiplos] = useState(null)
  const [busca, setBusca] = useState('')
  const [resultados, setResultados] = useState([])
  const [avisar, setAvisar] = useState(true)
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let vivo = true
    const skus = (items || []).map((i) => i.sku).filter(Boolean)
    Promise.all([
      tienda?.lista_id ? supabase.from('listas_precios').select('*').eq('id', tienda.lista_id).maybeSingle() : Promise.resolve({ data: null }),
      skus.length ? supabase.from('productos').select(COLS).in('sku', skus) : Promise.resolve({ data: [] }),
      traerMultiplosPortal(),
    ]).then(([{ data: l }, { data: prods }, mult]) => {
      if (!vivo) return
      const porSku = new Map((prods || []).map((p) => [p.sku, p]))
      setLista(l)
      setMultiplos(mult?.mapa || null)
      setFilas((items || []).map((i) => ({ sku: i.sku, nombre: i.descripcion, cantidad: Number(i.cantidad) || 0, producto: porSku.get(i.sku) || null })))
    })
    return () => { vivo = false }
  }, [items, tienda?.lista_id])

  // Búsqueda de productos para agregar
  useEffect(() => {
    const txt = busca.trim()
    if (txt.length < 2) return
    let vivo = true
    const t = setTimeout(async () => {
      const patron = `%${txt.replace(/[%_,()]/g, ' ')}%`
      const { data } = await supabase.from('productos').select(COLS).or(`sku.ilike.${patron},nombre.ilike.${patron}`)
        .neq('activo', false).not('sku', 'is', null).order('sku').limit(15)
      if (vivo) setResultados(data || [])
    }, 250)
    return () => { vivo = false; clearTimeout(t) }
  }, [busca])

  const multiplo = (f) => multiplos?.get(f.sku) ?? multiploLocal(f.producto)
  const precio = (f) => (f.producto ? round2(lista ? precioVenta(Number(f.producto.costo_base) || 0, lista) : Number(f.producto.costo_base) || 0) : null)

  const total = useMemo(() => round2((filas || []).reduce((a, f) => a + (precio(f) ?? 0) * f.cantidad, 0)), [filas, lista])   // eslint-disable-line react-hooks/exhaustive-deps
  const sinPrecio = (filas || []).some((f) => precio(f) == null)

  const problemas = (filas || []).map((f) => {
    const m = multiplo(f)
    if (!f.cantidad || f.cantidad < 1) return 'Cantidad inválida'
    if (f.cantidad % m !== 0) return `Va de a ${m}`
    return ''
  })
  const errorGeneral = !filas ? '' : !filas.length ? 'El pedido tiene que tener al menos un producto.' : problemas.some(Boolean) ? 'Hay cantidades que no respetan el múltiplo.' : ''

  const cambiarCant = (i, cant) => setFilas((fs) => fs.map((f, j) => (j === i ? { ...f, cantidad: Math.max(0, Math.floor(Number(cant) || 0)) } : f)))
  const sumar = (i, signo) => setFilas((fs) => fs.map((f, j) => (j === i ? { ...f, cantidad: Math.max(multiplo(f), f.cantidad + signo * multiplo(f)) } : f)))
  const quitar = (i) => setFilas((fs) => fs.filter((_, j) => j !== i))
  const agregar = (p) => {
    setFilas((fs) => {
      const ya = fs.findIndex((f) => f.sku === p.sku)
      const m = multiplos?.get(p.sku) ?? multiploLocal(p)
      if (ya >= 0) return fs.map((f, j) => (j === ya ? { ...f, cantidad: f.cantidad + m } : f))
      return [...fs, { sku: p.sku, nombre: p.nombre, cantidad: m, producto: p }]
    })
    setBusca(''); setResultados([])
  }

  const guardar = async () => {
    setGuardando(true); setError('')
    const r = await portalApi('order-items', { venta_id: venta.id, items: filas.map((f) => ({ sku: f.sku, cantidad: f.cantidad })), notificar: avisar })
    setGuardando(false)
    if (!r.ok) { setError(r.error); return }
    onGuardado?.(r)
  }

  return (
    <div style={{ border: '2px solid var(--primary)', borderRadius: 'var(--radius-sm)', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ fontWeight: 700 }}>Modificar productos del pedido</div>
      {!filas ? <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>Cargando…</div> : (
        <>
          {filas.map((f, i) => {
            const m = multiplo(f)
            const p = precio(f)
            return (
              <div key={f.sku + i} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', paddingBottom: 8, borderBottom: '1px solid var(--border)' }}>
                <ImageThumb src={f.producto?.imagen_url || f.producto?.imagen_web_url} sku={f.sku} size={44} />
                <div style={{ flex: '1 1 180px', minWidth: 0, fontSize: 13 }}>
                  <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{f.nombre}</div>
                  <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>{f.sku} · de a {m}{p != null ? ` · ${fmtMoney(p)} c/u` : ' · sin precio acá'}</div>
                  {problemas[i] && <div style={{ color: '#dc2626', fontSize: 12 }}>{problemas[i]}</div>}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <button className="btn btn-sm" onClick={() => sumar(i, -1)} disabled={guardando || f.cantidad <= m} aria-label="Menos">−</button>
                  <input className="input" type="number" min={m} step={m} value={f.cantidad} onChange={(e) => cambiarCant(i, e.target.value)} style={{ width: 70, textAlign: 'center' }} disabled={guardando} />
                  <button className="btn btn-sm" onClick={() => sumar(i, 1)} disabled={guardando} aria-label="Más">+</button>
                </div>
                <div style={{ width: 100, textAlign: 'right', fontSize: 13, fontWeight: 600 }}>{p != null ? fmtMoney(p * f.cantidad) : '—'}</div>
                <button className="btn btn-sm btn-ghost" onClick={() => quitar(i)} disabled={guardando} style={{ color: 'var(--danger)' }}>Quitar</button>
              </div>
            )
          })}

          <div style={{ position: 'relative' }}>
            <input className="input" placeholder="Agregar producto: buscá por código o nombre" value={busca} onChange={(e) => setBusca(e.target.value)} disabled={guardando} />
            {busca.trim().length >= 2 && resultados.length > 0 && (
              <div style={{ position: 'absolute', left: 0, right: 0, top: '100%', zIndex: 5, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', maxHeight: 260, overflowY: 'auto', boxShadow: '0 6px 18px rgba(0,0,0,.12)' }}>
                {resultados.map((p) => (
                  <div key={p.id} onClick={() => agregar(p)} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 10px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid var(--border)' }}>
                    <ImageThumb src={p.imagen_url || p.imagen_web_url} sku={p.sku} size={32} />
                    <span style={{ flex: 1, minWidth: 0 }}><strong>{p.sku}</strong> · {p.nombre}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              Total aproximado. El precio final lo pone el portal al guardar.{sinPrecio ? ' Hay productos sin precio acá.' : ''}
            </span>
            <span style={{ fontSize: 16 }}>Total: <strong>{fmtMoney(total)}</strong> <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>(antes {fmtMoney(venta.total)})</span></span>
          </div>

          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={avisar} onChange={(e) => setAvisar(e.target.checked)} disabled={guardando} />
            Avisar al cliente por email
          </label>
          {(errorGeneral || error) && <div style={{ color: '#dc2626', fontSize: 13 }}>{error || errorGeneral}</div>}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-sm" onClick={onCerrar} disabled={guardando}>Cancelar</button>
            <button className="btn btn-sm btn-primary" onClick={guardar} disabled={guardando || !!errorGeneral}>{guardando ? 'Guardando…' : 'Guardar cambios'}</button>
          </div>
        </>
      )}
    </div>
  )
}
