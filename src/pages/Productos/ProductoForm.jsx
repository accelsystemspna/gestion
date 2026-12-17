import { useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { materialesOcultos, paraElegir } from '../../lib/materiales'
import { fmtMoney, padId } from '../../lib/format'
import { calcCosto3D, calcInsumo, precioVenta } from '../../lib/pricing'
import { recalcularCCPorProductos } from '../../lib/recalcularCC'
import { syncToWoo, cargarImagenesCompartidas, publicaEnTienda, publicaPorSubcategoria } from '../../lib/wooSync'
import { syncMayorista } from '../../lib/mayoristaSync'
import { useAuth } from '../../lib/AuthContext'
import TabMercadoLibre from './TabMercadoLibre'
import { asegurarLiviana } from '../../lib/imagenes'

const SKU_RE = /^[A-Z]{3}[0-9]{6}(-V\d+)?$/

const PROMO_TIPOS = {
  descuento_pct:      { label: 'Descuento %' },
  descuento_monto:    { label: 'Descuento $ fijo' },
  nxm:                { label: 'Lleva N, paga M (2x1/3x2)' },
  segunda_unidad_pct: { label: '2da unidad a % del precio' },
}
const PROMO_CANALES = {
  local: 'Solo local',
  web:   'Solo web',
  ambos: 'Ambos',
}

// Devuelve el ID de 11 caracteres de un link de YouTube (Short, watch, youtu.be
// o embed), o null si no parece un link válido.
function youtubeId(url) {
  if (!url) return null
  try {
    const u = new URL(url.trim())
    const host = u.hostname.replace(/^(www|m)\./, '')
    let id = null
    if (host === 'youtu.be') id = u.pathname.split('/')[1]
    else if (host === 'youtube.com') {
      const parts = u.pathname.split('/')
      if (parts[1] === 'shorts' || parts[1] === 'embed') id = parts[2]
      else if (u.pathname === '/watch') id = u.searchParams.get('v')
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null
  } catch { return null }
}

// Definidos FUERA del componente para que React no los desmonte en cada render
// F: field compacto — label pequeño + control apilado
function F({ label, col, children }) {
  return (
    <div style={{ display:'flex', flexDirection:'column', gap:3, ...(col && { gridColumn:`span ${col}` }) }}>
      <label style={{ fontSize:12, fontWeight:600, color:'var(--text-muted)', lineHeight:1.2 }}>{label}</label>
      {children}
    </div>
  )
}
// si: objeto de estilo para inputs compactos
const si = (extra = {}) => ({ padding:'6px 9px', fontSize:14, ...extra })

function snapSegs(segs) {
  const s = Number(segs) || 0
  if (s === 0) return { segs: 0, extraMins: 0 }
  const r = Math.ceil(s / 15) * 15
  return r >= 60 ? { segs: 0, extraMins: 1 } : { segs: r, extraMins: 0 }
}

const blankPieza = { material_id: '', ancho: '', alto: '', cantidad: 1, gramos: '', metros: '', incremento: '' }
const blankTarifaSel = { tarifa_id: '', fab_minutos: '', fab_segundos: '', incremento: '' }

const blank = {
  nombre: '',
  sku: '',
  descripcion: '',
  categoria_id: '',
  subcategoria_id: '',
  alto_producto: '',
  ancho_producto: '',
  multiplo_mayorista: '',
  imagen_url: '',
  imagen_web_url: '',
  imagenes_web: [],
  video_url: '',
  mostrar_en_catalogo: true,
  ml_titulo: '', ml_descripcion: '', ml_imagenes: [], ml_atributos: {}, ml_categoria_id: '', ml_precio: null,
  usar_imagenes_compartidas: true,
  categorias_web_ids: [],
  seo_titulo: '',
  seo_descripcion: '',
  peso_kg: '',
  paquete_largo: '',
  paquete_ancho: '',
  paquete_alto: '',
  tiendas_ids: [],
  tiendas_excluidas: [],
  combo_items: [],
  piezas: [{ ...blankPieza }],
  tarifas_sel: [{ ...blankTarifaSel }],
  gramos_filamento: '',
  imp_horas: '',
  imp_minutos: '',
  tarifa_id: '',
  activo: true,
  stock_actual: 0,
  promo_activa: false,
  promo_tipo: 'descuento_pct',
  promo_valor: '',
  promo_lleva: 2,
  promo_paga: 1,
  promo_canal: 'ambos',
  promo_fecha_desde: '',
  promo_fecha_hasta: '',
}

const calcMaterialCost = calcInsumo

const calcTarifaCost = (tar, ts) => {
  if (!tar) return 0
  const horas = ((Number(ts.fab_minutos) || 0) * 60 + (Number(ts.fab_segundos) || 0)) / 3600
  return horas * (Number(tar.costo_hora) || 0)
}

// Borrador de "producto nuevo" en localStorage — solo para la creación
// (no para edición de productos existentes). Si el navegador recarga la
// página a medio cargar (p.ej. al volver de otro programa y encontrar una
// actualización), esto permite recuperar lo que se venía tipeando.
export const nuevoProductoDraftKey = (orgId) => `producto_nuevo_draft_${orgId || 'anon'}`

export default function ProductoForm({ initial, onCancel, onSaved, onSavedNext, onSavedVariant }) {
  const { orgId } = useAuth()
  const draftKey = nuevoProductoDraftKey(orgId)
  const esNuevo = !initial
  const draftRestored = useRef(false)

  const [form, setForm] = useState(() => {
    if (initial) {
      return {
        ...blank,
        ...initial,
        categoria_id: initial.categoria_id || '',
        subcategoria_id: initial.subcategoria_id || '',
        imagen_url: initial.imagen_url || '',
        imagen_web_url: initial.imagen_web_url || '',
        imagenes_web: initial.imagenes_web || [],
        video_url: initial.video_url || '',
        mostrar_en_catalogo: initial.mostrar_en_catalogo !== false,
        ml_titulo: initial.ml_titulo || '',
        ml_descripcion: initial.ml_descripcion || '',
        ml_imagenes: initial.ml_imagenes || [],
        ml_atributos: initial.ml_atributos || {},
        ml_categoria_id: initial.ml_categoria_id || '',
        ml_precio: initial.ml_precio ?? null,
        usar_imagenes_compartidas: initial.usar_imagenes_compartidas !== false,
        categorias_web_ids: initial.categorias_web_ids || [],
        seo_titulo: initial.seo_titulo || '',
        seo_descripcion: initial.seo_descripcion || '',
        peso_kg: initial.peso_kg ?? '',
        paquete_largo: initial.paquete_largo ?? '',
        paquete_ancho: initial.paquete_ancho ?? '',
        paquete_alto: initial.paquete_alto ?? '',
        multiplo_mayorista: initial.multiplo_mayorista ?? '',
        incremento: initial.incremento || 0,
        stock_actual: initial.stock_actual ?? 0,
        promo_activa: initial.promo_activa ?? false,
        promo_tipo: initial.promo_tipo || 'descuento_pct',
        promo_valor: initial.promo_valor ?? '',
        promo_lleva: initial.promo_lleva ?? 2,
        promo_paga: initial.promo_paga ?? 1,
        promo_canal: initial.promo_canal || 'ambos',
        promo_fecha_desde: initial.promo_fecha_desde || '',
        promo_fecha_hasta: initial.promo_fecha_hasta || '',
        tiendas_ids: initial.tiendas_ids || [],
        tiendas_excluidas: initial.tiendas_excluidas || [],
        combo_items: initial.combo_items || [],
        tarifas_sel: initial.tarifas_producto || [{ ...blankTarifaSel }],
        piezas: initial.piezas || [{
          material_id: initial.material_id || '',
          ancho: initial.ancho_pieza || 0,
          alto: initial.alto_pieza || 0,
          cantidad: initial.cantidad_piezas || 1,
        }],
        activo: initial.activo !== false,  // existentes sin columna → true
      }
    }
    return { ...blank }
  })
  const [categorias, setCategorias] = useState([])
  const [subcategorias, setSubcategorias] = useState([])
  const [subcategoriasTodas, setSubcategoriasTodas] = useState([])
  const [materiales, setMateriales] = useState([])
  const [ocultos, setOcultos] = useState(new Set())
  const [tarifas, setTarifas] = useState([])
  const [listas, setListas] = useState([])
  const [tiendas, setTiendas] = useState([])
  const [rubros, setRubros] = useState([])
  const [rubroFiltro, setRubroFiltro] = useState('')
  const [productos, setProductos] = useState([])
  const [buscarCombo, setBuscarCombo] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadingWeb, setUploadingWeb] = useState(false)
  const [uploadingGaleria, setUploadingGaleria] = useState(false)
  const [skuError, setSkuError] = useState(null)
  const [expandedPieza, setExpandedPieza] = useState(0)
  const [expandedTarifa, setExpandedTarifa] = useState(0)
  const [savedFlash, setSavedFlash] = useState(false)  // flash "Guardado"
  const [tab, setTab] = useState('general')  // 'general' | 'web'
  const [compartidas, setCompartidas] = useState([])
  useEffect(() => { cargarImagenesCompartidas({ force: true }).then(setCompartidas) }, [])

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))

  // ── Borrador de producto nuevo (solo al crear, no al editar) ─────────────
  useEffect(() => {
    if (!esNuevo) { draftRestored.current = true; return }
    try {
      const raw = localStorage.getItem(draftKey)
      if (raw) setForm(JSON.parse(raw))
    } catch { /* borrador corrupto, se ignora */ }
    draftRestored.current = true
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!esNuevo || !draftRestored.current) return
    try { localStorage.setItem(draftKey, JSON.stringify(form)) } catch { /* localStorage lleno */ }
  }, [esNuevo, draftKey, form])

  const limpiarDraft = () => { try { localStorage.removeItem(draftKey) } catch { /* noop */ } }
  const handleCancel = () => { limpiarDraft(); onCancel() }

  useEffect(() => {
    const handler = (e) => { if (e.key === 'Escape') handleCancel() }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCancel])

  useEffect(() => {
    Promise.all([
      supabase.from('categorias').select('*').order('nombre'),
      supabase.from('materiales').select('*').order('id'),
      supabase.from('tarifas').select('*').order('id'),
      supabase.from('listas_precios').select('*').order('created_at'),
      supabase.from('tiendas').select('id, nombre, tipo, activa, url, webhook_secret, lista_id, subcategorias_ids').eq('activa', true).order('created_at'),
      supabase.from('rubros').select('*').order('created_at'),
      supabase.from('subcategorias').select('*').order('nombre'),
      supabase.from('productos').select('id, sku, nombre, imagen_url, costo_base, combo_items').order('nombre'),
    ]).then(([c, m, t, l, ti, r, sTodas, pr]) => {
      setCategorias(c.data || [])
      setMateriales(m.data || [])
      materialesOcultos().then(setOcultos)
      setTarifas(t.data || [])
      setListas(l.data || [])
      setTiendas(ti.data || [])
      setRubros(r.data || [])
      setSubcategoriasTodas(sTodas.data || [])
      setProductos(pr.data || [])
      // rubroFiltro arranca vacío (Todos) para no ocultar la categoría actual
    })
  }, [])

  useEffect(() => {
    if (!form.categoria_id) { setSubcategorias([]); return }
    supabase.from('subcategorias').select('*').eq('categoria_id', form.categoria_id).order('nombre')
      .then(({ data }) => setSubcategorias(data || []))
  }, [form.categoria_id])

  const catActual = useMemo(() => categorias.find((c) => c.id === Number(form.categoria_id)), [categorias, form.categoria_id])
  const tipoFab = catActual?.tipo_fabricacion || 'Melamina'
  const listaActual = useMemo(() => listas[0] || null, [listas])

  const tarifasFiltradas = useMemo(
    () => tarifas.filter((t) =>
      tipoFab === 'Melamina' ? t.tipo !== 'Impresión 3D' : t.tipo === 'Impresión 3D' || t.tipo === 'Otro'
    ),
    [tarifas, tipoFab],
  )

  const desglose = useMemo(() => {
    if (tipoFab !== 'Melamina') return null
    const piezasDetalle = form.piezas.map((pieza) => {
      const mat = materiales.find((m) => m.id === Number(pieza.material_id))
      const costoMat = calcMaterialCost(mat, pieza)
      const incremento = Number(pieza.incremento) || 0
      return { pieza, mat, costoMat, incremento, costo: costoMat * (1 + incremento / 100) }
    })
    const tarifasDetalle = form.tarifas_sel.map((ts) => {
      const tar = tarifas.find((t) => t.id === Number(ts.tarifa_id))
      const costoTar = calcTarifaCost(tar, ts)
      const incremento = Number(ts.incremento) || 0
      return { ts, tar, costoTar, incremento, costo: costoTar * (1 + incremento / 100) }
    })
    const costoMateriales = piezasDetalle.reduce((s, d) => s + d.costo, 0)
    const costoTarifas = tarifasDetalle.reduce((s, d) => s + d.costo, 0)
    return { piezasDetalle, tarifasDetalle, costoMateriales, costoTarifas, total: costoMateriales + costoTarifas }
  }, [form.piezas, form.tarifas_sel, form.incremento, materiales, tarifas, tipoFab])

  // Combo: productos que se pueden elegir — ni combos (para no anidar) ni el propio producto.
  const productosParaCombo = useMemo(
    () => productos.filter((p) => !p.combo_items?.length && p.id !== form.id),
    [productos, form.id],
  )
  const comboDetalle = useMemo(() => {
    return (form.combo_items || []).map((it) => {
      const prod = productos.find((p) => p.id === it.producto_id)
      const costo = (Number(prod?.costo_base) || 0) * (Number(it.cantidad) || 0)
      return { ...it, prod, costo }
    })
  }, [form.combo_items, productos])
  const comboTotal = useMemo(() => comboDetalle.reduce((s, d) => s + d.costo, 0), [comboDetalle])

  const costoBase = useMemo(() => {
    if (tipoFab === 'Melamina') return desglose?.total ?? 0
    if (tipoFab === 'Combo') return comboTotal
    const tar = tarifas.find((t) => t.id === Number(form.tarifa_id))
    return calcCosto3D({ tarifa: tar, gramos: form.gramos_filamento, horas: form.imp_horas, minutos: form.imp_minutos })
  }, [form, tarifas, tipoFab, desglose, comboTotal])

  const validateSku = (v) => {
    if (!v) return 'SKU requerido'
    if (!SKU_RE.test(v)) return 'Formato: 3 letras + 6 números (ej: MEL000001 o MEL000001-V2)'
    return null
  }

  const handleSku = (v) => {
    const up = v.toUpperCase()
    set('sku', up)
    setSkuError(validateSku(up))
  }

  // Combo: agregar/quitar/cambiar cantidad de los productos que lo componen.
  const productosFiltradosCombo = useMemo(() => {
    const q = buscarCombo.trim().toLowerCase()
    if (!q) return []
    return productosParaCombo
      .filter((p) => p.nombre.toLowerCase().includes(q) || (p.sku || '').toLowerCase().includes(q))
      .slice(0, 12)
  }, [productosParaCombo, buscarCombo])

  const agregarAlCombo = (producto) => {
    setForm((f) => {
      const ya = (f.combo_items || []).find((it) => it.producto_id === producto.id)
      if (ya) return { ...f, combo_items: f.combo_items.map((it) => it.producto_id === producto.id ? { ...it, cantidad: it.cantidad + 1 } : it) }
      return { ...f, combo_items: [...(f.combo_items || []), { producto_id: producto.id, cantidad: 1 }] }
    })
    setBuscarCombo('')
  }
  const cambiarCantidadCombo = (productoId, cantidad) =>
    setForm((f) => ({ ...f, combo_items: f.combo_items.map((it) => it.producto_id === productoId ? { ...it, cantidad: Math.max(1, Number(cantidad) || 1) } : it) }))
  const quitarDelCombo = (productoId) =>
    setForm((f) => ({ ...f, combo_items: f.combo_items.filter((it) => it.producto_id !== productoId) }))

  const handleCategoriaChange = async (catId) => {
    setForm((f) => ({ ...f, categoria_id: catId, subcategoria_id: '' }))
    const cat = categorias.find((c) => c.id === Number(catId))
    if (cat && !form.id) {
      const { data } = await supabase
        .from('productos').select('sku').like('sku', `${cat.sku_prefijo}%`)
        .order('sku', { ascending: false }).limit(1)
      const prefLen = (cat.sku_prefijo || '').length
      const lastNum = data?.length ? parseInt(data[0].sku.slice(prefLen)) : 0
      const newSku = `${(cat.sku_prefijo || '').toUpperCase()}${String((isNaN(lastNum) ? 0 : lastNum) + 1).padStart(6, '0')}`
      setForm((f) => ({ ...f, categoria_id: catId, subcategoria_id: '', sku: newSku }))
      setSkuError(null)
    }
  }

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    const ext = file.name.split('.').pop()
    const path = `${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('productos').upload(path, file, { upsert: true })
    if (error) { alert('Error al subir imagen: ' + error.message); setUploading(false); return }
    const { data } = supabase.storage.from('productos').getPublicUrl(path)
    set('imagen_url', data.publicUrl)
    setUploading(false)
  }

  const handleWebCoverUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingWeb(true)
    const ext = file.name.split('.').pop()
    const path = `web/${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('productos').upload(path, file, { upsert: true })
    if (error) { alert('Error al subir imagen: ' + error.message); setUploadingWeb(false); return }
    const { data } = supabase.storage.from('productos').getPublicUrl(path)
    set('imagen_web_url', data.publicUrl)
    setUploadingWeb(false)
  }

  const handleGaleriaUpload = async (e) => {
    const files = [...(e.target.files || [])]
    if (files.length === 0) return
    setUploadingGaleria(true)
    const nuevas = []
    for (const file of files) {
      const ext = file.name.split('.').pop()
      const path = `web/${Date.now()}-${Math.round(Math.random() * 1e6)}.${ext}`
      const { error } = await supabase.storage.from('productos').upload(path, file)
      if (error) { alert('Error al subir imagen: ' + error.message); continue }
      const { data } = supabase.storage.from('productos').getPublicUrl(path)
      nuevas.push(data.publicUrl)
    }
    if (nuevas.length) setForm(f => ({ ...f, imagenes_web: [...(f.imagenes_web || []), ...nuevas] }))
    setUploadingGaleria(false)
    e.target.value = ''
  }

  const quitarImagenGaleria = (url) =>
    setForm(f => ({ ...f, imagenes_web: (f.imagenes_web || []).filter(u => u !== url) }))

  const setPieza = (idx, k, v) => setForm((f) => {
    const piezas = [...f.piezas]; piezas[idx] = { ...piezas[idx], [k]: v }; return { ...f, piezas }
  })
  const addPieza = () => { setForm((f) => ({ ...f, piezas: [...f.piezas, { ...blankPieza }] })); setExpandedPieza(form.piezas.length) }
  const removePieza = (idx) => { setForm((f) => ({ ...f, piezas: f.piezas.filter((_, i) => i !== idx) })); setExpandedPieza((p) => p === idx ? null : p > idx ? p - 1 : p) }

  const setTarifaSel = (idx, k, v) => setForm((f) => {
    const tarifas_sel = [...f.tarifas_sel]; tarifas_sel[idx] = { ...tarifas_sel[idx], [k]: v }; return { ...f, tarifas_sel }
  })
  const addTarifa = () => {
    setForm((f) => ({ ...f, tarifas_sel: [...f.tarifas_sel, { ...blankTarifaSel }] }))
    setExpandedTarifa(form.tarifas_sel.length)
  }
  const removeTarifa = (idx) => {
    setForm((f) => ({ ...f, tarifas_sel: f.tarifas_sel.filter((_, i) => i !== idx) }))
    setExpandedTarifa((p) => p === idx ? null : p > idx ? p - 1 : p)
  }

  const getPiezaLabel = (pieza) => {
    const mat = materiales.find((m) => m.id === Number(pieza.material_id))
    if (!mat) return 'Sin configurar'
    const tipo = mat.tipo_medida || 'placa'
    const parts = [mat.nombre]
    if (tipo === 'placa' && pieza.ancho && pieza.alto) parts.push(`${pieza.ancho}×${pieza.alto} cm · ×${pieza.cantidad}`)
    if (tipo === 'peso')     parts.push(`${pieza.gramos} gr`)
    if (tipo === 'unidad')   parts.push(`×${pieza.cantidad}`)
    if (tipo === 'longitud') parts.push(`${pieza.metros} m`)
    return parts.join(' · ')
  }

  const handleSave = async (mode = 'close') => {
    const err = validateSku(form.sku)
    if (err) return setSkuError(err)
    if (!form.nombre) return alert('El nombre es requerido')
    if (!form.categoria_id) return alert('Seleccioná una categoría')
    if (tipoFab === 'Combo' && !(form.combo_items || []).length) return alert('Agregá al menos un producto al combo.')
    if (form.video_url?.trim() && !youtubeId(form.video_url)) {
      setTab('web')
      return alert('El link de YouTube no es válido. Pegá el link del Short (ej. https://youtube.com/shorts/xxxxxxxxxxx) o dejá el campo vacío.')
    }
    setSaving(true)
    const payload = {
      nombre: form.nombre, sku: form.sku, descripcion: form.descripcion || null,
      categoria: tipoFab,
      categoria_id: Number(form.categoria_id),
      subcategoria_id: form.subcategoria_id ? Number(form.subcategoria_id) : null,
      alto_producto: form.alto_producto !== '' ? Number(form.alto_producto) : null,
      ancho_producto: form.ancho_producto !== '' ? Number(form.ancho_producto) : null,
      imagen_url: form.imagen_url || null,
      imagen_web_url: form.imagen_web_url || null,
      imagenes_web: form.imagenes_web || [],
      video_url: form.video_url?.trim() || null,
      mostrar_en_catalogo: form.mostrar_en_catalogo !== false,
      ml_titulo: form.ml_titulo?.trim() || null,
      ml_descripcion: form.ml_descripcion?.trim() || null,
      ml_imagenes: form.ml_imagenes || [],
      ml_atributos: form.ml_atributos || {},
      ml_categoria_id: form.ml_categoria_id?.trim() || null,
      ml_precio: Number(form.ml_precio) > 0 ? Number(form.ml_precio) : null,
      usar_imagenes_compartidas: form.usar_imagenes_compartidas !== false,
      categorias_web_ids: form.categorias_web_ids || [],
      seo_titulo: form.seo_titulo || null,
      seo_descripcion: form.seo_descripcion || null,
      peso_kg: form.peso_kg !== '' ? Number(form.peso_kg) : null,
      paquete_largo: form.paquete_largo !== '' ? Number(form.paquete_largo) : null,
      paquete_ancho: form.paquete_ancho !== '' ? Number(form.paquete_ancho) : null,
      paquete_alto: form.paquete_alto !== '' ? Number(form.paquete_alto) : null,
      tiendas_ids: form.tiendas_ids || [],
      tiendas_excluidas: form.tiendas_excluidas || [],
      incremento: Number(form.incremento) || 0,
      piezas: tipoFab === 'Melamina' ? form.piezas : null,
      tarifas_producto: tipoFab === 'Melamina' ? form.tarifas_sel : null,
      material_id: null, tarifa_id: tipoFab === 'Impresión 3D' ? Number(form.tarifa_id) || null : null,
      ancho_pieza: null, alto_pieza: null, cantidad_piezas: null, fab_minutos: null, fab_segundos: null,
      gramos_filamento: tipoFab === 'Impresión 3D' ? Number(form.gramos_filamento) || null : null,
      imp_horas: tipoFab === 'Impresión 3D' ? Number(form.imp_horas) || null : null,
      imp_minutos: tipoFab === 'Impresión 3D' ? Number(form.imp_minutos) || null : null,
      combo_items: tipoFab === 'Combo' ? form.combo_items || [] : null,
      costo_base: costoBase,
      stock_actual: form.stock_actual !== '' ? Number(form.stock_actual) : 0,
      promo_activa: !!form.promo_activa,
      promo_tipo: form.promo_activa ? form.promo_tipo : null,
      promo_valor: form.promo_activa && form.promo_valor !== '' ? Number(form.promo_valor) : null,
      promo_lleva: form.promo_activa && form.promo_tipo === 'nxm' ? Number(form.promo_lleva) || 1 : null,
      promo_paga: form.promo_activa && form.promo_tipo === 'nxm' ? Number(form.promo_paga) || 1 : null,
      promo_canal: form.promo_activa ? form.promo_canal : null,
      promo_fecha_desde: form.promo_fecha_desde || null,
      promo_fecha_hasta: form.promo_fecha_hasta || null,
      activo: form.activo !== false,
    }
    // Múltiplo de compra en el portal mayorista (2, 3 o vacío = automático según el alto).
    // Solo se manda si tiene valor o ya tenía uno, para que guardar un producto no dependa
    // de haber corrido supabase_mayorista.sql.
    if (form.multiplo_mayorista || initial?.multiplo_mayorista != null) {
      payload.multiplo_mayorista = form.multiplo_mayorista ? Number(form.multiplo_mayorista) : null
    }
    const res = form.id
      ? await supabase.from('productos').update(payload).eq('id', form.id)
      : await supabase.from('productos').insert(payload)
    setSaving(false)
    if (res.error) return alert('Error: ' + res.error.message)
    limpiarDraft()

    // Versión liviana de la foto principal (la que usan las pantallas): si es nueva o cambió, se genera en segundo
    // plano. La original no se toca. Si falla, las pantallas usan la original.
    if (payload.imagen_url && (payload.imagen_url !== (initial?.imagen_url || '') || payload.sku !== initial?.sku)) {
      asegurarLiviana(payload.sku, payload.imagen_url)
    }

    // Sincronizar en background con tiendas WooCommerce asignadas
    syncToWoo({
      tiendas,
      listas,
      producto: {
        id:            form.id,
        categoria_id:  payload.categoria_id,
        sku:           payload.sku,
        nombre:        payload.nombre,
        descripcion:   payload.descripcion || '',
        costo_base:    costoBase,
        imagen_web_url: form.imagen_web_url || '',
        imagen_url:    form.imagen_url || '',
        imagenes_web:  form.imagenes_web || [],
        video_url:     payload.video_url,
        usar_imagenes_compartidas: payload.usar_imagenes_compartidas,
        categorias_web: (form.categorias_web_ids || [])
          .map(id => subcategoriasTodas.find(s => String(s.id) === String(id))?.nombre)
          .filter(Boolean),
        seo_titulo:      payload.seo_titulo,
        seo_descripcion: payload.seo_descripcion,
        peso_kg:         payload.peso_kg,
        paquete_largo:   payload.paquete_largo,
        paquete_ancho:   payload.paquete_ancho,
        paquete_alto:    payload.paquete_alto,
        activo:        payload.activo,
        tiendas_ids:   payload.tiendas_ids,
        tiendas_excluidas: payload.tiendas_excluidas,
        subcategoria_id:   payload.subcategoria_id,
        promo_activa:      payload.promo_activa,
        promo_tipo:        payload.promo_tipo,
        promo_valor:       payload.promo_valor,
        promo_lleva:       payload.promo_lleva,
        promo_paga:        payload.promo_paga,
        promo_canal:       payload.promo_canal,
        promo_fecha_desde: payload.promo_fecha_desde,
        promo_fecha_hasta: payload.promo_fecha_hasta,
      },
      // Cómo estaba antes de guardar: si dejó de ir a una tienda por subcategoría, se despublica allá.
      antes: initial?.id ? initial : null,
    }).catch(err => console.error('[wooSync]', err))

    // Enviar al portal mayorista (si hay una tienda mayorista activa; si no, no hace nada)
    if (payload.sku) syncMayorista({ skus: [payload.sku] }).catch(err => console.error('[mayoristaSync]', err))

    // Si es una edición, recalcular en background todas las CC pendientes
    // que contengan este producto, sin bloquear el flujo de guardado.
    if (form.id) {
      recalcularCCPorProductos([form.id])
        .then(({ ventasActualizadas, clientesAfectados }) => {
          if (ventasActualizadas > 0) {
            console.log(
              `[CC Auto] Precios actualizados en ${ventasActualizadas} venta(s) ` +
              `de ${clientesAfectados} cliente(s) en cuenta corriente.`
            )
          }
        })
        .catch(err => console.error('[CC Auto] Error al recalcular CC:', err))
    }

    if (mode === 'next') {
      // Notificar al padre que recargue la lista, pero SIN cerrar el modal
      onSavedNext?.()
      // Mostrar flash "Guardado " por 1.8 s
      setSavedFlash(true)
      setTimeout(() => setSavedFlash(false), 1800)
      // Mantener categoría seleccionada y generar nuevo SKU automáticamente
      const catId = form.categoria_id
      const cat = categorias.find((c) => c.id === Number(catId))
      let newSku = ''
      if (cat) {
        const { data } = await supabase
          .from('productos').select('sku').like('sku', `${cat.sku_prefijo}%`)
          .order('sku', { ascending: false }).limit(1)
        const lastNum = data?.length ? parseInt(data[0].sku.slice(3)) : 0
        newSku = `${cat.sku_prefijo}${String(lastNum + 1).padStart(6, '0')}`
      }
      setForm({
        ...blank,
        categoria_id: catId,
        subcategoria_id: '',
        sku: newSku,
        tiendas_ids: form.tiendas_ids,  // mantener los canales de venta también
      })
      setSkuError(null)
      setExpandedPieza(0)
      setExpandedTarifa(0)
      // Scroll al top del modal para ver el nuevo form
      document.querySelector('.modal-body')?.scrollTo({ top: 0, behavior: 'smooth' })
    } else if (mode === 'variant') {
      // Guardar ok → generar SKU de variante y re-abrir el form pre-cargado
      const baseSku = form.sku.replace(/-V\d+$/, '') // quitar sufijo -Vn si ya es variante
      const variantRegex = new RegExp(`^${baseSku.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-V(\\d+)$`)
      const { data: existingVariants } = await supabase
        .from('productos').select('sku').like('sku', `${baseSku}-V%`)
      const nums = (existingVariants ?? []).map(p => {
        const m = p.sku?.match(variantRegex)
        return m ? parseInt(m[1]) : 0
      }).filter(n => n > 0)
      const nextNum = nums.length > 0 ? Math.max(...nums) + 1 : 1
      const variantSku = `${baseSku}-V${nextNum}`

      onSavedNext?.() // recargar lista en el padre
      onSavedVariant?.({
        // Datos heredados del producto base
        nombre:           form.nombre,
        descripcion:      form.descripcion ?? '',
        sku:              variantSku,
        categoria_id:     form.categoria_id,
        subcategoria_id:  form.subcategoria_id,
        imagen_url:       form.imagen_url ?? null,
        imagen_web_url:   form.imagen_web_url ?? null,
        imagenes_web:     [],
        video_url:        '',
        ml_titulo: '', ml_descripcion: '', ml_imagenes: [], ml_atributos: {}, ml_precio: null,
        usar_imagenes_compartidas: form.usar_imagenes_compartidas !== false,
        incremento:       form.incremento ?? 0,
        tiendas_ids:      form.tiendas_ids ?? [],
        tiendas_excluidas: form.tiendas_excluidas ?? [],
        categorias_web_ids: form.categorias_web_ids ?? [],
        // Dimensiones, embalaje, SEO y materiales se resetean para que el
        // usuario ingrese los valores propios de la variante
        alto_producto:    '',
        ancho_producto:   '',
        peso_kg:          '',
        paquete_largo:    '',
        paquete_ancho:    '',
        paquete_alto:     '',
        seo_titulo:       '',
        seo_descripcion:  '',
        piezas:           [{ ...blankPieza }],
        tarifas_producto: [{ ...blankTarifaSel }],
        gramos_filamento: 0,
        imp_horas:        0,
        imp_minutos:      0,
        tarifa_id:        '',
        // sin id → modo insertar
      })
    } else {
      onSaved()
    }
  }

  // ── Bloque reutilizable: materiales/piezas ───────────────────────────────
  const renderMateriales = () => (
    <div style={{ display:'flex', flexDirection:'column', gap:5 }}>
      <div style={{ fontSize:12, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.04em' }}>Materiales / Piezas</div>
      <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
        {form.piezas.map((pieza, idx) => (
          <div key={idx} style={{ border:'1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow:'hidden' }}>
            <div style={{ display:'flex', alignItems:'center', padding:'5px 8px', background: expandedPieza === idx ? 'var(--bg-highlight)' : 'var(--bg-card)', gap:6 }}>
              <span style={{ fontSize:12, fontWeight:600, minWidth:48, color:'var(--text-muted)' }}>Pieza {idx+1}</span>
              <span style={{ flex:1, fontSize:12 }}>{getPiezaLabel(pieza)}</span>
              <button className="btn btn-sm btn-ghost" onClick={() => setExpandedPieza(expandedPieza === idx ? null : idx)} style={{ fontSize:12, padding:'3px 9px' }}>{expandedPieza === idx ? 'Cerrar' : 'Editar'}</button>
              {form.piezas.length > 1 && <button className="btn btn-sm btn-ghost" onClick={() => removePieza(idx)} style={{ color:'var(--danger)', fontSize:12, padding:'3px 9px' }}>✕</button>}
            </div>
            {expandedPieza === idx && (
              <div style={{ padding:10, borderTop:'1px solid var(--border)', background:'var(--bg-muted)' }}>
                {(() => {
                  const mat = materiales.find(m => m.id === Number(pieza.material_id))
                  const tipo = mat?.tipo_medida || 'placa'
                  const sinInsumo = !pieza.material_id
                  const disStyle = sinInsumo ? { opacity:0.4, pointerEvents:'none' } : {}
                  return (
                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:6 }}>
                      <F label="Insumo" col={2}>
                        <select className="select" style={si()} value={pieza.material_id} onChange={e => setPieza(idx,'material_id',e.target.value)}>
                          <option value="">— Seleccionar insumo —</option>
                          {paraElegir(materiales, ocultos, pieza.material_id).map(m=><option key={m.id} value={m.id}>{padId(m.id)} · {m.nombre}</option>)}
                        </select>
                      </F>
                      {sinInsumo ? (
                        <div style={{ gridColumn:'span 2', padding:'6px 0', fontSize:11, color:'var(--text-muted)', textAlign:'center' }}>
                          Primero seleccioná el insumo
                        </div>
                      ) : (<>
                        {tipo==='placa' && <>
                          <F label="Alto (cm)"><input className="input" style={si()} type="number" step="0.1" value={pieza.alto} onChange={e=>setPieza(idx,'alto',e.target.value)} /></F>
                          <F label="Ancho (cm)"><input className="input" style={si()} type="number" step="0.1" value={pieza.ancho} onChange={e=>setPieza(idx,'ancho',e.target.value)} /></F>
                          <F label="Cantidad"><input className="input" style={si()} type="number" value={pieza.cantidad} onChange={e=>setPieza(idx,'cantidad',e.target.value)} /></F>
                        </>}
                        {tipo==='peso'    && <F label="Gramos (gr)"><input className="input" style={si()} type="number" step="0.1" value={pieza.gramos||0} onChange={e=>setPieza(idx,'gramos',e.target.value)} /></F>}
                        {tipo==='unidad'  && <F label="Cantidad"><input className="input" style={si()} type="number" value={pieza.cantidad} onChange={e=>setPieza(idx,'cantidad',e.target.value)} /></F>}
                        {tipo==='longitud'&& <F label="Metros"><input className="input" style={si()} type="number" step="0.01" value={pieza.metros||0} onChange={e=>setPieza(idx,'metros',e.target.value)} /></F>}
                        <F label="Incremento (%)"><input className="input" style={si()} type="number" step="0.01" placeholder="0" value={pieza.incremento} onChange={e=>setPieza(idx,'incremento',e.target.value)} /></F>
                      </>)}
                    </div>
                  )
                })()}
              </div>
            )}
          </div>
        ))}
      </div>
      <div style={{ textAlign:'right' }}>
        <button className="btn btn-sm btn-ghost" onClick={addPieza} style={{ fontSize:12 }}>+ Agregar pieza</button>
      </div>
    </div>
  )

  // ── Bloque reutilizable: tarifas ─────────────────────────────────────────
  const renderTarifas = () => (
    <div style={{ display:'flex', flexDirection:'column', gap:5 }}>
      <div style={{ fontSize:12, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.04em' }}>Tarifas de fabricación</div>
      <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
        {form.tarifas_sel.map((ts, idx) => {
          const tar = tarifas.find(t => t.id === Number(ts.tarifa_id))
          const lbl = [tar?.nombre, (ts.fab_minutos||ts.fab_segundos)?`${ts.fab_minutos}m ${ts.fab_segundos}s`:null, ts.incremento>0?`+${ts.incremento}%`:null].filter(Boolean).join(' · ') || 'Sin configurar'
          return (
            <div key={idx} style={{ border:'1px solid var(--border)', borderRadius: 'var(--radius-sm)', overflow:'hidden' }}>
              <div style={{ display:'flex', alignItems:'center', padding:'5px 8px', background: expandedTarifa === idx ? 'var(--bg-highlight)' : 'var(--bg-card)', gap:6 }}>
                <span style={{ fontSize:12, fontWeight:600, minWidth:54, color:'var(--text-muted)' }}>Tarifa {idx+1}</span>
                <span style={{ flex:1, fontSize:12 }}>{lbl}</span>
                <button className="btn btn-sm btn-ghost" onClick={() => setExpandedTarifa(expandedTarifa === idx ? null : idx)} style={{ fontSize:12, padding:'3px 9px' }}>{expandedTarifa === idx ? 'Cerrar' : 'Editar'}</button>
                {form.tarifas_sel.length > 1 && <button className="btn btn-sm btn-ghost" onClick={() => removeTarifa(idx)} style={{ color:'var(--danger)', fontSize:12, padding:'3px 9px' }}>✕</button>}
              </div>
              {expandedTarifa === idx && (
                <div style={{ padding:10, borderTop:'1px solid var(--border)', background:'var(--bg-muted)' }}>
                  <div style={{ display:'grid', gridTemplateColumns:'2fr 1fr 1fr', gap:6 }}>
                    <F label="Tarifa">
                      <select className="select" style={si()} value={ts.tarifa_id} onChange={e=>setTarifaSel(idx,'tarifa_id',e.target.value)}>
                        <option value="">— Seleccionar tarifa —</option>
                        {tarifasFiltradas.map(t=><option key={t.id} value={t.id}>{padId(t.id)} · {t.nombre}</option>)}
                      </select>
                    </F>
                    {!ts.tarifa_id ? (
                      <div style={{ gridColumn:'span 2', display:'flex', alignItems:'center', fontSize:11, color:'var(--text-muted)', paddingLeft:4 }}>
                        Primero seleccioná la tarifa
                      </div>
                    ) : (<>
                      <F label="Tiempo (min / seg)">
                        <div style={{ display:'flex', gap:4 }}>
                          <input className="input" style={si()} type="number" placeholder="min" value={ts.fab_minutos} onChange={e=>setTarifaSel(idx,'fab_minutos',e.target.value)} />
                          <input className="input" style={si()} type="number" placeholder="seg" value={ts.fab_segundos}
                            onChange={e=>setTarifaSel(idx,'fab_segundos',e.target.value)}
                            onBlur={e=>{ const {segs,extraMins}=snapSegs(e.target.value); setTarifaSel(idx,'fab_segundos',segs); if(extraMins) setTarifaSel(idx,'fab_minutos',(Number(ts.fab_minutos)||0)+extraMins) }} />
                        </div>
                      </F>
                      <F label="Incr. (%)"><input className="input" style={si()} type="number" step="0.01" placeholder="0" value={ts.incremento} onChange={e=>setTarifaSel(idx,'incremento',e.target.value)} /></F>
                    </>)}
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <div style={{ textAlign:'right' }}>
        <button className="btn btn-sm btn-ghost" onClick={addTarifa} style={{ fontSize:12 }}>+ Agregar tarifa</button>
      </div>
    </div>
  )

  // ── Estilos de columna — sin scroll, padding ajustado ────────────────────
  const col = {
    overflowY: 'hidden',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    padding: '14px 16px',
  }
  const secLabel = (txt) => (
    <div style={{ fontSize:11, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase', letterSpacing:'0.06em', paddingBottom:5, borderBottom:'1px solid var(--border)' }}>{txt}</div>
  )

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth:'min(1500px, 99vw)', width:'100%', display:'flex', flexDirection:'column', maxHeight:'92vh' }}>
        <div className="modal-header">
          <h3>{form.id ? 'Editar producto' : 'Nuevo producto'}</h3>
          <div style={{ display:'flex', gap:4, marginLeft:'auto', marginRight:12 }}>
            <button type="button" onClick={()=>setTab('general')} className="btn btn-sm" style={{ background:tab==='general'?'var(--primary)':undefined, color:tab==='general'?'var(--on-primary)':undefined, borderColor:tab==='general'?'var(--primary)':undefined }}>Producto</button>
            <button type="button" onClick={()=>setTab('web')} className="btn btn-sm" style={{ background:tab==='web'?'var(--primary)':undefined, color:tab==='web'?'var(--on-primary)':undefined, borderColor:tab==='web'?'var(--primary)':undefined }}> Web</button>
            <button type="button" onClick={()=>setTab('ml')} className="btn btn-sm" style={{ background:tab==='ml'?'#d97706':undefined, color:tab==='ml'?'white':undefined, borderColor:tab==='ml'?'#d97706':undefined }}>Mercado Libre</button>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={handleCancel}>✕</button>
        </div>

        {/* 3 columnas sin scroll — footer siempre visible */}
        <div className="modal-body producto-form-body" style={{ padding:0, flex:1, minHeight:0, display: tab==='general' ? 'grid' : 'block', gridTemplateColumns:'0.75fr 1.3fr 0.65fr', overflow: tab==='general' ? 'hidden' : 'auto' }}>
          {tab !== 'general' ? null : (
          <div style={{ display:'contents' }}>

            {/* ══ COL 1 — Características ══════════════════ */}
            <div className="producto-form-col" style={{ ...col, borderRight:'1px solid var(--border)' }}>
              {secLabel('Características')}

              {/* Nombre + SKU */}
              <div className="pf-grid2" style={{ display:'grid', gridTemplateColumns:'2fr 1fr', gap:8 }}>
                <F label="Nombre"><input className="input" style={si()} value={form.nombre} onChange={e=>set('nombre',e.target.value)} /></F>
                <F label="SKU">
                  <input className="input" style={si(skuError?{borderColor:'var(--danger)'}:{})} value={form.sku} onChange={e=>handleSku(e.target.value)} placeholder="Auto" maxLength={9} />
                  {skuError && <span style={{ fontSize:10, color:'var(--danger)', lineHeight:1.2 }}>{skuError}</span>}
                </F>
              </div>

              {/* Rubro chips */}
              {rubros.length > 0 && (
                <F label="Rubro">
                  <div style={{ display:'flex', flexWrap:'wrap', gap:4 }}>
                    <button type="button" onClick={()=>setRubroFiltro('')} style={{ padding:'2px 9px', borderRadius: 'var(--radius-sm)', fontSize:11, cursor:'pointer', border:`1px solid ${!rubroFiltro?'var(--primary)':'var(--border)'}`, background:!rubroFiltro?'var(--primary-faint)':'var(--bg-cell)', color:!rubroFiltro?'var(--primary)':'var(--text-muted)', fontWeight:!rubroFiltro?600:400 }}>Todos</button>
                    {rubros.map(r => {
                      const sel = rubroFiltro === String(r.id)
                      return <button key={r.id} type="button" onClick={()=>setRubroFiltro(String(r.id))} style={{ display:'inline-flex', alignItems:'center', gap:3, padding:'2px 9px', borderRadius: 'var(--radius-sm)', cursor:'pointer', fontSize:11, border:`1px solid ${sel?r.color:'var(--border)'}`, background:sel?`${r.color}18`:'var(--bg-cell)', color:sel?r.color:'var(--text-muted)', fontWeight:sel?600:400 }}>{r.emoji&&<span>{r.emoji}</span>}{r.nombre}</button>
                    })}
                  </div>
                </F>
              )}

              {/* Categoría + Subcategoría */}
              <div className="pf-grid2" style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8 }}>
                <F label="Categoría">
                  <select className="select" style={si()} value={form.categoria_id} onChange={e=>handleCategoriaChange(e.target.value)}>
                    <option value="">— Seleccionar —</option>
                    {(rubroFiltro?categorias.filter(c=>String(c.rubro_id)===rubroFiltro):categorias).filter(c=>c.org_id===orgId).map(c=><option key={c.id} value={c.id}>{c.nombre}</option>)}
                  </select>
                  {(()=>{ const cat=form.categoria_id?categorias.find(c=>c.id===Number(form.categoria_id)):null; const rub=cat?.rubro_id?rubros.find(r=>r.id===cat.rubro_id):null; return rub?<span style={{ fontSize:10, color:rub.color, marginTop:2 }}>{rub.emoji} {rub.nombre}</span>:null })()}
                </F>
                <F label="Subcategoría">
                  <select className="select" style={si()} value={form.subcategoria_id} onChange={e=>set('subcategoria_id',e.target.value)} disabled={!form.categoria_id||subcategorias.length===0}>
                    <option value="">{!form.categoria_id?'— Elegí cat. —':subcategorias.length===0?'— Sin subcat. —':'— Seleccionar —'}</option>
                    {subcategorias.map(s=><option key={s.id} value={s.id}>{s.nombre}</option>)}
                  </select>
                </F>
              </div>

              {/* Alto + Ancho + Stock */}
              <div className="pf-grid2" style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8 }}>
                <F label="Alto (cm)"><input className="input" style={si()} type="number" step="0.1" value={form.alto_producto} onChange={e=>set('alto_producto',e.target.value)} placeholder="0" /></F>
                <F label="Ancho (cm)"><input className="input" style={si()} type="number" step="0.1" value={form.ancho_producto} onChange={e=>set('ancho_producto',e.target.value)} placeholder="0" /></F>
                <F label="Stock actual">
                  <input className="input" style={si()} type="number" step="1" value={form.stock_actual} onChange={e=>set('stock_actual',e.target.value)} placeholder="0" />
                  <span style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>Se descuenta solo con cada venta. Corregilo a mano cuando quieras (ej. después de fabricar).</span>
                </F>
                <F label="Mayorista">
                  <select className="input" style={si()} value={form.multiplo_mayorista ?? ''} onChange={e=>set('multiplo_mayorista', e.target.value)}>
                    <option value="">Auto</option>
                    <option value="2">2</option>
                    <option value="3">3</option>
                  </select>
                  <span style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 2 }}>Unidades por modelo en el portal mayorista. Auto = lo define el portal según el alto (entre 24 y 36 cm → 3, resto → 2) o lo que se haya editado allá.</span>
                </F>
              </div>

              {/* Imagen — versión ultra compacta */}
              <F label="Imagen">
                {form.imagen_url ? (
                  <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                    <div style={{ position:'relative', flexShrink:0 }}>
                      <img src={form.imagen_url} alt="" style={{ width:52, height:52, objectFit:'contain', borderRadius: 'var(--radius-sm)', border:'1px solid var(--border)', background:'#ffffff', display:'block' }} />
                      <button onClick={()=>set('imagen_url','')} style={{ position:'absolute', top:-5, right:-5, background:'var(--danger)', color:'#fff', border:'none', borderRadius:'50%', width:16, height:16, fontSize:10, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>✕</button>
                    </div>
                    <label style={{ cursor:'pointer' }}>
                      <input type="file" accept="image/*" style={{ display:'none' }} onChange={handleImageUpload} disabled={uploading} />
                      <span className="btn btn-sm" style={{ fontSize:11 }}>{uploading?'Subiendo...':'Cambiar'}</span>
                    </label>
                  </div>
                ) : (
                  <label style={{ cursor: uploading?'not-allowed':'pointer' }}>
                    <input type="file" accept="image/*" style={{ display:'none' }} onChange={handleImageUpload} disabled={uploading} />
                    <div style={{ display:'flex', alignItems:'center', gap:8, padding:'6px 10px', border:'1px dashed var(--primary)', borderRadius: 'var(--radius-sm)', background:'var(--bg-highlight)' }}>
                      
                      <span style={{ fontSize:12, color:'var(--primary)', fontWeight:500 }}>{uploading?'Subiendo...':'Subir imagen del producto'}</span>
                      <span style={{ fontSize:11, color:'var(--text-muted)', marginLeft:'auto' }}>JPG · PNG · WEBP</span>
                    </div>
                  </label>
                )}
              </F>
            </div>

            {/* ══ COL 2 — Materiales + Tarifas (o productos del combo) ═════ */}
            <div className="producto-form-col" style={{ ...col, borderRight:'1px solid var(--border)' }}>
              {secLabel(tipoFab === 'Combo' ? 'Productos del combo' : 'Materiales y tarifas')}

              {!form.categoria_id
                ? <div style={{ marginTop:20, textAlign:'center', color:'var(--text-muted)', fontSize:12 }}>Elegí una categoría</div>
                : tipoFab === 'Melamina'
                  ? <>{renderMateriales()}<div style={{ height:1, background:'var(--border)', margin:'4px 0' }} />{renderTarifas()}</>
                  : tipoFab === 'Combo'
                  ? (
                    <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
                      <div style={{ position:'relative' }}>
                        <input className="input" style={si()} placeholder="Buscar producto por nombre o SKU..." value={buscarCombo} onChange={e=>setBuscarCombo(e.target.value)} />
                        {productosFiltradosCombo.length > 0 && (
                          <div style={{ position:'absolute', top:'100%', left:0, right:0, zIndex:20, background:'var(--bg-card)', border:'1px solid var(--border)', borderRadius: 'var(--radius-sm)', maxHeight:220, overflowY:'auto', boxShadow:'0 4px 12px rgba(0,0,0,0.08)', marginTop:2 }}>
                            {productosFiltradosCombo.map(p => (
                              <div key={p.id} onClick={() => agregarAlCombo(p)}
                                style={{ padding:'8px 12px', borderBottom:'1px solid var(--border)', cursor:'pointer', display:'flex', alignItems:'center', gap:10 }}
                                onMouseEnter={e => e.currentTarget.style.background='var(--bg-muted)'}
                                onMouseLeave={e => e.currentTarget.style.background='var(--bg-card)'}>
                                <div style={{ flex:1, minWidth:0 }}>
                                  <strong style={{ fontSize:14 }}>{p.nombre}</strong>
                                  <div><code style={{ fontSize:11, color:'var(--text-muted)' }}>{p.sku}</code></div>
                                </div>
                                <span style={{ fontSize:12, color:'var(--text-muted)' }}>{fmtMoney(p.costo_base)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {comboDetalle.length === 0 ? (
                        <div style={{ textAlign:'center', color:'var(--text-muted)', fontSize:12, padding:'10px 0' }}>Buscá y agregá los productos que componen el combo.</div>
                      ) : (
                        <table className="table">
                          <thead><tr><th>Producto</th><th style={{ textAlign:'right' }}>Cant.</th><th style={{ textAlign:'right' }}>Costo</th><th></th></tr></thead>
                          <tbody>
                            {comboDetalle.map(it => (
                              <tr key={it.producto_id}>
                                <td>
                                  <strong style={{ fontSize:13 }}>{it.prod?.nombre || '(producto eliminado)'}</strong>
                                  <div style={{ fontSize:11, color:'var(--text-muted)' }}>{it.prod?.sku}</div>
                                </td>
                                <td style={{ textAlign:'right' }}>
                                  <input type="number" min={1} value={it.cantidad} onChange={e=>cambiarCantidadCombo(it.producto_id, e.target.value)}
                                    className="input" style={{ width:56, textAlign:'right', padding:'4px 7px', fontSize:13 }} />
                                </td>
                                <td style={{ textAlign:'right', fontSize:13 }}>{fmtMoney(it.costo)}</td>
                                <td style={{ textAlign:'right' }}>
                                  <button className="btn btn-sm btn-ghost" onClick={() => quitarDelCombo(it.producto_id)} style={{ color:'var(--danger)', fontSize:12 }}>Quitar</button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )
                  : (
                    <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
                      <F label="Tarifa de impresión"><select className="select" style={si()} value={form.tarifa_id} onChange={e=>set('tarifa_id',e.target.value)}><option value="">— Seleccionar —</option>{tarifasFiltradas.map(t=><option key={t.id} value={t.id}>{padId(t.id)} · {t.nombre}</option>)}</select></F>
                      <F label="Gramos de filamento"><input className="input" style={si()} type="number" step="0.1" value={form.gramos_filamento} onChange={e=>set('gramos_filamento',e.target.value)} /></F>
                      <F label="Tiempo de impresión (hs / min)">
                        <div style={{ display:'flex', gap:6 }}>
                          <input className="input" style={si()} type="number" placeholder="hs" value={form.imp_horas} onChange={e=>set('imp_horas',e.target.value)} />
                          <input className="input" style={si()} type="number" placeholder="min" value={form.imp_minutos} onChange={e=>set('imp_minutos',e.target.value)} />
                        </div>
                      </F>
                    </div>
                  )
              }
            </div>

            {/* ══ COL 3 — Costos (angosta, sin scroll) ═════ */}
            <div className="producto-form-col" style={{ ...col, overflowY:'hidden', gap:7, padding:'12px 12px', background:'var(--bg-muted)' }}>
              {secLabel('Costos y precios')}

              {!form.categoria_id
                ? <div style={{ marginTop:16, textAlign:'center', color:'var(--text-muted)', fontSize:11 }}>Elegí una categoría</div>
                : (
                  <>
                    {/* Desglose */}
                    {tipoFab==='Melamina' && desglose && (
                      <div style={{ fontSize:12, display:'flex', flexDirection:'column', gap:2 }}>
                        {desglose.piezasDetalle.map((d,i)=>(
                          <div key={i} style={{ display:'flex', justifyContent:'space-between', padding:'1px 0', borderBottom:'1px solid var(--border)' }}>
                            <span style={{ color:'var(--text-muted)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', maxWidth:'55%' }}>P{i+1}{d.mat?` ${d.mat.nombre}`:''}</span>
                            <span style={{ fontWeight:600, whiteSpace:'nowrap' }}>{fmtMoney(d.costo)}</span>
                          </div>
                        ))}
                        {desglose.tarifasDetalle.map((d,i)=>(
                          <div key={i} style={{ display:'flex', justifyContent:'space-between', padding:'1px 0', borderBottom:'1px solid var(--border)' }}>
                            <span style={{ color:'var(--text-muted)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', maxWidth:'55%' }}>T{i+1}{d.tar?` ${d.tar.nombre}`:''}</span>
                            <span style={{ fontWeight:600, whiteSpace:'nowrap' }}>{fmtMoney(d.costo)}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {tipoFab==='Combo' && comboDetalle.length > 0 && (
                      <div style={{ fontSize:12, display:'flex', flexDirection:'column', gap:2 }}>
                        {comboDetalle.map((d) => (
                          <div key={d.producto_id} style={{ display:'flex', justifyContent:'space-between', padding:'1px 0', borderBottom:'1px solid var(--border)' }}>
                            <span style={{ color:'var(--text-muted)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', maxWidth:'55%' }}>×{d.cantidad} {d.prod?.nombre || '—'}</span>
                            <span style={{ fontWeight:600, whiteSpace:'nowrap' }}>{fmtMoney(d.costo)}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Costo base */}
                    <div style={{ background:'var(--bg-highlight)', border:'1px solid var(--primary)', borderRadius: 'var(--radius-sm)', padding:'7px 9px' }}>
                      <div style={{ fontSize:11, color:'var(--primary)', fontWeight:600, textTransform:'uppercase' }}>Costo base</div>
                      <div style={{ fontSize:22, fontWeight:700, color:'var(--primary)', lineHeight:1.2 }}>{fmtMoney(costoBase)}</div>
                    </div>

                    {/* Precio por lista */}
                    {listas.length > 0 && costoBase > 0 && (
                      <div style={{ display:'flex', flexDirection:'column', gap:3 }}>
                        <div style={{ fontSize:11, fontWeight:700, color:'var(--text-muted)', textTransform:'uppercase' }}>Precio de venta</div>
                        {listas.map(l=>(
                          <div key={l.id} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'4px 8px', borderRadius: 'var(--radius-sm)', background:'var(--bg-cell)', border:'1px solid var(--border)' }}>
                            <span style={{ fontSize:12, color:'var(--text-muted)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', maxWidth:'48%' }}>{l.nombre}</span>
                            <span style={{ fontSize:14, fontWeight:700, color:'var(--success)', whiteSpace:'nowrap' }}>{fmtMoney(precioVenta(costoBase,l))}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )
              }
            </div>

          </div>
          )}

          {tab === 'web' && (
            <div style={{ padding:'18px 20px', display:'flex', flexDirection:'column', gap:20, maxWidth:900 }}>

              {/* Catálogo público */}
              <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', userSelect:'none' }}>
                <input type="checkbox" checked={form.mostrar_en_catalogo !== false} onChange={e=>set('mostrar_en_catalogo', e.target.checked)} />
                <span style={{ fontSize:13, fontWeight:600 }}>Mostrar en el catálogo público</span>
                <span style={{ fontSize:12, color:'var(--text-muted)' }}>— destildado, este producto no sale en el catálogo (aunque esté activo)</span>
              </label>

              {/* Fotos */}
              <div>
                {secLabel('Fotos para la web')}
                <div style={{ display:'flex', gap:20, marginTop:10, flexWrap:'wrap' }}>

                  {/* Portada */}
                  <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
                    <span style={{ fontSize:12, fontWeight:600, color:'var(--text-muted)' }}>Foto de portada</span>
                    {form.imagen_web_url ? (
                      <div style={{ position:'relative' }}>
                        <img src={form.imagen_web_url} alt="" style={{ width:140, height:140, objectFit:'cover', borderRadius: 'var(--radius-sm)', border:'1px solid var(--border)', display:'block' }} />
                        <button onClick={()=>set('imagen_web_url','')} style={{ position:'absolute', top:-6, right:-6, background:'var(--danger)', color:'#fff', border:'none', borderRadius:'50%', width:20, height:20, fontSize:12, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>✕</button>
                        <label style={{ cursor:'pointer', display:'block', marginTop:6 }}>
                          <input type="file" accept="image/*" style={{ display:'none' }} onChange={handleWebCoverUpload} disabled={uploadingWeb} />
                          <span className="btn btn-sm" style={{ fontSize:11, width:'100%', textAlign:'center' }}>{uploadingWeb?'Subiendo...':'Cambiar'}</span>
                        </label>
                      </div>
                    ) : (
                      <label style={{ cursor: uploadingWeb?'not-allowed':'pointer' }}>
                        <input type="file" accept="image/*" style={{ display:'none' }} onChange={handleWebCoverUpload} disabled={uploadingWeb} />
                        <div style={{ width:140, height:140, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:6, border:'1px dashed var(--primary)', borderRadius: 'var(--radius-sm)', background:'var(--bg-highlight)' }}>
                          
                          <span style={{ fontSize:11, color:'var(--primary)', fontWeight:500, textAlign:'center', padding:'0 8px' }}>{uploadingWeb?'Subiendo...':'Subir portada'}</span>
                        </div>
                      </label>
                    )}
                  </div>

                  {/* Galería */}
                  <div style={{ display:'flex', flexDirection:'column', gap:6, flex:1, minWidth:220 }}>
                    <span style={{ fontSize:12, fontWeight:600, color:'var(--text-muted)' }}>Galería (fotos adicionales)</span>
                    <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                      {(form.imagenes_web || []).map(url => (
                        <div key={url} style={{ position:'relative' }}>
                          <img loading="lazy" decoding="async" src={url} alt="" style={{ width:70, height:70, objectFit:'cover', borderRadius: 'var(--radius-sm)', border:'1px solid var(--border)', display:'block' }} />
                          <button onClick={()=>quitarImagenGaleria(url)} style={{ position:'absolute', top:-5, right:-5, background:'var(--danger)', color:'#fff', border:'none', borderRadius:'50%', width:16, height:16, fontSize:10, cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center' }}>✕</button>
                        </div>
                      ))}
                      <label style={{ cursor: uploadingGaleria?'not-allowed':'pointer' }}>
                        <input type="file" accept="image/*" multiple style={{ display:'none' }} onChange={handleGaleriaUpload} disabled={uploadingGaleria} />
                        <div style={{ width:70, height:70, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', gap:2, border:'1px dashed var(--border)', borderRadius: 'var(--radius-sm)', background:'var(--bg-highlight)' }}>
                          <span style={{ fontSize:18, color:'var(--primary)' }}>+</span>
                          <span style={{ fontSize:9, color:'var(--primary)', fontWeight:500 }}>{uploadingGaleria?'...':'Agregar'}</span>
                        </div>
                      </label>
                    </div>
                  </div>
                </div>

                {/* Video (YouTube Short) */}
                {(() => {
                  const vid = youtubeId(form.video_url)
                  const hayTexto = !!form.video_url?.trim()
                  return (
                    <div style={{ marginTop:14, maxWidth:560 }}>
                      <F label="Video de YouTube (Short) — aparece en la galería de la web">
                        <input className="input" style={si()} value={form.video_url} onChange={e=>set('video_url',e.target.value)}
                          placeholder="https://youtube.com/shorts/xxxxxxxxxxx" />
                      </F>
                      {hayTexto && (
                        <div style={{ display:'flex', alignItems:'center', gap:8, marginTop:6, fontSize:11, color: vid ? '#16a34a' : 'var(--danger)' }}>
                          {vid ? (
                            <>
                              <img src={`https://i.ytimg.com/vi/${vid}/hqdefault.jpg`} alt="" style={{ width:64, height:36, objectFit:'cover', borderRadius: 'var(--radius-sm)', border:'1px solid var(--border)' }} />
                              <span>✓ Link válido</span>
                            </>
                          ) : (
                            <span>No parece un link de YouTube (Short, youtu.be o watch).</span>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })()}

                {/* Imágenes compartidas (biblioteca común a todos los productos) */}
                <div style={{ marginTop:14, maxWidth:560 }}>
                  <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', userSelect:'none' }}>
                    <input type="checkbox" checked={form.usar_imagenes_compartidas !== false} onChange={e=>set('usar_imagenes_compartidas', e.target.checked)} />
                    <span style={{ fontSize:13, fontWeight:600 }}>Mostrar las imágenes compartidas en este producto</span>
                  </label>
                  {compartidas.length === 0 ? (
                    <div style={{ fontSize:11, color:'var(--text-muted)', marginTop:4 }}>
                      Todavía no hay imágenes compartidas. Se cargan una sola vez en Configuración → Integraciones → Imágenes compartidas.
                    </div>
                  ) : (
                    <div style={{ opacity: form.usar_imagenes_compartidas !== false ? 1 : 0.4 }}>
                      <div style={{ fontSize:11, color:'var(--text-muted)', margin:'4px 0 6px' }}>
                        Se agregan a la galería después de las fotos de arriba ({compartidas.length}). Se editan en Configuración → Integraciones → Imágenes compartidas.
                      </div>
                      <div style={{ display:'flex', gap:6, flexWrap:'wrap' }}>
                        {compartidas.map(im => (
                          <img loading="lazy" decoding="async" key={im.id} src={im.url} alt="" style={{ width:44, height:44, objectFit:'cover', borderRadius: 'var(--radius-sm)', border:'1px solid var(--border)' }} />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Descripción */}
              <div>
                {secLabel('Descripción del producto')}
                <div style={{ fontSize:11, color:'var(--text-muted)', marginTop:2, marginBottom:8 }}>
                  Se muestra en la página del producto y Google la indexa — es la que más pesa para el SEO real (a diferencia del título/descripción de abajo, que solo son metadatos).
                </div>
                <textarea className="input" style={{ ...si(), resize:'vertical', minHeight:90, maxWidth:560, display:'block', width:'100%' }}
                  value={form.descripcion||''} onChange={e=>set('descripcion',e.target.value)}
                  placeholder="Contale al cliente de qué se trata el producto: materiales, tamaño, para qué ocasión sirve, etc." />
              </div>

              {/* Tamaño */}
              <div>
                {secLabel('Tamaño del producto')}
                <div className="pf-grid2" style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:8, marginTop:10, maxWidth:280 }}>
                  <F label="Alto (cm)"><input className="input" style={si()} type="number" step="0.1" value={form.alto_producto} onChange={e=>set('alto_producto',e.target.value)} placeholder="0" /></F>
                  <F label="Ancho (cm)"><input className="input" style={si()} type="number" step="0.1" value={form.ancho_producto} onChange={e=>set('ancho_producto',e.target.value)} placeholder="0" /></F>
                </div>
              </div>

              {/* Envío / Embalaje */}
              <div>
                {secLabel('Envío y embalaje')}
                <div style={{ fontSize:11, color:'var(--text-muted)', marginTop:2, marginBottom:8 }}>
                  Medidas de la caja/paquete en el que se envía, no del cuadro en sí — WooCommerce las usa para calcular el costo de envío.
                </div>
                <div className="pf-grid4" style={{ display:'grid', gridTemplateColumns:'repeat(4, 1fr)', gap:8, maxWidth:460 }}>
                  <F label="Peso (kg)"><input className="input" style={si()} type="number" step="0.01" value={form.peso_kg} onChange={e=>set('peso_kg',e.target.value)} placeholder="0" /></F>
                  <F label="Largo (cm)"><input className="input" style={si()} type="number" step="0.1" value={form.paquete_largo} onChange={e=>set('paquete_largo',e.target.value)} placeholder="0" /></F>
                  <F label="Ancho (cm)"><input className="input" style={si()} type="number" step="0.1" value={form.paquete_ancho} onChange={e=>set('paquete_ancho',e.target.value)} placeholder="0" /></F>
                  <F label="Alto (cm)"><input className="input" style={si()} type="number" step="0.1" value={form.paquete_alto} onChange={e=>set('paquete_alto',e.target.value)} placeholder="0" /></F>
                </div>
              </div>

              {/* SEO */}
              <div>
                {secLabel('SEO — buscadores (Google)')}
                <div style={{ display:'flex', flexDirection:'column', gap:10, marginTop:10, maxWidth:560 }}>
                  <F label={`Título SEO ${form.seo_titulo ? `(${form.seo_titulo.length}/60)` : '(0/60)'}`}>
                    <input className="input" style={si()} value={form.seo_titulo} onChange={e=>set('seo_titulo',e.target.value)}
                      placeholder={form.nombre || 'Ej: Cuadro decorativo Homero Simpson 45x30cm'} maxLength={70} />
                  </F>
                  <F label={`Descripción para Google — NO se ve en la página ${form.seo_descripcion ? `(${form.seo_descripcion.length}/155)` : '(0/155)'}`}>
                    <textarea className="input" style={{ ...si(), resize:'vertical', minHeight:60 }} value={form.seo_descripcion} onChange={e=>set('seo_descripcion',e.target.value)}
                      placeholder="Solo aparece en los resultados de búsqueda de Google, es invisible en la página del producto. Si la dejás vacía, Google usa la descripción normal." maxLength={180} />
                  </F>
                  <div style={{ fontSize:11, color:'var(--text-muted)' }}>
                    Si dejás estos campos vacíos, se usan el nombre y la descripción normales del producto.
                  </div>
                </div>
              </div>

              {/* Categorías (web) */}
              <div>
                {secLabel('Categorías (sitio web)')}
                <div style={{ fontSize:11, color:'var(--text-muted)', marginTop:2, marginBottom:8 }}>
                  Un producto puede estar en varias — se sincronizan como categorías de WooCommerce. Es independiente de la categoría/subcategoría interna de arriba.
                </div>
                {subcategoriasTodas.length === 0 ? (
                  <div style={{ fontSize:12, color:'var(--text-muted)' }}>
                    No hay subcategorías creadas. Se agregan desde Configuración → Categorías.
                  </div>
                ) : (
                  <div style={{ display:'flex', flexWrap:'wrap', gap:8 }}>
                    {subcategoriasTodas.map(s=>{
                      const sel=(form.categorias_web_ids||[]).map(String).includes(String(s.id))
                      const toggle=()=>{ const ids=(form.categorias_web_ids||[]).map(String); const sid=String(s.id); set('categorias_web_ids',sel?ids.filter(i=>i!==sid):[...ids,sid]) }
                      return (
                        <label key={s.id} onClick={toggle} style={{ display:'flex', alignItems:'center', gap:6, cursor:'pointer', padding:'6px 11px', borderRadius: 'var(--radius-sm)', userSelect:'none', border:`1px solid ${sel?'var(--primary)':'var(--border)'}`, background:sel?'var(--primary-faint)':'var(--bg-cell)', transition:'all 0.15s' }}>
                          <span style={{ fontSize:13, fontWeight:sel?600:400, color:sel?'var(--primary)':'var(--text)' }}>{sel?'✓ ':''}{s.nombre}</span>
                        </label>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Canales de venta */}
              <div>
                {secLabel('¿A qué webs se sube?')}
                {tiendas.filter(t=>t.tipo!=='mayorista').length === 0 ? (
                  <div style={{ marginTop:10, fontSize:12, color:'var(--text-muted)' }}>
                    No hay tiendas configuradas. Se agregan desde Configuración → Integraciones.
                  </div>
                ) : (
                  <div style={{ display:'flex', flexWrap:'wrap', gap:8, marginTop:10 }}>
                    {tiendas.filter(t=>t.tipo!=='mayorista').map(t=>{
                      const COLORS={woocommerce:['#7c3aed','#f5f3ff'],mercadolibre:['#d97706','#fffbeb']}
                      const [color,bg]=COLORS[t.tipo]||['#64748b','#f1f5f9']
                      const sid=String(t.id)
                      const sel=publicaEnTienda(form,t)
                      // Tienda por subcategoría: si el producto está en una de sus subcategorías, la casilla lo excluye o lo vuelve a sumar.
                      const porSub=publicaPorSubcategoria(t) && (t.subcategorias_ids||[]).map(String).includes(String(form.subcategoria_id))
                      const toggle=()=>{
                        const ids=(form.tiendas_ids||[]).map(String), exc=(form.tiendas_excluidas||[]).map(String)
                        if (porSub) set('tiendas_excluidas', sel ? [...exc,sid] : exc.filter(i=>i!==sid))
                        else set('tiendas_ids', sel ? ids.filter(i=>i!==sid) : [...ids,sid])
                      }
                      return (
                        <label key={t.id} onClick={toggle} style={{ display:'flex', alignItems:'center', gap:7, cursor:'pointer', padding:'7px 12px', borderRadius: 'var(--radius-sm)', userSelect:'none', border:`1px solid ${sel?color:'var(--border)'}`, background:sel?bg:'var(--bg-cell)', transition:'all 0.15s' }}>
                          <div style={{ width:8, height:8, borderRadius:'50%', background:sel?color:'#cbd5e1', flexShrink:0 }} />
                          <span style={{ fontSize:13, fontWeight:sel?600:400, color:sel?color:'var(--text)' }}>{t.nombre}</span>
                          {porSub && <span style={{ fontSize:10, color:'var(--text-muted)' }} title="Esta tienda publica la subcategoría del producto: destildá para dejar afuera solo este producto">{sel?'por subcategoría':'excluido'}</span>}
                          <span style={{ fontSize:10, fontWeight:700, padding:'1px 5px', borderRadius: 'var(--radius-sm)', background:sel?color:'#e2e8f0', color:sel?'white':'#94a3b8' }}>{t.tipo==='woocommerce'?'WC':'ML'}</span>
                        </label>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Promoción */}
              <div>
                {secLabel('Oferta')}
                <label style={{ display:'flex', alignItems:'center', gap:8, cursor:'pointer', userSelect:'none', marginTop:10 }}>
                  <input type="checkbox" checked={form.promo_activa} onChange={e=>set('promo_activa', e.target.checked)} />
                  <span style={{ fontSize:13, fontWeight:600 }}>Este producto tiene una oferta activa</span>
                </label>

                {form.promo_activa && (
                  <div style={{ marginTop:12, display:'flex', flexDirection:'column', gap:12, maxWidth:480 }}>
                    <F label="Tipo de oferta">
                      <select className="select" style={si()} value={form.promo_tipo} onChange={e=>set('promo_tipo', e.target.value)}>
                        {Object.entries(PROMO_TIPOS).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}
                      </select>
                    </F>

                    {form.promo_tipo === 'nxm' ? (
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
                        <F label="Lleva"><input className="input" style={si()} type="number" min="1" value={form.promo_lleva} onChange={e=>set('promo_lleva', e.target.value)} /></F>
                        <F label="Paga"><input className="input" style={si()} type="number" min="1" value={form.promo_paga} onChange={e=>set('promo_paga', e.target.value)} /></F>
                        <span style={{ gridColumn:'span 2', fontSize:11, color:'var(--text-muted)' }}>2x1 → lleva 2, paga 1. 3x2 → lleva 3, paga 2.</span>
                      </div>
                    ) : (
                      <F label={form.promo_tipo === 'descuento_monto' ? 'Monto de descuento ($)' : form.promo_tipo === 'segunda_unidad_pct' ? '2da unidad al… (%)' : 'Porcentaje de descuento (%)'}>
                        <input className="input" style={si()} type="number" step="0.01" value={form.promo_valor} onChange={e=>set('promo_valor', e.target.value)}
                          placeholder={form.promo_tipo === 'segunda_unidad_pct' ? 'Ej: 50 = mitad de precio' : '0'} />
                      </F>
                    )}

                    <F label="¿Dónde aplica?">
                      <div style={{ display:'flex', gap:6 }}>
                        {Object.entries(PROMO_CANALES).map(([k,label])=>(
                          <button key={k} type="button" onClick={()=>set('promo_canal', k)}
                            style={{ flex:1, padding:'7px 8px', borderRadius: 'var(--radius-sm)', fontSize:12, fontWeight:700, cursor:'pointer',
                              border:`1px solid ${form.promo_canal===k?'var(--primary)':'var(--border)'}`,
                              background:form.promo_canal===k?'var(--primary-faint)':'var(--surface)',
                              color:form.promo_canal===k?'var(--primary)':'var(--text)' }}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </F>

                    <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
                      <F label="Desde (opcional)"><input className="input" style={si()} type="date" value={form.promo_fecha_desde} onChange={e=>set('promo_fecha_desde', e.target.value)} /></F>
                      <F label="Hasta (opcional)"><input className="input" style={si()} type="date" value={form.promo_fecha_hasta} onChange={e=>set('promo_fecha_hasta', e.target.value)} /></F>
                    </div>
                  </div>
                )}
              </div>

            </div>
          )}
          {tab === 'ml' && <TabMercadoLibre form={form} set={set} setForm={setForm} listas={listas} costoBase={costoBase} />}
        </div>

        {/* Footer fijo — siempre visible */}
        <div className="modal-footer producto-form-footer" style={{ justifyContent:'space-between', alignItems:'center', flexShrink:0 }}>
          <div style={{ display:'flex', alignItems:'center', gap:16 }}>
            <div style={{ display:'flex', alignItems:'center', gap:6, fontSize:13, fontWeight:600, color:'#16a34a', opacity:savedFlash?1:0, transition:'opacity 0.3s', minWidth:140 }}>
               Producto guardado
            </div>
            {/* Toggle activo/inactivo */}
            <button
              type="button"
              onClick={() => set('activo', !form.activo)}
              style={{
                display:'flex', alignItems:'center', gap:7,
                padding:'4px 10px', borderRadius: 'var(--radius-sm)', cursor:'pointer',
                border:`1px solid ${form.activo !== false ? '#86efac' : '#fca5a5'}`,
                background: form.activo !== false ? '#f0fdf4' : '#fff1f2',
                color: form.activo !== false ? '#16a34a' : '#dc2626',
                fontSize:12, fontWeight:700, userSelect:'none',
              }}
            >
              <span style={{
                width:10, height:10, borderRadius:'50%',
                background: form.activo !== false ? '#22c55e' : '#ef4444',
                flexShrink:0,
              }} />
              {form.activo !== false ? 'Activo' : 'Inactivo'}
            </button>
          </div>
          <div style={{ display:'flex', gap:8 }}>
            <button className="btn" onClick={handleCancel} disabled={saving}>Cancelar</button>
            {!form.id && (
              <button className="btn" onClick={()=>handleSave('next')} disabled={saving} style={{ fontWeight:500 }}>
                {saving ? 'Guardando...' : '+ Guardar y agregar otro'}
              </button>
            )}
            <button
              className="btn"
              onClick={() => handleSave('variant')}
              disabled={saving}
              title="Guarda este producto y abre un nuevo formulario pre-cargado con los mismos datos + SKU de variante"
              style={{ fontWeight:500, color:'var(--primary)', borderColor:'var(--primary)' }}
            >
              {saving ? 'Guardando...' : 'Guardar y crear variante'}
            </button>
            <button className="btn btn-primary" onClick={()=>handleSave('close')} disabled={saving}>
              {saving ? 'Guardando...' : form.id ? 'Guardar cambios' : 'Guardar y cerrar'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
