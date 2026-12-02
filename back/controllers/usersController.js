'use strict'

/**
 * ABM granular de usuarios.
 *
 *   GET   /api/users            -> USERS_READ   (lista + detalles)
 *   POST  /api/users            -> USERS_CREATE (regla nombre.apellido, 9.1)
 *   PUT   /api/users/:id        -> USERS_UPDATE (datos personales, rol o estado)
 *   PATCH /api/users/:id/status -> USERS_DELETE (baja logica / reactivacion)
 *   POST  /api/users/:id/unlock -> USERS_UNLOCK (desbloqueo sin reset de clave)
 *   POST  /api/users/:id/generate-unlock-token -> ACCOUNT_UNLOCK | TOKEN_RESET (emite OTP)
 *
 * El OSI nunca conoce ni sustituye la clave de un titular: el desbloqueo no
 * toca password_hash y la unica clave que ve es la inicial del alta, que queda
 * neutralizada por must_change_password.
 *
 * La baja es logica: `is_active = FALSE`. Las cuentas desactivadas no pueden
 * iniciar sesion (los comprueba authController) pero conservan su historial.
 */

const crypto = require('crypto')
const bcrypt = require('bcryptjs')
const { one, rows, query, withTransaction } = require('../config/db')
const { record } = require('../services/auditService')
const { notifyUser, NOTICE } = require('../services/notificationService')
const { badRequest, conflict, forbidden, notFound, unprocessable, tooManyRequests } = require('../utils/errors')
const {
  generateOtp,
  hashOtp,
  OTP_TTL_MINUTES,
  MAX_OTP_ISSUES_PER_HOUR,
  RESET_TTL_MINUTES,
  MAX_RESET_ISSUES_PER_HOUR,
} = require('../utils/unlockToken')
const { evaluatePassword } = require('../utils/passwordPolicy')
const {
  generateUserCode,
  sanitizeEmail,
  buildUsername,
  findAvailableUsername,
} = require('../utils/identity')

const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS || 12)
/** Despacho por defecto de toda cuenta nueva (el formulario de alta ya no lo pide). */
const DEFAULT_FIRM = process.env.FIRM_NAME || 'LegalShield Bufetes'

/** Clave temporal que cumple la politica 9.3 (>= 12 chars, 4 clases). */
function generateTempPassword() {
  return `${crypto.randomBytes(9).toString('base64url')}Aa1!`
}

/** Columnas del directorio expuestas al ABM (nunca hashes). */
const SELECT_USER = `
  SELECT u.id, u.user_code AS "userCode", u.username, u.email,
         u.firm, u.department, u.phone,
         u.failed_attempts AS "failedAttempts", u.is_locked AS "isLocked",
         u.status, u.locked_at AS "lockedAt", u.locked_until AS "lockedUntil",
         TIMESTAMPDIFF(SECOND, NOW(), u.locked_until) AS "remainingSeconds",
         u.is_active AS "isActive", u.pending_role_review AS "pendingRoleReview",
         u.created_at AS "createdAt", u.updated_at AS "updatedAt",
         r.code AS role, r.name AS "roleLabel"
    FROM users u
    JOIN roles r ON r.id = u.role_id`

function parseId(req) {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) throw unprocessable('Identificador de usuario invalido')
  return id
}

function userPayload(row) {
  return {
    id: row.id,
    userCode: row.userCode,
    username: row.username,
    email: row.email,
    firm: row.firm,
    department: row.department,
    phone: row.phone,
    failedAttempts: row.failedAttempts,
    isLocked: row.isLocked,
    status: row.status,
    isActive: row.isActive,
    pendingRoleReview: Boolean(row.pendingRoleReview),
    lockedAt: row.lockedAt,
    lockedUntil: row.lockedUntil,
    remainingSeconds: Math.max(0, Number(row.remainingSeconds ?? 0)),
    createdAt: row.createdAt,
    role: row.role,
    roleLabel: row.roleLabel,
  }
}

/* -------------------------------------------------------------------------- */
/* GET /api/users                                                              */
/* -------------------------------------------------------------------------- */

async function listUsers(req, res) {
  const where = []
  const params = []

  const { search, state } = req.query
  if (search) {
    const like = `%${String(search).trim()}%`
    where.push('(u.username LIKE ? OR u.email LIKE ? OR u.user_code LIKE ? OR u.department LIKE ?)')
    params.push(like, like, like, like)
  }
  if (state === 'activo') {
    where.push('u.is_active = TRUE AND u.is_locked = FALSE')
  } else if (state === 'bloqueado') {
    // Solo bloqueos vigentes: un locked_until vencido ya no inhabilita la cuenta.
    where.push('u.is_locked = TRUE AND (u.locked_until IS NULL OR u.locked_until > NOW())')
  } else if (state === 'inactivo') {
    where.push('u.is_active = FALSE')
  }

  const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
  // Paginacion normalizada a enteros: un valor no numerico no debe llegar al SQL.
  const rawLimit = Math.trunc(Number(req.query.limit))
  const rawOffset = Math.trunc(Number(req.query.offset))
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 100
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 0

  const result = await rows(
    `${SELECT_USER}
     ${clause}
     ORDER BY u.created_at DESC, u.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  )

  res.json({ total: result.length, limit, offset, users: result.map(userPayload) })
}

/* -------------------------------------------------------------------------- */
/* GET /api/users/pending-review                                               */
/* -------------------------------------------------------------------------- */

/**
 * Cuentas auto-registradas que aun conservan el rol de minimo privilegio.
 * El OSI las revisa para asignar el rol definitivo; la alerta del Dashboard se
 * alimenta de esta lista.
 */
async function listPendingReview(_req, res) {
  const result = await rows(
    `${SELECT_USER}
      WHERE u.pending_role_review = TRUE
        AND u.is_active = TRUE
        AND r.code = 'cliente'
      ORDER BY u.created_at DESC, u.id DESC
      LIMIT 50`,
  )

  res.json({ total: result.length, users: result.map(userPayload) })
}

/* -------------------------------------------------------------------------- */
/* POST /api/users                                                             */
/* -------------------------------------------------------------------------- */

async function createUser(req, res) {
  const { firstName, lastName, email, role, firm, department, phone, password } = req.body ?? {}

  const missing = ['firstName', 'lastName', 'email'].filter((f) => !String(req.body?.[f] ?? '').trim())
  if (missing.length > 0) throw badRequest('Campos obligatorios incompletos', { missing })

  // Minimo privilegio por defecto: sin rol explicito la cuenta nace como cliente.
  // El rol OSI no se crea por API para impedir escalamiento de privilegios.
  const roleCode = String(role ?? '').trim().toLowerCase() || 'cliente'
  if (roleCode === 'osi') {
    throw forbidden('No se puede crear una cuenta con rol OSI desde la API')
  }

  const cleanEmail = sanitizeEmail(email)
  if (!cleanEmail) throw unprocessable('Correo institucional invalido')

  const roleRow = await one('SELECT id, code FROM roles WHERE code = ?', [roleCode])
  if (!roleRow) throw unprocessable('El rol solicitado no existe en el catalogo', { role: roleCode })

  const existingEmail = await one('SELECT user_code FROM users WHERE email = ?', [cleanEmail])
  if (existingEmail) throw conflict(`El correo ya esta registrado como ${existingEmail.user_code}`)

  // Si el administrador no entrega clave, el servidor emite una temporal segura
  // y la devuelve una sola vez para que pueda compartirla con el titular.
  let passwordHash
  let tempPassword = null
  if (typeof password === 'string' && password.trim().length > 0) {
    const policy = evaluatePassword(password)
    if (!policy.valid) {
      throw unprocessable('La contrasena no cumple la politica de seguridad', {
        failed: policy.failed,
        rules: policy.rules.map(({ id, label }) => ({ id, label })),
      })
    }
    passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS)
  } else {
    tempPassword = generateTempPassword()
    passwordHash = await bcrypt.hash(tempPassword, BCRYPT_ROUNDS)
  }

  const baseUsername = buildUsername(firstName, lastName)

  const userId = await withTransaction(async (client) => {
    const userCode = await generateUserCode(client)
    const username = await findAvailableUsername(client, baseUsername)

    const { insertId } = await client.query(
      // must_change_password = TRUE siempre: la clave inicial la conoce el OSI y
      // caduca en el primer acceso del titular (el middleware limita la sesion).
      `INSERT INTO users (user_code, username, email, password_hash, role_id, firm, department, phone, password_updated_at, must_change_password)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, now(), TRUE)`,
      [
        userCode,
        username,
        cleanEmail,
        passwordHash,
        roleRow.id,
        // El alta ya no pide despacho: todas las cuentas pertenecen al mismo.
        String(firm ?? '').trim() || DEFAULT_FIRM,
        String(department ?? '').trim() || null,
        String(phone ?? '').trim() || null,
      ],
    )

    const { rows: inserted } = await client.query(
      `SELECT id, user_code, username, email, role_id, firm, department, phone,
              failed_attempts, is_locked, is_active, locked_at, created_at, updated_at
         FROM users WHERE id = ?`,
      [insertId],
    )

    await client.query('INSERT INTO password_history (user_id, password_hash) VALUES (?, ?)', [
      inserted[0].id,
      passwordHash,
    ])

    return inserted[0].id
  })

  const user = await one(`${SELECT_USER} WHERE u.id = ?`, [userId])

  record('USER_CREATED', {
    userCode: req.user.user_code,
    req,
    details: { target: user.userCode, email: user.email, role: user.role, mustChangePassword: true },
  })

  res.status(201).json({
    message: 'Usuario creado correctamente',
    tempPasswordCreated: Boolean(tempPassword),
    tempPassword,
    mustChangePassword: true,
    user: userPayload(user),
  })
}

/* -------------------------------------------------------------------------- */
/* PUT /api/users/:id                                                          */
/* -------------------------------------------------------------------------- */

async function updateUser(req, res) {
  const id = parseId(req)
  const existing = await one('SELECT id, user_code, username, email, is_active FROM users WHERE id = ?', [id])
  if (!existing) throw notFound(`No existe el usuario #${id}`)

  const body = req.body ?? {}

  // El User ID (nombre.apellido) y el codigo se fijan en el alta: son la identidad
  // que firma la bitacora y los expedientes, y ni el OSI los reescribe.
  const identity = ['username', 'userCode', 'user_code', 'firstName', 'lastName'].filter((key) => body[key] !== undefined)
  if (identity.length > 0) {
    throw unprocessable('El User ID (nombre.apellido) y el codigo de usuario no son editables', { fields: identity })
  }

  const updated = await withTransaction(async (client) => {
    const sets = []
    const values = []

    if (body.email !== undefined) {
      const email = sanitizeEmail(body.email)
      if (!email) throw unprocessable('Correo institucional invalido')
      const taken = await one('SELECT id FROM users WHERE email = ? AND id <> ?', [email, id])
      if (taken) throw conflict('El correo ya pertenece a otro usuario')
      values.push(email)
      sets.push('email = ?')
    }

    if (body.role !== undefined) {
      const roleRow = await one('SELECT code FROM roles WHERE code = ?', [
        String(body.role).trim().toLowerCase(),
      ])
      if (!roleRow) throw unprocessable('El rol solicitado no existe en el catalogo', { role: body.role })
      values.push(body.role.trim().toLowerCase())
      sets.push('role_id = (SELECT id FROM roles WHERE code = ?)')
      // Al asignar rol desde el ABM el OSI cierra la revision pendiente del
      // auto-registro: la cuenta deja de aparecer en la alerta del Dashboard.
      sets.push('pending_role_review = FALSE')
    }

    for (const key of ['firm', 'department', 'phone']) {
      if (body[key] === undefined) continue
      const value = String(body[key]).trim()
      values.push(value.length > 0 ? value : null)
      sets.push(`${key} = ?`)
    }

    if (sets.length === 0) {
      throw badRequest('No se envio ningun campo editable del usuario')
    }

    await client.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...values, id])
    return { id }
  })

  record('USER_UPDATED', {
    userCode: req.user.user_code,
    req,
    details: { target: existing.user_code, fields: Object.keys(body) },
  })

  const user = await one(`${SELECT_USER} WHERE u.id = ?`, [updated.id])
  res.json({ message: 'Usuario actualizado', user: userPayload(user) })
}

/* -------------------------------------------------------------------------- */
/* PATCH /api/users/:id/status  (baja logica / reactivacion)                  */
/* -------------------------------------------------------------------------- */

async function setUserStatus(req, res) {
  const id = parseId(req)
  const existing = await one('SELECT id, user_code, is_active FROM users WHERE id = ?', [id])
  if (!existing) throw notFound(`No existe el usuario #${id}`)

  const { active } = req.body ?? {}
  if (typeof active !== 'boolean') {
    throw badRequest('Se esperaba { active: true | false }')
  }
  if (!active && existing.id === req.user.id) {
    throw badRequest('Un administrador no puede desactivar su propio usuario')
  }

  await withTransaction(async (client) => {
    if (active) {
      // Un bloqueo indefinido (sin fecha) solo debe levantarlo el OSI con traza y aviso al titular:
      // si volviera como LOCKED, el login lo liberaria al instante y baja + alta seria un desbloqueo encubierto.
      await client.query(
        "UPDATE users SET is_active = TRUE, deactivated_at = NULL, status = CASE WHEN is_locked = TRUE AND locked_until IS NULL THEN 'LOCKED_OSI' WHEN is_locked = TRUE THEN 'LOCKED' ELSE 'ACTIVE' END WHERE id = ?",
        [id],
      )
    } else {
      await client.query(
        "UPDATE users SET is_active = FALSE, deactivated_at = NOW(), status = 'DISABLED' WHERE id = ?",
        [id],
      )
    }
  })

  record(active ? 'USER_REACTIVATED' : 'USER_DEACTIVATED', {
    userCode: req.user.user_code,
    req,
    details: { target: existing.user_code },
  })

  res.json({
    message: active ? `Cuenta ${existing.user_code} reactivada` : `Cuenta ${existing.user_code} desactivada`,
    user: { id, userCode: existing.user_code, isActive: active },
  })
}

/* -------------------------------------------------------------------------- */
/* POST /api/users/:id/unlock  Desbloqueo sin reset de clave                  */
/* -------------------------------------------------------------------------- */

async function unlockUser(req, res) {
  const id = parseId(req)
  const existing = await one('SELECT id, user_code, is_locked, is_active FROM users WHERE id = ?', [id])
  if (!existing) throw notFound(`No existe el usuario #${id}`)
  if (!existing.is_active) throw conflict('La cuenta esta desactivada; reactivela antes de desbloquearla')

  // Secreto profesional: el OSI restablece el acceso pero jamas toca ni conoce
  // la clave del titular, por eso aqui no se genera, recibe ni guarda ninguna.
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE users
          SET is_locked = FALSE, status = 'ACTIVE', failed_attempts = 0, lock_count = 0,
              locked_at = NULL, locked_until = NULL,
              unlock_token = NULL, unlock_token_expires_at = NULL,
              unlock_token_used = FALSE, unlock_token_attempts = 0
        WHERE id = ?`,
      [id],
    )
    await notifyUser(existing.id, NOTICE.UNLOCKED_BY_OSI(), client)
  })

  record('USER_UNLOCKED', {
    userCode: req.user.user_code,
    req,
    details: { target: existing.user_code, method: 'desbloqueo_administrativo', resetPassword: false },
  })

  res.json({
    message: `Cuenta ${existing.user_code} desbloqueada. El titular conserva su contrasena actual`,
    user: { id, userCode: existing.user_code, isLocked: false, failedAttempts: 0, isActive: true, status: 'ACTIVE' },
  })
}

/* -------------------------------------------------------------------------- */
/* POST /api/users/:id/generate-unlock-token  Generar token de desbloqueo (OSI) */
/* -------------------------------------------------------------------------- */

async function generateUnlockToken(req, res) {
  const id = parseId(req)
  const existing = await one('SELECT id, user_code, is_locked, is_active FROM users WHERE id = ?', [id])
  if (!existing) throw notFound(`No existe el usuario #${id}`)
  if (!existing.is_active) throw conflict('La cuenta esta desactivada; no se emiten tokens')
  if (!existing.is_locked) throw conflict('La cuenta no esta bloqueada; no se requiere token')

  // Tope de emisiones por cuenta: impide barrer el espacio de 10^6 re-emitiendo tokens.
  // user_code (LEG-YYYY-NNNN) no contiene comodines de LIKE y details es JSON.stringify,
  // asi que el patron sobre "target" es exacto.
  const issued = await one(
    `SELECT COUNT(*) AS total FROM security_logs
      WHERE action = 'ACCOUNT_UNLOCK_TOKEN_GENERATED'
        AND details LIKE ?
        AND timestamp > DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
    [`%"target":"${existing.user_code}"%`],
  )
  if (Number(issued.total) >= MAX_OTP_ISSUES_PER_HOUR) {
    record('UNLOCK_TOKEN_ISSUE_LIMITED', {
      userCode: req.user.user_code,
      req,
      details: { target: existing.user_code, limit: MAX_OTP_ISSUES_PER_HOUR },
    })
    throw tooManyRequests(`Se alcanzo el limite de ${MAX_OTP_ISSUES_PER_HOUR} tokens por hora para esta cuenta`)
  }

  const token = generateOtp()
  const expiresAt = new Date(Date.now() + OTP_TTL_MINUTES * 60 * 1000)

  // En reposo solo se guarda el HMAC del OTP: una fuga de la BD no lo revela.
  await query(
    `UPDATE users
        SET unlock_token = ?, unlock_token_expires_at = ?,
            unlock_token_used = FALSE, unlock_token_attempts = 0
      WHERE id = ?`,
    [hashOtp(existing.id, token), expiresAt, id],
  )

  // Se espera la escritura: el conteo de emisiones depende de este registro.
  await record('ACCOUNT_UNLOCK_TOKEN_GENERATED', {
    userCode: req.user.user_code,
    req,
    details: { target: existing.user_code, expiresInMinutes: OTP_TTL_MINUTES },
  })
  await notifyUser(existing.id, NOTICE.TOKEN_ISSUED())

  // Unica salida del OTP en claro: al OSI, una sola vez, por TLS.
  res.json({
    message: `Token de desbloqueo generado para ${existing.user_code}`,
    token,
    expiresAt,
    expiresInMinutes: OTP_TTL_MINUTES,
  })
}

/* -------------------------------------------------------------------------- */
/* POST /api/users/:id/generate-reset-token  Token de reinicio de clave (OSI)   */
/* -------------------------------------------------------------------------- */

/**
 * Emite un token de un solo uso para que el titular defina una clave nueva. El OSI
 * solo conoce el token, nunca la clave definitiva. El hash usa el contexto "reset:",
 * distinto del de desbloqueo, y el token en claro sale una unica vez hacia el OSI.
 */
async function generateResetToken(req, res) {
  const id = parseId(req)
  const existing = await one('SELECT id, user_code, is_active FROM users WHERE id = ?', [id])
  if (!existing) throw notFound(`No existe el usuario #${id}`)
  if (!existing.is_active) throw conflict('La cuenta esta desactivada; no se emiten tokens')

  // Tope de emisiones por cuenta y hora; el conteo sale de la bitacora de seguridad.
  const issued = await one(
    `SELECT COUNT(*) AS total FROM security_logs
      WHERE action = 'PASSWORD_RESET_TOKEN_GENERATED'
        AND details LIKE ?
        AND timestamp > DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
    [`%"target":"${existing.user_code}"%`],
  )
  if (Number(issued.total) >= MAX_RESET_ISSUES_PER_HOUR) {
    record('PASSWORD_RESET_ISSUE_LIMITED', {
      userCode: req.user.user_code,
      req,
      details: { target: existing.user_code, limit: MAX_RESET_ISSUES_PER_HOUR },
    })
    throw tooManyRequests(`Se alcanzo el limite de ${MAX_RESET_ISSUES_PER_HOUR} tokens de reinicio por hora para esta cuenta`)
  }

  const token = generateOtp()
  const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60 * 1000)

  await query(
    `UPDATE users
        SET reset_token = ?, reset_token_expires_at = ?,
            reset_token_used = FALSE, reset_token_attempts = 0
      WHERE id = ?`,
    [hashOtp(existing.id, token, 'reset:'), expiresAt, id],
  )

  // Se espera la escritura: el conteo de emisiones depende de este registro.
  await record('PASSWORD_RESET_TOKEN_GENERATED', {
    userCode: req.user.user_code,
    req,
    details: { target: existing.user_code, expiresInMinutes: RESET_TTL_MINUTES },
  })
  await notifyUser(existing.id, NOTICE.RESET_TOKEN_ISSUED())

  res.json({
    message: `Token de reinicio generado para ${existing.user_code}`,
    token,
    expiresAt,
    expiresInMinutes: RESET_TTL_MINUTES,
  })
}

module.exports = {
  listUsers,
  listPendingReview,
  createUser,
  updateUser,
  setUserStatus,
  unlockUser,
  generateUnlockToken,
  generateResetToken,
}