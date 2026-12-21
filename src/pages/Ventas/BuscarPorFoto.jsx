import { useEffect, useRef, useState } from 'react'
import { fmtMoney } from '../../lib/format'
import { precioVenta } from '../../lib/pricing'
import ImageThumb from '../../components/ImageThumb'
import { cargarModelo, huellasGuardadas, completarHuellas, buscarParecidos, UMBRAL_SEGURO } from '../../lib/buscarPorFoto'

export function IconoCamara({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  )
}

/**
 * Sacás una foto a la pieza y muestra los productos más parecidos para agregarlos al carrito.
 * La foto se analiza en el dispositivo; no se sube a ningún lado.
 */
export default function BuscarPorFoto({ productos, lista, listaSel, onAgregar, onClose }) {
  const [prep, setPrep] = useState({ estado: 'cargando', progreso: 0, texto: '' }) // cargando | listo | error
  const [foto, setFoto] = useState(null)        // URL para mostrarla
  const [buscando, setBuscando] = useState(false)
  const [resultados, setResultados] = useState(null)
  const [error, setError] = useState('')
  const huellasRef = useRef(null)
  const camaraRef = useRef(null)
  const galeriaRef = useRef(null)
  const prepRef = useRef('cargando')
  useEffect(() => { prepRef.current = prep.estado }, [prep.estado])

  // Modelo + huellas del catálogo. Las que faltan (productos nuevos o con foto nueva) se hacen acá.
  useEffect(() => {
    let vivo = true
    ;(async () => {
      try {
        await cargarModelo((p) => vivo && setPrep((s) => ({ ...s, progreso: p, texto: 'Descargando el reconocedor de imágenes (solo la primera vez)…' })))
        if (!vivo) return
        setPrep((s) => ({ ...s, texto: 'Leyendo el catálogo…' }))
        const { huellas, faltan } = await huellasGuardadas()
        if (faltan.length) {
          setPrep((s) => ({ ...s, texto: `Preparando ${Math.min(faltan.length, 40)} producto(s) con foto nueva…` }))
          await completarHuellas(faltan, huellas)
        }
        huellasRef.current = huellas
        if (vivo) setPrep({ estado: 'listo', progreso: 100, texto: '' })
      } catch (e) {
        if (vivo) setPrep({ estado: 'error', progreso: 0, texto: 'No se pudo preparar la búsqueda por foto: ' + (e?.message || e) })
      }
    })()
    return () => { vivo = false }
  }, [])

  useEffect(() => () => { if (foto) URL.revokeObjectURL(foto) }, [foto])

  const porId = new Map(productos.map((p) => [p.id, p]))

  const elegirFoto = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setFoto(URL.createObjectURL(file))
    setResultados(null); setError('')
    setBuscando(true)
    try {
      // Esperar a que esté listo si sacó la foto mientras cargaba
      while (!huellasRef.current) {
        await new Promise((r) => setTimeout(r, 300))
        if (prepRef.current === 'error') throw new Error('la búsqueda no está disponible')
      }
      const soloDeVenta = new Map([...huellasRef.current].filter(([id]) => porId.has(id)))
      const top = await buscarParecidos(file, soloDeVenta, 4)
      setResultados(top.map((r) => ({ ...r, producto: porId.get(r.id) })))
    } catch (err) {
      setError('No se pudo analizar la foto: ' + (err?.message || err))
    }
    setBuscando(false)
  }
  const seguro = resultados?.length && resultados[0].parecido >= UMBRAL_SEGURO

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 400, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }} onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg)', borderRadius: 'var(--radius-sm)', width: 460, maxWidth: '100%', maxHeight: '92vh', overflowY: 'auto', boxShadow: '0 8px 32px rgba(0,0,0,0.25)' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px', borderBottom: '1px solid var(--border)' }}>
          <div style={{ fontWeight: 700, fontSize: 16, display: 'flex', alignItems: 'center', gap: 8 }}><IconoCamara /> Buscar por foto</div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <input ref={camaraRef} type="file" accept="image/*" capture="environment" onChange={elegirFoto} style={{ display: 'none' }} />
          <input ref={galeriaRef} type="file" accept="image/*" onChange={elegirFoto} style={{ display: 'none' }} />

          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-primary" style={{ flex: 2, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '12px' }}
              onClick={() => camaraRef.current?.click()} disabled={buscando}>
              <IconoCamara /> {foto ? 'Sacar otra foto' : 'Sacar foto'}
            </button>
            <button className="btn" style={{ flex: 1 }} onClick={() => galeriaRef.current?.click()} disabled={buscando}>Galería</button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Sacala de frente, con la pieza entera y sobre un fondo liso.</div>

          {prep.estado === 'cargando' && (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {prep.texto || 'Preparando…'}
              {prep.progreso > 0 && prep.progreso < 100 && (
                <div style={{ height: 4, background: 'var(--bg-muted)', borderRadius: 2, marginTop: 6 }}>
                  <div style={{ width: prep.progreso + '%', height: '100%', background: 'var(--primary)', borderRadius: 2 }} />
                </div>
              )}
            </div>
          )}
          {prep.estado === 'error' && <div style={{ fontSize: 13, color: '#dc2626' }}>{prep.texto}</div>}

          {foto && (
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <img src={foto} alt="" style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }} />
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                {buscando ? (prep.estado === 'cargando' ? 'Esperando que termine de prepararse…' : 'Buscando en el catálogo…') : resultados ? (seguro ? 'Estos son los más parecidos:' : '') : ''}
              </div>
            </div>
          )}

          {error && <div style={{ fontSize: 13, color: '#dc2626' }}>{error}</div>}

          {resultados && !seguro && (
            <div style={{ fontSize: 12, color: '#78350f', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>
              No lo encontré con seguridad. Puede que no esté en el catálogo o que la foto no se vea bien. Fijate si es alguno de estos, o probá otra foto.
            </div>
          )}

          {resultados?.map(({ id, parecido, producto: p }, i) => p && (
            <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 8, border: `1px solid ${i === 0 && seguro ? 'var(--primary)' : 'var(--border)'}`, borderRadius: 'var(--radius-sm)' }}>
              <ImageThumb src={p.imagen_url} sku={p.sku} size={56} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{p.nombre}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {p.sku}{' · '}{(Number(p.stock_actual) || 0) > 0 ? `Stock: ${Number(p.stock_actual)}` : 'a fabricar'}{' · '}{Math.round(parecido * 100)}% parecido
                </div>
                <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--primary)', marginTop: 2 }}>{listaSel ? fmtMoney(precioVenta(Number(p.costo_base) || 0, lista)) : '—'}</div>
              </div>
              <button className="btn btn-sm btn-primary" disabled={!listaSel} title={listaSel ? '' : 'Elegí una lista de precios primero'}
                onClick={() => { onAgregar(p); onClose() }}>Agregar</button>
            </div>
          ))}
          {resultados && !listaSel && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Para agregar, elegí primero una lista de precios.</div>}
        </div>
      </div>
    </div>
  )
}
