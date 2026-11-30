'use strict'

/**
 * Normalizacion de identidad institucional:
 *   · User ID con formato LEG-AAAA-NNNN
 *   · generacion del correlativo (la unicidad final la garantiza la restriccion UNIQUE)
 *   · saneamiento de correo y nombre de usuario
 */

const { one } = require('../config/db')

const PREFIX = process.env.USER_CODE_PREFIX || 'LEG'
const YEAR = Number(process.env.USER_CODE_YEAR || new Date().getFullYear())

/** Patron del User ID: tres letras, guion, cuatro digitos, guion, cuatro digitos. */
const USER_CODE_RE = /^LEG-\d{4}-\d{4}$/

/**
 * Identificador de login canonico (U3): solo el User ID estandar
 * `nombre.apellido` (con sufijo numerico opcional por colision).
 * El codigo institucional (LEG-AAAA-NNNN) y el correo NO son credenciales de
 * acceso: el login los rechaza de forma explicita.
 */
const USERNAME_RE = /^[a-z]+\.[a-z]+[0-9]*$/i
const USERNAME_LOGIN_RE = /^[a-z]+\.[a-z]+[0-9]*$/
const USER_CODE_CI_RE = /^LEG-\d{4}-\d{4}$/i
const EMAIL_ID_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i

/**
 * Normaliza el unico identificador de login admitido (User ID estandar):
 *   · username mariana.solis -> 'mariana.solis'
 * Devuelve null si el valor es un User ID institucional, un correo o un
 * formato distinto de nombre.apellido (con digitos finales opcionales).
 */
function normalizeUsernameLogin(value) {
  const raw = String(value ?? '').trim().replace(/\s+/g, '')
  if (!raw) return null
  if (USER_CODE_CI_RE.test(raw) || EMAIL_ID_RE.test(raw)) return null
  return USERNAME_LOGIN_RE.test(raw) ? raw.toLowerCase() : null
}

/**
 * Normaliza identificadores de flujos auxiliares (desbloqueo, reinicio):
 *   · User ID corporativo  LEG-2026-0001  ->  'LEG-2026-0001'
 *   · username             mariana.solis  ->  'mariana.solis'
 *   · correo institucional a.b@dominio.bo ->  'a.b@dominio.bo'
 * Devuelve null si no coincide con ningun formato.
 */
function normalizeLoginIdentifier(value) {
  const raw = String(value ?? '').trim().replace(/\s+/g, '')
  if (!raw) return null
  if (USER_CODE_CI_RE.test(raw)) return raw.toUpperCase()
  if (EMAIL_ID_RE.test(raw)) return raw.toLowerCase()
  if (USERNAME_RE.test(raw)) return raw.toLowerCase()
  return null
}

/** Deja el User ID en mayusculas y sin espacios; null si no cumple el patron. */
function normalizeUserCode(value) {
  const raw = String(value ?? '').trim().toUpperCase().replace(/\s+/g, '')
  return USER_CODE_RE.test(raw) ? raw : null
}

/** Explicita el formato sin revealar si un User ID existe. */
function describeUserCodePattern() {
  return `${PREFIX}-${YEAR}-NNNN`
}

/**
 * Emite el siguiente User ID correlativo.
 *
 * `MAX(...)` es una funcion de agregado y MySQL no admite FOR UPDATE sobre ella,
 * ademas de que un MAX seguido de un INSERT deja una ventana de carrera entre
 * lecturas. Se usa un lock consultivo de sesion (`GET_LOCK`) que serializa solo
 * el calculo del correlativo y funciona tambien con la tabla vacia. El lock se
 * libera en el `finally` para no mantenerlo en la sesion del pool, es decir, al
 * salir de esta funcion y antes del INSERT y del COMMIT de quien la llama. Con
 * aislamiento REPEATABLE READ, dos altas simultaneas pueden obtener el mismo
 * codigo: la segunda falla por la restriccion UNIQUE de `user_code` (409), sin
 * duplicar datos. El alta de cuentas es exclusiva del OSI y se hace de una en
 * una, por lo que se acepta y el operador reintenta.
 */
async function generateUserCode(client) {
  const lockName = `${PREFIX}-${YEAR}-correlative`
  await client.query('SELECT GET_LOCK(?, 10)', [lockName])

  try {
    const { rows: result } = await client.query(
      // Solo el sufijo tras el ultimo guion: quitar todos los no digitos mezclaria el anio
      // (2026) con el correlativo y el codigo crece sin limite hasta romper el VARCHAR.
      `SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(user_code, '-', -1) AS UNSIGNED)), 0) AS serial
         FROM users
        WHERE user_code LIKE ?`,
      [`${PREFIX}-${YEAR}-%`],
    )

    const next = Number(result[0].serial) + 1
    return `${PREFIX}-${YEAR}-${String(next).padStart(4, '0')}`
  } finally {
    await client.query('SELECT RELEASE_LOCK(?)', [lockName])
  }
}

/** Normaliza el correo y valida el formato basico. */
function sanitizeEmail(value) {
  const clean = String(value ?? '').trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(clean) ? clean : null
}

/** "Mariana Solis" -> "mariana.solis"; colapsa espacios y quita acentos. */
function normalizeUsername(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .split(' ')
    .filter(Boolean)
    .join('.')
}

/**
 * User ID estandarizado (punto 9.1): primer nombre + primer apellido.
 * Se usa el primer nombre y el primer apellido: "Marta Jose" + "Perez Rojas" ->
 * "marta.perez". Los demas nombres y apellidos se descartan para que el
 * identificador sea estable y corto.
 */
function buildUsername(firstName, lastName) {
  const firstTokens = normalizeUsername(firstName).split('.').filter(Boolean)
  const lastTokens = normalizeUsername(lastName).split('.').filter(Boolean)
  const first = firstTokens[0] ?? ''
  const last = lastTokens[0] ?? ''
  return [first, last].filter(Boolean).join('.')
}

/**
 * Reserva (consulta) el siguiente User ID estandarizado libre para un base ya
 * normalizado: si "marta.perez" existe, itera "marta.perez1", "marta.perez2"...
 * hasta encontrar un valor no tomado (punto 9.1).
 *
 * `excludeId` se usa al editar: permite que el titular conserve su propio
 * username sin que cuente como colision.
 */
async function findAvailableUsername(client, baseUsername, excludeId = null) {
  for (let suffix = 0; suffix <= 1000; suffix += 1) {
    const candidate = suffix === 0 ? baseUsername : `${baseUsername}${suffix}`
    const { rows: found } = await client.query(
      'SELECT 1 AS taken FROM users WHERE username = ? AND (? IS NULL OR id <> ?)',
      [candidate, excludeId, excludeId],
    )
    if (found.length === 0) return candidate
  }
  throw new Error(`No se encontro un User ID disponible para ${baseUsername}`)
}

/** Existe un correo dado, excluyendo un user_id concreto (edicion de perfil). */
async function emailExists(email, excludeUserId = null) {
  const found = await one('SELECT id FROM users WHERE email = ? AND (? IS NULL OR id <> ?)', [
    email,
    excludeUserId,
    excludeUserId,
  ])
  return Boolean(found)
}

/** Valida que un correo no este ya tomado; lanza 409 si lo esta. */
async function assertEmailAvailable(email, excludeUserId = null) {
  if (await emailExists(email, excludeUserId)) {
    const { conflict } = require('./errors')
    throw conflict('El correo ya esta registrado por otro usuario')
  }
}

/** Resuelve el nombre del rol a partir de su code o label (acepta ambos). */
function normalizeRole(value) {
  const clean = String(value ?? '').trim().toLowerCase()
  return clean.length > 0 ? clean : null
}

module.exports = {
  USER_CODE_RE,
  USER_CODE_CI_RE,
  USERNAME_RE,
  USERNAME_LOGIN_RE,
  EMAIL_ID_RE,
  normalizeUserCode,
  normalizeUsernameLogin,
  normalizeLoginIdentifier,
  describeUserCodePattern,
  generateUserCode,
  sanitizeEmail,
  normalizeUsername,
  buildUsername,
  findAvailableUsername,
  emailExists,
  assertEmailAvailable,
  normalizeRole,
  PREFIX,
  YEAR,
}