/**
 * Copia texto al portapapeles con respaldo para contextos no seguros.
 *
 * `navigator.clipboard` solo existe en HTTPS/localhost; en una intranet por
 * HTTP el boton "Copiar SHA-256" seguiria funcionando con el fallback clasico.
 */
export async function copyText(value) {
  const text = String(value ?? '')
  if (!text) return false

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* sin permiso de portapapeles: se intenta el respaldo */
  }

  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, text.length)
    const copied = document.execCommand('copy')
    area.remove()
    return copied
  } catch {
    return false
  }
}
