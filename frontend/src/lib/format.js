export const pad = (value, size = 2) => String(value).padStart(size, '0')

/**
 * Zona horaria de la bitacora. Se puede sobreescribir con VITE_APP_TIMEZONE; por
 * defecto el despacho opera en hora de Bolivia (UTC-4). Toda la UI, el PDF y el
 * Excel muestran la misma hora rotulada con esta zona, sin importar el reloj del
 * equipo que abra el sistema.
 */
export const APP_TIMEZONE =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_TIMEZONE) || 'America/La_Paz'

const DATE_TIME_OPTIONS = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
}

function buildDateTimeFormatter() {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: APP_TIMEZONE, ...DATE_TIME_OPTIONS })
  } catch {
    // VITE_APP_TIMEZONE invalida: se cae al reloj del equipo en vez de romper.
    return new Intl.DateTimeFormat('en-GB', DATE_TIME_OPTIONS)
  }
}

const DATE_TIME_FORMATTER = buildDateTimeFormatter()

/**
 * Sello legible `UTC-4 · America/La_Paz` para encabezados y metadatos de
 * reportes. `shortOffset` devuelve "GMT-4"; se normaliza a "UTC-4".
 */
export function timeZoneLabel(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: APP_TIMEZONE,
      timeZoneName: 'shortOffset',
    }).formatToParts(date)
    const raw = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'UTC'
    return `${raw.replace('GMT', 'UTC')} · ${APP_TIMEZONE}`
  } catch {
    return APP_TIMEZONE
  }
}

export function formatDateTime(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) {
    return { date: '-', time: '-', full: '-', dateKey: '', zone: APP_TIMEZONE }
  }
  const parts = {}
  for (const part of DATE_TIME_FORMATTER.formatToParts(d)) {
    if (part.type !== 'literal') parts[part.type] = part.value
  }
  const date = `${parts.day}/${parts.month}/${parts.year}`
  const time = `${parts.hour}:${parts.minute}:${parts.second}`
  return {
    date,
    time,
    full: `${date} ${time}`,
    // Clave ordenable (YYYY-MM-DD) para los filtros Desde/Hasta.
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
    zone: APP_TIMEZONE,
  }
}

/**
 * Limpia direcciones IPv4 mapeadas en IPv6 (`::ffff:127.0.0.1` -> `127.0.0.1`).
 * Los origenes locales se rotulan para que la traza sea inequivoca.
 */
export function formatIpAddress(ip) {
  const raw = String(ip ?? '').trim()
  if (!raw) return '-'
  let clean = raw.replace(/^::ffff:/i, '')
  if (clean.startsWith('[') && clean.endsWith(']')) clean = clean.slice(1, -1)
  if (clean === 'localhost') clean = '127.0.0.1'
  if (clean === '127.0.0.1' || clean === '::1') return `${clean} (Localhost)`
  return clean
}

export function timeAgo(iso, now = Date.now()) {
  const diff = Math.max(0, now - new Date(iso).getTime())
  const s = Math.floor(diff / 1000)
  if (s < 60) return `hace ${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `hace ${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `hace ${h}h`
  return `hace ${Math.floor(h / 24)}d`
}

export function relativePercent(value, total) {
  if (!total) return 0
  return Math.round((value / total) * 100)
}

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

/** Marca de tiempo ISO actual: la unidad de tiempo de toda la bitacora. */
export const nowIso = () => new Date().toISOString()

/** Alterna un valor dentro de una lista devolviendo una nueva (sin mutar). */
export function toggleInList(list, value) {
  const items = Array.isArray(list) ? list : []
  return items.includes(value) ? items.filter((item) => item !== value) : [...items, value]
}

export function cryptoId(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase()
  return `${prefix}-${rand}`
}

/** Cadena hexadecimal aleatoria de `bytes` bytes (32 -> SHA-256 de 64 chars). */
export function randomHex(bytes = 32) {
  const buffer = new Uint8Array(bytes)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buffer)
  } else {
    for (let i = 0; i < bytes; i += 1) buffer[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const clampPercent = (n) => `${clamp(n, 0, 100)}%`

/** Lee un token de color del tema activo como tripleta "r g b". */
export function themeToken(name, fallback = '110 204 175') {
  if (typeof document === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

export function hexToRgbString(hex) {
  const clean = hex.replace('#', '')
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean
  const int = parseInt(full, 16)
  return `${(int >> 16) & 255} ${(int >> 8) & 255} ${int & 255}`
}

/**
 * Compone un color con alfa a partir de un token "R G B" del tema.
 * Usa la sintaxis moderna `rgb(R G B / A)` (el canvas no acepta comas con
 * separacion por espacios).
 */
export function rgbaToken(token, alpha = 1) {
  const parts = String(token).trim().split(/\s+/)
  if (parts.length !== 3) return `rgba(${token}, ${alpha})`
  return `rgb(${parts[0]} ${parts[1]} ${parts[2]} / ${Math.min(1, Math.max(0, alpha))})`
}