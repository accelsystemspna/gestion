import { supabase, esAppInstalada } from './supabase'

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = atob(base64)
  return Uint8Array.from([...rawData].map((c) => c.charCodeAt(0)))
}

export function pushSupported() {
  // El programa de escritorio no admite notificaciones del navegador (el motor de Windows las
  // rechaza siempre): ahí se avisa con el cartel y el sonido mientras el programa está abierto.
  if (window.__GESTION_ESCRITORIO__ === true) return false
  return 'serviceWorker' in navigator && 'PushManager' in window && !!VAPID_PUBLIC_KEY
}

// Los avisos siguen a la sesión: el dispositivo queda anotado a nombre del usuario que tiene
// el programa abierto, se renueva mientras haya sesión y se da de baja al cerrarla.
const QUIERE_AVISOS = 'gestion_push_activado'  // en este dispositivo se activaron los avisos
const APP_ACTIVA    = 'gestion_push_app'       // la app instalada tiene sesión y maneja los avisos

const leer   = (k) => { try { return localStorage.getItem(k) } catch { return null } }
const poner  = (k) => { try { localStorage.setItem(k, '1') } catch { /* storage bloqueado */ } }
const quitar = (k) => { try { localStorage.removeItem(k) } catch { /* storage bloqueado */ } }

// La app instalada y el navegador comparten la misma suscripción: si la app tiene sesión,
// una pestaña del navegador no la toca.
const loManejaLaApp = () => !esAppInstalada && leer(APP_ACTIVA) === '1'

async function registrar(reg) {
  let sub = await reg.pushManager.getSubscription()
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    })
  }
  const json = sub.toJSON()
  const { error } = await supabase.rpc('registrar_push', {
    p_endpoint: json.endpoint,
    p_p256dh: json.keys.p256dh,
    p_auth: json.keys.auth,
    p_user_agent: navigator.userAgent,
    p_instalada: esAppInstalada,
  })
  if (error) throw error
  poner(QUIERE_AVISOS)
  if (esAppInstalada) poner(APP_ACTIVA)
  return sub
}

// Pide permiso y anota este dispositivo a nombre del usuario con sesión.
export async function subscribeToPush() {
  if (!pushSupported()) throw new Error('Este navegador no soporta notificaciones push')
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('Permiso de notificaciones denegado')
  return registrar(await navigator.serviceWorker.ready)
}

// Con sesión: si en este dispositivo ya estaban activados, los renueva a nombre del usuario actual.
// Devuelve true si quedan activos.
export async function renovarPush() {
  if (!pushSupported() || Notification.permission !== 'granted') return false
  if (loManejaLaApp()) return true
  const reg = await navigator.serviceWorker.ready
  if (!leer(QUIERE_AVISOS) && !(await reg.pushManager.getSubscription())) return false
  await registrar(reg)
  return true
}

// Sin sesión: este dispositivo deja de recibir. Al darlo de baja en el navegador la dirección
// queda inválida, así que alcanza aunque ya no haya permiso para borrar la fila.
export async function soltarPush() {
  try {
    if (!pushSupported() || loManejaLaApp()) return
    if (esAppInstalada) quitar(APP_ACTIVA)
    const reg = await navigator.serviceWorker.getRegistration()
    const sub = await reg?.pushManager.getSubscription()
    if (!sub) return
    poner(QUIERE_AVISOS) // al volver a iniciar sesión se reactivan solos
    await sub.unsubscribe()
  } catch (err) { console.warn('[push] no se pudo dar de baja:', err) }
}
