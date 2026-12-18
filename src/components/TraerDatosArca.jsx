import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { cuitValido } from '../lib/cuit'

/**
 * Botón "Traer datos de ARCA": consulta la constancia de inscripción del CUIT y devuelve
 * { nombre, domicilio, condicion_iva } por onDatos. Si el certificado no tiene el permiso, explica cómo darlo.
 */
export default function TraerDatosArca({ cuit, onDatos, disabled }) {
  const [estado, setEstado] = useState(null) // null | 'buscando' | { ok, texto, sinPermiso }

  const valido = cuitValido(cuit)
  const traer = async () => {
    setEstado('buscando')
    const { data, error } = await supabase.functions.invoke('emitir-factura', { body: { accion: 'padron', cuit } })
    if (error || !data?.ok) {
      setEstado({ ok: false, sinPermiso: !!data?.sin_permiso, texto: data?.error || error?.message || 'No se pudo consultar ARCA.' })
      return
    }
    onDatos(data.datos)
    const d = data.datos
    setEstado({ ok: true, texto: `${d.nombre || 'Sin nombre'} · ${d.condicion_iva}${d.estado_clave && d.estado_clave !== 'ACTIVO' ? ` · clave ${d.estado_clave.toLowerCase()}` : ''}` })
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div>
        <button type="button" className="btn btn-sm" onClick={traer} disabled={disabled || !valido || estado === 'buscando'}
          title={valido ? '' : 'Escribí un CUIT válido'}>
          {estado === 'buscando' ? 'Consultando ARCA…' : 'Traer datos de ARCA'}
        </button>
      </div>
      {estado && estado !== 'buscando' && (estado.ok ? (
        <div style={{ fontSize: 12, color: '#166534' }}>Datos de ARCA: {estado.texto}</div>
      ) : estado.sinPermiso ? (
        <div style={{ fontSize: 12, color: '#78350f', background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 'var(--radius-sm)', padding: '8px 10px', lineHeight: 1.5 }}>
          {estado.texto} Mientras tanto, completá los datos a mano. Para habilitarlo (una sola vez): entrá a ARCA con tu clave fiscal → <strong>Administrador de Relaciones de Clave Fiscal</strong> → <strong>Nueva relación</strong> → buscá <strong>"ARCA › WebServices › Consulta de constancia de inscripción"</strong> (ws_sr_constancia_inscripcion) → en Representante elegí el mismo certificado que usás para facturar → Confirmar.
        </div>
      ) : (
        <div style={{ fontSize: 12, color: '#dc2626' }}>{estado.texto}</div>
      ))}
    </div>
  )
}
