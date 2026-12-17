import { useEffect, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/AuthContext'
import { syncManyToWoo, conCategoriasWeb, publicaEnTienda, despublicarEnTiendas } from '../../lib/wooSync'

// Columnas de producto que hacen falta para publicar en la web
const COLS_SYNC = 'id, categoria_id, subcategoria_id, sku, nombre, descripcion, costo_base, imagen_url, imagen_web_url, imagenes_web, video_url, usar_imagenes_compartidas, activo, seo_titulo, seo_descripcion, peso_kg, paquete_largo, paquete_ancho, paquete_alto, tiendas_ids, tiendas_excluidas, categorias_web_ids, promo_activa, promo_tipo, promo_valor, promo_lleva, promo_paga, promo_canal, promo_fecha_desde, promo_fecha_hasta'
import { syncMayorista } from '../../lib/mayoristaSync'
import ImagenesCompartidas from './ImagenesCompartidas'
import MercadoLibreCard from './MercadoLibreCard'
import TiendaLogo from '../../components/TiendaLogo'

// ─── Helpers de UI ───────────────────────────────────────────────────────────

const TIPOS = {
  woocommerce:  { label: 'WooCommerce', color: '#7c3aed', bg: 'rgba(124,58,237,0.12)', sigla: 'WC' },
  mercadolibre: { label: 'Mercado Libre', color: '#d97706', bg: 'rgba(217,119,6,0.12)', sigla: 'ML' },
  mayorista:    { label: 'Mayorista', color: '#0f766e', bg: 'rgba(15,118,110,0.12)', sigla: 'MY' },
}

function TipoBadge({ tipo }) {
  const t = TIPOS[tipo] || { label: tipo, color: '#64748b', bg: '#f1f5f9', sigla: '?' }
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 5,
      fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 'var(--radius-sm)',
      background: t.bg, color: t.color, border: `1px solid ${t.color}33`,
    }}>
      {t.sigla} · {t.label}
    </span>
  )
}

function Toggle({ value, onChange }) {
  return (
    <button
      onClick={() => onChange(!value)}
      style={{
        width: 40, height: 22, borderRadius: 'var(--radius-sm)', border: 'none', cursor: 'pointer',
        background: value ? 'var(--primary)' : '#cbd5e1', position: 'relative',
        transition: 'background 0.2s', flexShrink: 0,
      }}
    >
      <span style={{
        position: 'absolute', top: 3, left: value ? 21 : 3,
        width: 16, height: 16, borderRadius: '50%', background: 'white',
        transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
      }} />
    </button>
  )
}

// ─── Componente principal ─────────────────────────────────────────────────────

const blank = {
  nombre: '', tipo: 'woocommerce', url: '',
  consumer_key: '', consumer_secret: '', webhook_secret: '',
  app_id: '', access_token: '',
  lista_id: '', categorias_ids: [], subcategorias_ids: [], activa: true, notas: '',
}

export default function Integraciones() {
  const { orgId } = useAuth()
  const [tiendas, setTiendas]     = useState([])
  const [listas, setListas]       = useState([])
  const [categorias, setCategorias] = useState([])
  const [subcategorias, setSubcategorias] = useState([])
  const [editing, setEditing]     = useState(null)
  const [loading, setLoading]     = useState(true)
  const [syncingId, setSyncingId] = useState(null)
  const [syncMsg, setSyncMsg]     = useState({})

  const load = async () => {
    setLoading(true)
    const [t, l, c, s] = await Promise.all([
      supabase.from('tiendas').select('*').eq('user_id', orgId).order('created_at'),
      supabase.from('listas_precios').select('*').order('created_at'),
      supabase.from('categorias').select('id, nombre').order('nombre'),
      supabase.from('subcategorias').select('id, nombre, categoria_id').order('nombre'),
    ])
    setTiendas(t.data || [])
    setListas(l.data || [])
    setCategorias(c.data || [])
    setSubcategorias(s.data || [])
    setLoading(false)
  }
  useEffect(() => { load() }, [])

  const handleSave = async (form) => {
    const payload = {
      nombre:          form.nombre,
      tipo:            form.tipo,
      url:             form.url || null,
      consumer_key:    form.consumer_key || null,
      consumer_secret: form.consumer_secret || null,
      webhook_secret:  form.webhook_secret || null,
      app_id:          form.app_id || null,
      access_token:    form.access_token || null,
      lista_id:        form.lista_id || null,
      categorias_ids:  form.categorias_ids || [],
      activa:          !!form.activa,
      notas:           form.notas || null,
    }
    // Solo se manda la columna nueva para el mayorista, así las demás tiendas se
    // siguen guardando aunque todavía no se haya corrido supabase_mayorista.sql.
    if (form.tipo === 'mayorista' || form.tipo === 'woocommerce') payload.subcategorias_ids = form.subcategorias_ids || []
    const res = form.id
      ? await supabase.from('tiendas').update(payload).eq('id', form.id)
      : await supabase.from('tiendas').insert({ ...payload, user_id: orgId })
    if (res.error) {
      const falta = /tiendas_tipo_check|subcategorias_ids/.test(res.error.message)
      alert('Error: ' + res.error.message + (falta ? '\n\nFalta correr supabase_mayorista.sql en Supabase → SQL Editor.' : ''))
      return
    }
    setEditing(null)
    load()
    // Si cambió la selección de subcategorías o la lista de precios, se re-envía todo.
    if (form.tipo === 'mayorista' && form.activa) syncMayorista().catch(() => {})
    // Tienda web: si cambiaron las subcategorías (o la lista), se publican las altas y se despublican las bajas.
    if (form.tipo === 'woocommerce' && form.id) {
      const vieja = tiendas.find((t) => t.id === form.id)
      const nueva = { ...vieja, ...payload, id: form.id }
      const cambio = JSON.stringify((vieja?.subcategorias_ids || []).map(String).sort()) !== JSON.stringify((payload.subcategorias_ids || []).map(String).sort())
      if (vieja && cambio && nueva.activa) aplicarSubcategoriasWeb(vieja, nueva)
    }
  }

  const toggleActiva = async (tienda) => {
    await supabase.from('tiendas').update({ activa: !tienda.activa }).eq('id', tienda.id)
    load()
  }

  // Altas y bajas en la web después de cambiar las subcategorías de una tienda
  const aplicarSubcategoriasWeb = async (vieja, nueva) => {
    setSyncingId(nueva.id)
    try {
      const [{ data: productos }, { data: subs }] = await Promise.all([
        supabase.from('productos').select(COLS_SYNC),
        supabase.from('subcategorias').select('id, nombre'),
      ])
      const todos = productos || []
      const bajas = todos.filter((p) => publicaEnTienda(p, vieja) && !publicaEnTienda(p, nueva))
      for (const p of bajas) await despublicarEnTiendas(p.sku, [nueva])
      const altas = todos.filter((p) => publicaEnTienda(p, nueva)).map((p) => conCategoriasWeb(p, subs || []))
      const res = await syncManyToWoo(altas, { tiendas: [nueva], listas })
      setSyncMsg((m) => ({ ...m, [nueva.id]: `${res.sincronizados}/${res.total} producto(s) publicados${bajas.length ? ` · ${bajas.length} despublicado(s)` : ''}` }))
    } catch (err) {
      setSyncMsg((m) => ({ ...m, [nueva.id]: 'Error al sincronizar: ' + err.message }))
    } finally {
      setSyncingId(null)
    }
  }

  const handleSync = async (tienda) => {
    setSyncingId(tienda.id)
    setSyncMsg((m) => ({ ...m, [tienda.id]: null }))
    try {
      if (tienda.tipo === 'mayorista') {
        const r = await syncMayorista({ tienda })
        setSyncMsg((m) => ({
          ...m,
          [tienda.id]: r.errores
            ? `Error al sincronizar: ${r.detalle || 'ver consola'} (${r.enviados}/${r.total} enviados)`
            : `${r.enviados}/${r.total} producto(s) enviados al portal mayorista`,
        }))
        return
      }
      const [{ data: productos }, { data: subcategorias }] = await Promise.all([
        supabase
          .from('productos')
          .select(COLS_SYNC),
        supabase.from('subcategorias').select('id, nombre'),
      ])
      const propios = (productos || [])
        .filter((p) => publicaEnTienda(p, tienda))
        .map((p) => conCategoriasWeb(p, subcategorias || []))
      const res = await syncManyToWoo(propios, { tiendas: [tienda], listas })
      setSyncMsg((m) => ({ ...m, [tienda.id]: `${res.sincronizados}/${res.total} producto(s) sincronizados` }))
    } catch (err) {
      setSyncMsg((m) => ({ ...m, [tienda.id]: 'Error al sincronizar: ' + err.message }))
    } finally {
      setSyncingId(null)
      setTimeout(() => setSyncMsg((m) => ({ ...m, [tienda.id]: null })), 6000)
    }
  }

  const handleDelete = async (id) => {
    if (!confirm('¿Eliminar esta integración?')) return
    const { error } = await supabase.from('tiendas').delete().eq('id', id)
    if (error) alert('Error: ' + error.message)
    else load()
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 14, alignItems: 'center' }}>
        <p style={{ color: 'var(--text-muted)', fontSize: 13, margin: 0 }}>
          Configurá tus tiendas y canales de venta. Los productos se pueden asignar a una o varias tiendas.
        </p>
        <button className="btn btn-primary btn-sm" onClick={() => setEditing({ ...blank, categorias_ids: [] })}>
          + Nueva tienda
        </button>
      </div>

      {loading ? (
        <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)' }}>Cargando...</div>
      ) : tiendas.length === 0 ? (
        <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-muted)', border: '1px dashed var(--border)', borderRadius: 'var(--radius-sm)' }}>
          No hay tiendas configuradas. Agregá la primera.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {tiendas.map((t) => {
            const lista = listas.find((l) => l.id === t.lista_id)
            const cats  = (t.tipo === 'mayorista' || t.tipo === 'woocommerce')
              ? (t.subcategorias_ids || []).map((id) => subcategorias.find((c) => String(c.id) === String(id))?.nombre).filter(Boolean)
              : []
            return (
              <div key={t.id} style={{
                border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '14px 16px',
                background: 'var(--bg-card)', display: 'flex', alignItems: 'center', gap: 16,
                opacity: t.activa ? 1 : 0.55,
              }}>
                {/* Logo (tocalo para cargar o cambiar la imagen) o ícono del tipo */}
                <TiendaLogo tienda={t} size={44} editable onCambio={(url) => setTiendas((ts) => ts.map((x) => x.id === t.id ? { ...x, logo_url: url } : x))} />

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 15 }}>{t.nombre}</strong>
                    <TipoBadge tipo={t.tipo} />
                    {!t.activa && (
                      <span style={{ fontSize: 11, padding: '1px 7px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-muted)', color: 'var(--text-muted)', fontWeight: 600 }}>
                        Inactiva
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                    {t.url && (
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{t.url}</span>
                    )}
                    {lista && (
                      <span style={{ fontSize: 12, padding: '1px 7px', borderRadius: 'var(--radius-sm)', background: 'var(--primary-faint)', color: 'var(--primary)' }}>
                        Lista: {lista.nombre}
                      </span>
                    )}
                    {cats.length > 0 ? (
                      cats.map((c) => (
                        <span key={c} style={{ fontSize: 12, padding: '1px 7px', borderRadius: 'var(--radius-sm)', background: 'rgba(16,185,129,0.12)', color: 'var(--success)' }}>
                          {c}
                        </span>
                      ))
                    ) : (
                      <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        {t.tipo === 'mayorista' ? 'Todas las subcategorías' : t.tipo === 'woocommerce' ? 'Solo productos tildados' : ''}
                      </span>
                    )}
                  </div>
                  {syncMsg[t.id] && (
                    <div style={{ fontSize: 11, color: syncMsg[t.id].startsWith('Error') ? 'var(--danger)' : 'var(--success)', marginTop: 4 }}>
                      {syncMsg[t.id]}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                  {(t.tipo === 'woocommerce' || t.tipo === 'mayorista') && t.url && t.webhook_secret && (
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => handleSync(t)}
                      disabled={syncingId === t.id}
                      title="Re-sincroniza todos los productos asignados a esta tienda"
                    >
                      {syncingId === t.id ? 'Sincronizando…' : 'Sincronizar ahora'}
                    </button>
                  )}
                  <Toggle value={!!t.activa} onChange={() => toggleActiva(t)} />
                  <button className="btn btn-sm btn-ghost" onClick={() => setEditing(t)}>Editar</button>
                  <button className="btn btn-sm btn-ghost" style={{ color: 'var(--danger)' }} onClick={() => handleDelete(t.id)}>Eliminar</button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <MercadoLibreCard />

      {/* Imágenes compartidas: van en la web, por eso viven acá */}
      <div style={{ marginTop: 32, paddingTop: 20, borderTop: '1px solid var(--border)' }}>
        <h2 style={{ fontSize: 16, margin: '0 0 12px' }}>Imágenes compartidas</h2>
        <ImagenesCompartidas />
      </div>

      {/* Info de próximas funciones */}
      <div style={{ marginTop: 24, padding: '14px 16px', borderRadius: 'var(--radius-sm)', background: 'var(--bg-muted)', border: '1px solid var(--border)' }}>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>
          Los productos se sincronizan automáticamente a WooCommerce y al portal mayorista al guardarlos, y también cuando cambia el precio de un insumo, una tarifa o una lista de precios.
          Usá <strong>Sincronizar ahora</strong> en cada tienda para forzar una resincronización completa cuando quieras.
        </p>
      </div>

      {editing && (
        <TiendaForm
          initial={editing}
          listas={listas}
          categorias={categorias}
          subcategorias={subcategorias}
          onCancel={() => setEditing(null)}
          onSave={handleSave}
        />
      )}
    </div>
  )
}

// ─── Formulario ───────────────────────────────────────────────────────────────

function TiendaForm({ initial, listas, categorias, subcategorias, onCancel, onSave }) {
  const [form, setForm] = useState(() => ({
    ...blank,
    ...initial,
    categorias_ids: initial.categorias_ids ? [...initial.categorias_ids] : [],
    subcategorias_ids: initial.subcategorias_ids ? [...initial.subcategorias_ids] : [],
  }))
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))

  useEffect(() => {
    const handler = (e) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onCancel])

  const toggleSubcategoria = (id) => {
    setForm((f) => {
      const ids = f.subcategorias_ids.map(String)
      const sid = String(id)
      return {
        ...f,
        subcategorias_ids: ids.includes(sid) ? ids.filter((i) => i !== sid) : [...ids, sid],
      }
    })
  }

  const [showSecret, setShowSecret] = useState(false)

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-header">
          <h3>{form.id ? 'Editar tienda' : 'Nueva tienda'}</h3>
          <button className="btn btn-ghost btn-sm" onClick={onCancel}>✕</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

          {/* Nombre + tipo */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 180px', gap: 12 }}>
            <div className="field">
              <label>Nombre de la tienda</label>
              <input
                className="input"
                value={form.nombre}
                onChange={(e) => set('nombre', e.target.value)}
                placeholder="Ej: Mi Tienda Minorista"
              />
            </div>
            <div className="field">
              <label>Plataforma</label>
              <select className="select" value={form.tipo} onChange={(e) => set('tipo', e.target.value)}>
                <option value="woocommerce">WooCommerce</option>
                <option value="mayorista">Mayorista</option>
              </select>
            </div>
          </div>

          {/* Portal mayorista */}
          {form.tipo === 'mayorista' && (
            <div style={{ border: '1px solid #0f766e44', borderRadius: 'var(--radius-sm)', padding: '12px 14px', background: 'rgba(15,118,110,0.07)' }}>
              <p style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 600, color: '#0f766e' }}>Portal mayorista (WordPress)</p>
              <div className="field" style={{ marginBottom: 10 }}>
                <label>URL de la tienda</label>
                <input
                  className="input"
                  value={form.url}
                  onChange={(e) => set('url', e.target.value)}
                  placeholder="https://mayorista.mitienda.com"
                />
              </div>
              <div className="field">
                <label>Webhook Secret</label>
                <input
                  className="input"
                  type={showSecret ? 'text' : 'password'}
                  value={form.webhook_secret}
                  onChange={(e) => set('webhook_secret', e.target.value)}
                  placeholder="Copiá el secret desde WordPress → Mayorista → Configuración"
                  style={{ fontFamily: 'monospace', fontSize: 13 }}
                />
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, marginTop: 6, cursor: 'pointer', color: 'var(--text-muted)', userSelect: 'none' }}>
                  <input type="checkbox" checked={showSecret} onChange={(e) => setShowSecret(e.target.checked)} />
                  Mostrar secret
                </label>
              </div>
              <p style={{ fontSize: 11, color: '#0f766e', margin: '8px 0 0' }}>
                La URL y el secret se ven en WP Admin → Mayorista → Configuración → "Sincronización con el programa de gestión".
                Los productos se envían al portal con el precio de la lista que elijas abajo.
              </p>
            </div>
          )}

          {/* Credenciales WooCommerce */}
          {form.tipo === 'woocommerce' && (
            <div style={{ border: '1px solid #7c3aed44', borderRadius: 'var(--radius-sm)', padding: '12px 14px', background: 'rgba(124,58,237,0.07)' }}>
              <p style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 600, color: '#7c3aed' }}>Credenciales WooCommerce</p>
              <div className="field" style={{ marginBottom: 10 }}>
                <label>URL de la tienda</label>
                <input
                  className="input"
                  value={form.url}
                  onChange={(e) => set('url', e.target.value)}
                  placeholder="https://mitienda.com"
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div className="field">
                  <label>Consumer Key</label>
                  <input
                    className="input"
                    type={showSecret ? 'text' : 'password'}
                    value={form.consumer_key}
                    onChange={(e) => set('consumer_key', e.target.value)}
                    placeholder="ck_••••••••"
                  />
                </div>
                <div className="field">
                  <label>Consumer Secret</label>
                  <input
                    className="input"
                    type={showSecret ? 'text' : 'password'}
                    value={form.consumer_secret}
                    onChange={(e) => set('consumer_secret', e.target.value)}
                    placeholder="cs_••••••••"
                  />
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, marginTop: 8, cursor: 'pointer', color: 'var(--text-muted)', userSelect: 'none' }}>
                <input type="checkbox" checked={showSecret} onChange={(e) => setShowSecret(e.target.checked)} />
                Mostrar claves
              </label>
              <p style={{ fontSize: 11, color: '#7c3aed', margin: '8px 0 0' }}>
                Generá las claves en WordPress → WooCommerce → Ajustes → API → Añadir clave (permisos: Lectura/Escritura)
              </p>
              <div className="field" style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #7c3aed22' }}>
                <label>Webhook Secret</label>
                <input
                  className="input"
                  type={showSecret ? 'text' : 'password'}
                  value={form.webhook_secret}
                  onChange={(e) => set('webhook_secret', e.target.value)}
                  placeholder="Copiá el secret desde Accel Systems → Sync en WordPress"
                  style={{ fontFamily: 'monospace', fontSize: 13 }}
                />
                <span style={{ fontSize: 11, color: '#7c3aed', display: 'block', marginTop: 4 }}>
                  Encontralo en WP Admin → Accel Systems → Sync (campo "Secret x-webhook-secret").
                </span>
              </div>
            </div>
          )}

          {/* Credenciales Mercado Libre */}
          {form.tipo === 'mercadolibre' && (
            <div style={{ border: '1px solid #d9770644', borderRadius: 'var(--radius-sm)', padding: '12px 14px', background: 'rgba(217,119,6,0.07)' }}>
              <p style={{ margin: '0 0 10px', fontSize: 13, fontWeight: 600, color: '#d97706' }}>Credenciales Mercado Libre</p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div className="field">
                  <label>App ID</label>
                  <input
                    className="input"
                    value={form.app_id}
                    onChange={(e) => set('app_id', e.target.value)}
                    placeholder="123456789"
                  />
                </div>
                <div className="field">
                  <label>Access Token</label>
                  <input
                    className="input"
                    type={showSecret ? 'text' : 'password'}
                    value={form.access_token}
                    onChange={(e) => set('access_token', e.target.value)}
                    placeholder="APP_USR-••••••••"
                  />
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, marginTop: 8, cursor: 'pointer', color: 'var(--text-muted)', userSelect: 'none' }}>
                <input type="checkbox" checked={showSecret} onChange={(e) => setShowSecret(e.target.checked)} />
                Mostrar claves
              </label>
              <p style={{ fontSize: 11, color: '#d97706', margin: '8px 0 0' }}>
                Obtenés el Access Token desde developers.mercadolibre.com → Tu aplicación → Credenciales
              </p>
            </div>
          )}

          {/* Lista de precios */}
          <div className="field">
            <label>Lista de precios para esta tienda</label>
            <select className="select" value={form.lista_id} onChange={(e) => set('lista_id', e.target.value)}>
              <option value="">— Sin lista asignada —</option>
              {listas.map((l) => <option key={l.id} value={l.id}>{l.nombre}</option>)}
            </select>
            <span style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
              Los precios exportados a esta tienda usarán esta lista.
            </span>
          </div>

          {/* Subcategorías que publica la tienda web */}
          {form.tipo === 'woocommerce' && (
          <div>
            <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>
              Subcategorías que se publican en esta web
            </label>
            {subcategorias.length === 0 ? (
              <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: 0 }}>No hay subcategorías creadas.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[...categorias, { id: null, nombre: 'Sin categoría' }].map((cat) => {
                  const subs = subcategorias.filter((c) => (cat.id == null ? !categorias.some((x) => x.id === c.categoria_id) : c.categoria_id === cat.id))
                  if (!subs.length) return null
                  return (
                    <div key={cat.id ?? 'sin'}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '.04em', marginBottom: 4 }}>{cat.nombre}</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                        {subs.map((c) => {
                          const sel = form.subcategorias_ids.map(String).includes(String(c.id))
                          return (
                            <label key={c.id} style={{
                              display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer',
                              padding: '4px 10px', borderRadius: 'var(--radius-sm)', fontSize: 13,
                              border: `1px solid ${sel ? '#7c3aed' : 'var(--border)'}`,
                              background: sel ? 'rgba(124,58,237,0.10)' : 'var(--bg-cell)',
                              color: sel ? '#7c3aed' : 'var(--text)', userSelect: 'none',
                            }}>
                              <input type="checkbox" style={{ display: 'none' }} checked={sel} onChange={() => toggleSubcategoria(c.id)} />
                              {sel ? '✓ ' : ''}{c.nombre}
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '6px 0 0' }}>
              Todos los productos de las subcategorías marcadas se publican solos en esta web, con su lista de precios; si un producto sale de ellas, se despublica (no se borra).
              En la ficha de cada producto se puede sumar uno suelto o dejar afuera uno puntual.
              Sin marcar ninguna, se publican solo los productos que tienen esta tienda tildada.
            </p>
          </div>
          )}

          {/* Subcategorías (portal mayorista) */}
          {form.tipo === 'mayorista' && (
          <div>
            <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>
              Subcategorías que se muestran en el portal
            </label>
            {subcategorias.length === 0 ? (
              <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: 0 }}>No hay subcategorías creadas.</p>
            ) : (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {subcategorias.map((c) => {
                  const sel = form.subcategorias_ids.map(String).includes(String(c.id))
                  return (
                    <label
                      key={c.id}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer',
                        padding: '5px 10px', borderRadius: 'var(--radius-sm)', fontSize: 13,
                        border: `1px solid ${sel ? '#0f766e' : 'var(--border)'}`,
                        background: sel ? 'rgba(15,118,110,0.12)' : 'var(--bg-cell)',
                        color: sel ? '#0f766e' : 'var(--text)',
                        userSelect: 'none', transition: 'all 0.15s',
                      }}
                    >
                      <input
                        type="checkbox"
                        style={{ display: 'none' }}
                        checked={sel}
                        onChange={() => toggleSubcategoria(c.id)}
                      />
                      {sel ? '✓ ' : ''}{c.nombre}
                    </label>
                  )
                })}
              </div>
            )}
            <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: '6px 0 0' }}>
              Sin selección = se envían todos los productos. Los que queden fuera de las subcategorías elegidas se ocultan en el portal.
            </p>
          </div>
          )}

          {/* Activa */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', userSelect: 'none' }}>
            <Toggle value={!!form.activa} onChange={(v) => set('activa', v)} />
            <span style={{ fontSize: 13, fontWeight: 500 }}>Tienda activa</span>
          </label>

          {/* Notas */}
          <div className="field">
            <label>Notas internas</label>
            <textarea
              className="textarea"
              value={form.notas || ''}
              onChange={(e) => set('notas', e.target.value)}
              placeholder="Ej: Esta tienda es para ventas al por mayor en zona norte"
            />
          </div>

        </div>
        <div className="modal-footer">
          <button className="btn" onClick={onCancel}>Cancelar</button>
          <button
            className="btn btn-primary"
            onClick={() => onSave(form)}
            disabled={!form.nombre}
          >
            Guardar
          </button>
        </div>
      </div>
    </div>
  )
}
