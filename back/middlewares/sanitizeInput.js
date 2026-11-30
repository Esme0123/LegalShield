'use strict'

/**
 * Sanitizacion de entradas (OWASP A03:2021 - Injection / XSS almacenado).
 *
 * Recorre todo `req.body` y elimina etiquetas HTML/JS y vectores habituales de
 * XSS (<script>, <iframe>, onerror=, javascript:...) antes de que el valor llegue
 * a la validacion y a la base de datos. Se aplica a expedientes, clientes,
 * riesgos y cualquier otro campo de texto.
 *
 * Campos sensibles (contrasenas, tokens, captcha y el base64 de documentos) se
 * dejan intactos: alterarlos romperia la autenticacion o corromperia archivos.
 */

/** Claves cuyo valor nunca debe reescribirse. */
const SKIP_KEYS = new Set([
  'password',
  'newpassword',
  'currentpassword',
  'confirmpassword',
  'passwordconfirm',
  'token',
  'otp',
  'unlocktoken',
  'resettoken',
  'captchatoken',
  'captcharesponse',
  'data',
])

/** Bloques peligrosos con su contenido (script, style, iframe, svg...). */
const DANGEROUS_BLOCK_RE = /<\s*(script|style|iframe|object|embed|svg|math|template)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g
/** Cualquier etiqueta HTML/XML restante, de apertura o cierre. */
const HTML_TAG_RE = /<\/?[a-z][^>]*>/gi
/** Atributos manejadores de eventos: onerror=, onload=, onclick=... */
const EVENT_HANDLER_RE = /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
/** Esquemas ejecutables embebidos en valores. */
const DANGEROUS_URI_RE = /\b(?:javascript|vbscript)\s*:|data\s*:\s*text\/html/gi
const NULL_BYTE_RE = /\u0000/g

/** Limpia una cadena de etiquetas y vectores XSS sin recortar su contenido util. */
function sanitizeString(value) {
  if (typeof value !== 'string' || value.length === 0) return value
  return value
    .replace(NULL_BYTE_RE, '')
    .replace(DANGEROUS_BLOCK_RE, '')
    .replace(HTML_COMMENT_RE, '')
    .replace(EVENT_HANDLER_RE, '')
    .replace(HTML_TAG_RE, '')
    .replace(DANGEROUS_URI_RE, '')
}

/** Sanitiza recursivamente objetos y arreglos respetando las claves sensibles. */
function sanitizeValue(value, key = null) {
  if (key !== null && SKIP_KEYS.has(String(key).toLowerCase())) return value
  if (typeof value === 'string') return sanitizeString(value)
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item, key))
  if (value && typeof value === 'object') {
    const clean = {}
    for (const [childKey, childValue] of Object.entries(value)) {
      clean[childKey] = sanitizeValue(childValue, childKey)
    }
    return clean
  }
  return value
}

/** Middleware global: reemplaza req.body por su version saneada. */
function sanitizeInput(req, _res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeValue(req.body)
  }
  next()
}

module.exports = sanitizeInput
module.exports.sanitizeString = sanitizeString
module.exports.sanitizeValue = sanitizeValue
module.exports.SKIP_KEYS = SKIP_KEYS
