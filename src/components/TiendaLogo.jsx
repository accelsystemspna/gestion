import { useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { TIPOS_TIENDA } from '../lib/tiendas'


// Íconos de línea (mismo estilo que el menú): bolsa, edificio con cajas, apretón de manos.
function Icono({ tipo, size, color }) {
  const p = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: color, strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
  if (tipo === 'mercadolibre') {
    return (
      <svg {...p}>
        <path d="M2 11l4-4 4 2 3-2 3 2 4-2 2 4" />
        <path d="M6 7l-4 4 6 6c.8.8 2 .8 2.8 0l.7-.7" />
        <path d="M18 7l4 4-6 6c-.8.8-2 .8-2.8 0L9 12.8" />
        <path d="M11.5 16.3l1.3 1.3M13.5 14.3l1.3 1.3" />
      </svg>
    )
  }
  if (tipo === 'mayorista') {
    return (
      <svg {...p}>
        <path d="M3 21V9l9-5 9 5v12" />
        <path d="M7 21v-6h4v6M13 21v-4h4v4M13 17h4" />
      </svg>
    )
  }
  return (
    <svg {...p}>
      <path d="M5 8h14l-1 12H6L5 8z" />
      <path d="M9 8V6a3 3 0 0 1 6 0v2" />
    </svg>
  )
}

/**
 * Logo de una tienda: la imagen cargada o, si no hay, el ícono de su tipo.
 * Con `editable`, tocarlo permite subir (o cambiar) la imagen; `onCambio` recibe la URL nueva.
 */
export default function TiendaLogo({ tienda, size = 36, editable = false, onCambio }) {
  const tipo = TIPOS_TIENDA[tienda?.tipo] ?? { color: '#64748b', bg: '#f1f5f9' }
  const input = useRef(null)
  const [subiendo, setSubiendo] = useState(false)

  const subir = async (file) => {
    if (!file) return
    if (!file.type.startsWith('image/')) return alert('Elegí una imagen (PNG, JPG, SVG o WebP).')
    if (file.size > 2 * 1024 * 1024) return alert('La imagen es muy pesada: usá una de menos de 2 MB.')
    setSubiendo(true)
    const ext = (file.name.split('.').pop() || 'png').toLowerCase()
    const ruta = `tiendas/tienda-${tienda.id}-${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('branding').upload(ruta, file, { contentType: file.type, cacheControl: '31536000' })
    if (error) { setSubiendo(false); return alert('No se pudo subir: ' + error.message) }
    const url = supabase.storage.from('branding').getPublicUrl(ruta).data.publicUrl
    const { error: e2 } = await supabase.from('tiendas').update({ logo_url: url }).eq('id', tienda.id)
    setSubiendo(false)
    if (e2) return alert('No se pudo guardar el logo: ' + e2.message)
    onCambio?.(url)
  }

  const quitar = async (ev) => {
    ev.stopPropagation()
    if (!window.confirm('¿Quitar el logo de esta tienda? Vuelve a mostrarse el ícono.')) return
    const { error } = await supabase.from('tiendas').update({ logo_url: null }).eq('id', tienda.id)
    if (error) return alert('No se pudo quitar: ' + error.message)
    onCambio?.(null)
  }

  const caja = (
    <div
      title={editable ? (tienda?.logo_url ? 'Cambiar el logo' : 'Poner un logo') : tienda?.nombre}
      onClick={editable ? (ev) => { ev.stopPropagation(); input.current?.click() } : undefined}
      style={{
        width: size, height: size, flexShrink: 0, borderRadius: 'var(--radius-sm)', overflow: 'hidden',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: tienda?.logo_url ? '#fff' : tipo.bg, border: `1px solid ${tipo.color}40`,
        cursor: editable ? 'pointer' : 'inherit', opacity: subiendo ? 0.5 : 1,
      }}
    >
      {tienda?.logo_url
        ? <img src={tienda.logo_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'contain', padding: Math.round(size / 12) }} />
        : <Icono tipo={tienda?.tipo} size={Math.round(size * 0.6)} color={tipo.color} />}
    </div>
  )
  if (!editable) return caja
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, flexShrink: 0 }}>
      {caja}
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => { subir(e.target.files?.[0]); e.target.value = '' }} />
      <button type="button" className="btn btn-ghost" style={{ fontSize: 10, padding: '0 4px', lineHeight: 1.4 }}
        onClick={tienda?.logo_url ? quitar : (ev) => { ev.stopPropagation(); input.current?.click() }} disabled={subiendo}>
        {subiendo ? 'Subiendo…' : tienda?.logo_url ? 'Quitar' : 'Logo'}
      </button>
    </div>
  )
}
