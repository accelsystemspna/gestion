// Búsqueda de productos por foto (Ventas). Todo corre en el navegador: la foto no sale del dispositivo.
// Cada producto guarda la "huella" de su imagen (productos.huella): 384 valores del modelo dinov2-small
// cuantizado, pasados a int8 y a base64. productos.huella_img dice de qué imagen salió, para rehacerla si cambia.
import { supabase } from './supabase'

const MODELO = 'Xenova/dinov2-small'
const LADO = 224
const MEDIA = [0.485, 0.456, 0.406]
const DESVIO = [0.229, 0.224, 0.225]

// Con menos parecido que esto, probablemente no es ninguno del catálogo (medido con fotos reales de piezas).
export const UMBRAL_SEGURO = 0.56

let modeloPromesa = null
/** Carga el modelo una sola vez (la primera vez se descargan ~24 MB; después queda en el navegador). */
export function cargarModelo(onProgreso) {
  if (!modeloPromesa) {
    modeloPromesa = (async () => {
      const { AutoModel, env } = await import('@huggingface/transformers')
      env.allowLocalModels = false
      const model = await AutoModel.from_pretrained(MODELO, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (p) => {
          if (p.status === 'progress' && p.file?.endsWith('.onnx')) onProgreso?.(Math.round(p.progress))
        },
      })
      const { Tensor } = await import('@huggingface/transformers')
      return { model, Tensor }
    })().catch((e) => { modeloPromesa = null; throw e })
  }
  return modeloPromesa
}

/** Imagen (File, Blob o URL) → píxeles 224×224 sobre blanco, enteros y centrados. */
async function aPixeles(fuente) {
  let bitmap
  if (typeof fuente === 'string') {
    const r = await fetch(fuente, { mode: 'cors' })
    if (!r.ok) throw new Error('No se pudo bajar la imagen')
    bitmap = await createImageBitmap(await r.blob())
  } else {
    bitmap = await createImageBitmap(fuente) // respeta la orientación de la foto del celular
  }
  const canvas = document.createElement('canvas')
  canvas.width = LADO; canvas.height = LADO
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, LADO, LADO)
  const k = Math.min(LADO / bitmap.width, LADO / bitmap.height)
  const w = Math.round(bitmap.width * k), h = Math.round(bitmap.height * k)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, Math.round((LADO - w) / 2), Math.round((LADO - h) / 2), w, h)
  bitmap.close?.()
  return ctx.getImageData(0, 0, LADO, LADO).data
}

/** Huella de una imagen: vector de 384 valores (sin normalizar). */
export async function huellaDe(fuente) {
  const [{ model, Tensor }, rgba] = await Promise.all([cargarModelo(), aPixeles(fuente)])
  const n = LADO * LADO
  const px = new Float32Array(3 * n)
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) px[c * n + i] = (rgba[i * 4 + c] / 255 - MEDIA[c]) / DESVIO[c]
  const out = await model({ pixel_values: new Tensor('float32', px, [1, 3, LADO, LADO]) })
  const t = out.last_hidden_state
  return Array.from(t.data.slice(0, t.dims.at(-1))) // token de clase
}

export function codificar(v) {
  const max = Math.max(...v.map(Math.abs)) || 1
  const b = new Int8Array(v.map((x) => Math.round((x / max) * 127)))
  let s = ''
  for (const x of new Uint8Array(b.buffer)) s += String.fromCharCode(x)
  return btoa(s)
}

export function decodificar(txt) {
  const s = atob(txt)
  const u = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i)
  return new Int8Array(u.buffer)
}

function parecido(a, b) {
  let p = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { p += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return p / (Math.sqrt(na * nb) || 1)
}

/** Huellas guardadas de los productos (id → Int8Array), solo las que corresponden a su imagen actual. */
export async function huellasGuardadas() {
  const todas = []
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabase.from('productos').select('id, imagen_url, huella, huella_img')
      .eq('activo', true).not('imagen_url', 'is', null).range(desde, desde + 999)
    if (error) throw error
    todas.push(...data)
    if (data.length < 1000) break
  }
  const huellas = new Map()
  const faltan = []
  for (const p of todas) {
    if (p.huella && p.huella_img === p.imagen_url) huellas.set(p.id, decodificar(p.huella))
    else faltan.push(p)
  }
  return { huellas, faltan }
}

/**
 * Calcula y guarda las huellas que faltan (productos nuevos o con foto cambiada).
 * De a una, para no trabar el celular; devuelve cuántas hizo.
 */
export async function completarHuellas(faltan, huellas, { max = 40 } = {}) {
  let hechas = 0
  for (const p of faltan.slice(0, max)) {
    try {
      const v = await huellaDe(p.imagen_url)
      const h = codificar(v)
      await supabase.from('productos').update({ huella: h, huella_img: p.imagen_url }).eq('id', p.id)
      huellas.set(p.id, decodificar(h))
      hechas++
    } catch (e) {
      console.warn('[foto] sin huella para', p.id, e?.message)
    }
  }
  return hechas
}

/** Los productos más parecidos a la foto: [{ id, parecido }] de mayor a menor. */
export async function buscarParecidos(foto, huellas, cuantos = 4) {
  const v = await huellaDe(foto)
  const q = decodificar(codificar(v))
  return [...huellas.entries()]
    .map(([id, h]) => ({ id, parecido: parecido(q, h) }))
    .sort((a, b) => b.parecido - a.parecido)
    .slice(0, cuantos)
}
