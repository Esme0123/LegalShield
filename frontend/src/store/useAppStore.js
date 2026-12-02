import { create } from 'zustand'
import {
  INFO_ASSETS,
  PERMISSIONS,
  RISK_CONTROLS,
  RISK_HEATMAP,
} from '@/data/seed'
import {
  ApiError,
  auditApi,
  authApi,
  casesApi,
  clearTokens,
  isApiEnabled,
  isAuthenticated,
  restoreAccessToken,
  probeApi,
  rolesApi,
  setTokens,
  usersApi,
} from '@/lib/apiClient'
import { cryptoId, nowIso, randomHex, toggleInList } from '@/lib/format'
import { describeAuditEvent } from '@/lib/auditDescribe'

const MAX_ATTEMPTS = 3
const PASSWORD_HISTORY_LIMIT = 5

/** Clave donde se recuerda el ultimo User ID escrito, para restaurar el
 *  bloqueo temporal tras un F5 (el conteo exacto lo recalcula el servidor). */
const LAST_IDENTIFIER_KEY = 'legalshield.lastIdentifier'

function readLastIdentifier() {
  try {
    return window.sessionStorage.getItem(LAST_IDENTIFIER_KEY) ?? ''
  } catch {
    return ''
  }
}

function writeLastIdentifier(value) {
  try {
    if (value) window.sessionStorage.setItem(LAST_IDENTIFIER_KEY, value)
    else window.sessionStorage.removeItem(LAST_IDENTIFIER_KEY)
  } catch {
    /* sessionStorage no disponible */
  }
}

/**
 * Estado de conexion con la API REST (`/back`), que persiste en MySQL.
 *
 *   'probeando'  verificacion inicial de disponibilidad
 *   'en linea'   la API responde y los datos vienen de MySQL
 *   'degradado'  una operacion concreta devolvio 4xx/5xx
 *   'error'      sin conexion con el servidor MySQL
 *
 * No existe simulador ni dato de respaldo: si la API no responde, las vistas
 * muestran un estado de error o una tabla vacia, nunca informacion inventada.
 */

/* -------------------------------------------------------------------------- */
/* Traductores API <-> estado de la UI                                         */
/* -------------------------------------------------------------------------- */

/** Respuesta de POST /auth/login o GET /auth/me -> forma de sesion esperada. */
const apiUserToSession = (user) => ({
  userId: user.userCode,
  name: user.username,
  email: user.email,
  role: user.role,
  roleLabel: user.roleLabel ?? user.role,
  permissions: user.permissions ?? [],
  mustChangePassword: Boolean(user.mustChangePassword),
  loginAt: nowIso(),
})

/** Respuesta de GET /auth/profile -> ficha editable + historial de claves. */
const apiProfileToUser = (data) => {
  const p = data.profile ?? {}
  const parts = String(p.username ?? '').split('.')
  return {
    ...p,
    userId: p.userCode,
    name: p.username,
    firstName: parts[0] ?? '',
    lastName: parts.slice(1).join('.'),
    roleLabel: p.roleLabel ?? p.role,
    passwordHistory: data.passwordHistory ?? [],
    passwordHistoryLimit: data.passwordHistoryLimit ?? PASSWORD_HISTORY_LIMIT,
  }
}

/** Fila de GET /auth/directory -> entrada del directorio de login. */
const apiDirectoryToEntry = (row) => ({
  userId: row.userCode,
  name: row.name ?? row.userCode,
  role: row.role,
  department: row.department ?? '',
  email: row.email ?? '',
})

/** Fila de GET /api/users -> entrada del ABM en la UI. */
const apiUserToAdminUser = (row) => {
  const parts = String(row.username ?? '').split('.')
  return {
    id: row.id,
    userCode: row.userCode,
    username: row.username,
    firstName: row.firstName ?? parts[0] ?? '',
    lastName: row.lastName ?? parts.slice(1).join('.') ?? '',
    email: row.email ?? '',
    phone: row.phone ?? '',
    firm: row.firm ?? '',
    department: row.department ?? '',
    role: row.role,
    roleLabel: row.roleLabel,
    status: row.status,
    // MySQL entrega 0/1: como numero, `cond && user.isLocked && ...` pintaba un "0" suelto.
    isActive: Boolean(row.isActive),
    isLocked: Boolean(row.isLocked),
    pendingRoleReview: Boolean(row.pendingRoleReview),
    failedAttempts: row.failedAttempts,
    lockedAt: row.lockedAt,
    lockedUntil: row.lockedUntil,
    remainingSeconds: row.remainingSeconds ?? 0,
    createdAt: row.createdAt,
  }
}

/** Fila de legal_cases -> expediente del frontend. */
const apiCaseToCase = (row) => ({
  dbId: row.id,
  id: row.caseNumber,
  title: row.title,
  client: row.clientName,
  status: row.status,
  court: row.court ?? '',
  matter: row.matter ?? '',
  stage: row.stage ?? '',
  risk: row.riskLevel === 'critica' ? 'critico' : row.riskLevel,
  deadline: row.deadline ? String(row.deadline).slice(0, 10) : null,
  progress: Number(row.progress ?? 0),
  owner: row.ownerUserCode ?? '',
  ownerName: row.ownerName ?? null,
  assistant: row.assistantName ? `${row.assistantName} · ${row.assistantUserCode}` : null,
  clientUser: row.clientUserName ? `${row.clientUserName} · ${row.clientUserCode}` : null,
  privileged: row.isPrivileged,
  approvedAt: row.approvedAt ?? null,
  approvedBy: row.approvedBy ?? null,
  docs: [],
  documentCount: Number(row.documentCount ?? 0),
  publicDocumentCount: Number(row.publicDocumentCount ?? 0),
  hiddenDocuments: 0,
})

/** Fila de GET /api/cases/:id/documents -> tarjeta de prueba documental. */
const apiDocumentToDoc = (row) => ({
  dbId: Number(row.id),
  id: row.documentCode,
  name: row.name,
  classification: row.classification,
  isPrivileged: Boolean(row.isPrivileged),
  mimeType: row.mimeType,
  pages: Number(row.pages ?? 0),
  checksum: row.checksum,
  createdAt: row.createdAt,
  content: row.content ?? null,
  hasFile: Boolean(row.hasFile),
  sizeBytes: row.sizeBytes ? Number(row.sizeBytes) : null,
  uploadedBy: row.uploadedBy ?? null,
  reviewStatus: row.reviewStatus ?? 'pendiente',
  reviewedAt: row.reviewedAt ?? null,
  reviewedBy: row.reviewedBy ?? null,
})

/** Lee un File del navegador como base64 (sin el prefijo data:). */
const fileToBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;]*;base64,/, ''))
    reader.onerror = () => reject(new Error('No se pudo leer el archivo'))
    reader.readAsDataURL(file)
  })

/**
 * Fila de security_logs / activity_logs -> entrada de bitacora del frontend.
 * `actor` es el usuario (nombre.apellido) que hizo el cambio y `message` la
 * frase legible de lo que hizo; el id lleva el origen porque ambas tablas
 * numeran por separado.
 */
const apiLogToLog = (row) => ({
  id: `${row.stream === 'activity' ? 'LA' : 'LG'}-${row.id}`,
  ts: row.timestamp,
  type: row.action,
  stream: row.stream ?? 'security',
  severity: row.status === 'CRITICO' ? 'critico' : row.status === 'WARN' ? 'warn' : 'info',
  actor: row.actorUsername ?? row.userCode ?? 'SISTEMA',
  // Sin cuenta asociada, user_code guarda lo que se tecleo en el login.
  actorCode: row.actorUsername ? row.userCode : null,
  actorRole:
    row.actorRole ??
    (!row.userCode ? 'Sin sesión' : /^LEG-\d{4}-\d+$/.test(row.userCode) ? 'Cuenta eliminada' : 'Usuario no registrado'),
  target: row.ipAddress ?? 'api',
  // Detalle crudo del evento: la vista forense lo muestra intacto y el PDF lo
  // resume. Sin el, la fila solo conserva la frase legible.
  details: row.details ?? null,
  message: describeAuditEvent(row),
})

const CONNECTION_ERROR = 'Error de conexión con el servidor MySQL'

/**
 * Clasifica un fallo de API. Los 4xx de validacion (salvo 401/403) son
 * respuestas de negocio esperadas; el resto marcan el estado de conexion.
 */
function noteApiFailure(set, error, context) {
  // Con la clave inicial pendiente el servidor veta la ruta a proposito: no es un fallo de API.
  if (error instanceof ApiError && error.passwordChangeRequired) return
  if (error instanceof ApiError && error.status === 0) {
    set({ apiStatus: 'error', apiError: `${CONNECTION_ERROR} · verifique que el backend este en marcha` })
    return
  }
  if (error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 403) {
    return
  }
  if (error instanceof ApiError) {
    set({ apiStatus: 'degradado', apiError: error.message })
    console.warn(`[api:${context}]`, error.status, error.message)
    return
  }
  set({ apiStatus: 'error', apiError: CONNECTION_ERROR })
}

const ok = (set) => set({ apiStatus: 'en linea', apiError: null })

const initialState = () => ({
  session: null,
  profile: null,
  attempts: 0,
  lockedUntil: null,
  lockRequiresOsi: false,
  lastIdentifier: readLastIdentifier(),
  notifications: [],
  unreadNotifications: 0,
  didactic: true,
  apiStatus: isApiEnabled() ? 'probeando' : 'error',
  apiError: isApiEnabled() ? null : 'API REST deshabilitada por configuracion (VITE_API_ENABLED=false)',
  directory: [],
  users: [],
  pendingUsers: [],
  rbac: {},
  // Roles y permisos tal como los devuelve GET /api/roles/matrix (fuente de la pantalla de roles).
  rbacRoles: [],
  rbacPermissions: [],
  cases: [],
  logs: [],
  activityLogs: [],
  revealedDocs: [],
  infoAssets: structuredClone(INFO_ASSETS),
  riskControls: structuredClone(RISK_CONTROLS),
  risks: structuredClone(RISK_HEATMAP),
  receipts: [],
  tokens: [],
})

export const useAppStore = create((set, get) => ({
  ...initialState(),
  liveFeedOn: true,

  /* ------------------------------- AUDITORIA ------------------------------ */
  pushLog: ({ type, severity = 'info', actor, target = 'sistema', message }) =>
    set((s) => ({
      logs: [
        {
          id: cryptoId('LG').toUpperCase(),
          ts: nowIso(),
          type,
          severity,
          actor: actor ?? s.session?.userId ?? 'SISTEMA',
          target,
          message,
        },
        ...s.logs,
      ].slice(0, 140),
    })),

  setLiveFeed: (value) => set({ liveFeedOn: value }),

  /* -------------------------------- AUTH --------------------------------- */

  /**
   * Comprueba la API al arrancar y, si hay un token persistido, rehidrata la
   * sesion desde MySQL. No hay fallback: sin API la app muestra el error.
   */
  bootstrap: async () => {
    const status = await probeApi({ notify: false })
    if (status !== 'online') {
      set({
        apiStatus: 'error',
        apiError: `${CONNECTION_ERROR} · verifique que XAMPP MySQL y el backend esten en marcha`,
      })
      return status
    }
    ok(set)

    if (isAuthenticated()) {
      try {
        // Tras recargar no hay access token en memoria: se restaura con la cookie HttpOnly.
        if (!(await restoreAccessToken())) throw new Error('Sesion no disponible')
        const data = await authApi.me()
        set({ session: apiUserToSession(data.user) })
        await get().loadProfile()
        get().loadNotifications().catch(() => {})
        // Con la clave inicial pendiente el servidor veta el resto de rutas.
        if (!get().session?.mustChangePassword) get().loadMatrix().catch(() => {})
      } catch {
        clearTokens()
        set({ session: null })
      }
    }
    return 'online'
  },

  /**
   * Login contra la API. El contrato { ok, locked, attempts, user } se preserva
   * para que `Login.jsx` no cambie. Nunca inventa una sesion local.
   */
  login: async ({ userId, password, captchaToken, captchaResponse }) => {
    // El User ID estandar es nombre.apellido en minusculas.
    const code = String(userId ?? '').trim().toLowerCase()
    writeLastIdentifier(code)
    set({ lastIdentifier: code })

    try {
      const data = await authApi.login(code, password, captchaToken, captchaResponse)
      setTokens({ access: data.token })
      ok(set)

      const user = apiUserToSession(data.user)
      set({ session: user, attempts: 0, lockedUntil: null, lockRequiresOsi: false })
      get().loadNotifications().catch(() => {})
      // Con la clave inicial pendiente el servidor veta el resto de rutas: se cargan al cambiarla.
      if (!user.mustChangePassword) {
        get().loadDirectory().catch(() => {})
        get().loadMatrix().catch(() => {})
      }
      return { ok: true, user }
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        noteApiFailure(set, error, 'login')
        return { ok: false, locked: false, attempts: get().attempts, error: `${CONNECTION_ERROR}` }
      }

      // 429: limitador de peticiones; no es una credencial incorrecta ni cuenta intento.
      if (error instanceof ApiError && error.status === 429) {
        return { ok: false, locked: false, rateLimited: true, attempts: get().attempts, error: error.message }
      }

      // 403 = cuenta suspendida por el OSI (baja logica). El servidor solo lo
      // dice con la clave correcta; con una clave erronea responde 401 uniforme.
      if (error instanceof ApiError && error.isForbidden) {
        const suspended = error.payload?.code === 'ACCOUNT_SUSPENDED'
        return { ok: false, locked: false, suspended, attempts: get().attempts, error: error.message }
      }

      // 401: credencial incorrecta, cuenta bloqueada (isLocked) o desactivada.
      // El backend informa el tiempo restante exacto calculado en MySQL.
      // El contador de la UI nunca sobrepasa MAX_ATTEMPTS (3 intentos).
      if (error instanceof ApiError && error.isAuth) {
        const locked = error.isLocked
        // Bloqueo por reincidencia: sin cuenta regresiva, solo el OSI lo libera.
        const requiresOsi = locked && error.requiresOsi
        const remainingSeconds = locked && !requiresOsi ? Math.max(1, error.remainingSeconds) : 0
        const attempts = Math.min(MAX_ATTEMPTS, Number(error.failedAttempts) || get().attempts + 1)
        set({
          attempts: locked ? MAX_ATTEMPTS : attempts,
          lockedUntil: requiresOsi ? Number.MAX_SAFE_INTEGER : locked ? Date.now() + remainingSeconds * 1000 : null,
          lockRequiresOsi: requiresOsi,
        })
        return { ok: false, locked, requiresOsi, lockExempt: error.lockExempt, attempts, remainingSeconds, error: error.message }
      }

      noteApiFailure(set, error, 'login')
      return { ok: false, locked: false, attempts: get().attempts, error: error.message }
    }
  },

  /**
   * Auto-registro publico. El backend ignora cualquier rol enviado y asigna
   * siempre el minimo privilegio (`cliente`), dejando la cuenta pendiente de
   * revision por el OSI. No inicia sesion: devuelve el User ID generado.
   */
  registerAccount: async ({ firstName, lastName, email, password, confirmPassword }) => {
    try {
      const data = await authApi.register({
        firstName,
        lastName,
        email,
        password,
        confirmPassword,
      })
      ok(set)
      return { ok: true, user: data.user, message: data.message }
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        noteApiFailure(set, error, 'register')
        return { ok: false, reason: CONNECTION_ERROR }
      }
      return { ok: false, reason: error.message ?? 'No se pudo crear la cuenta' }
    }
  },

  /**
   * Reconsulta en el servidor el bloqueo temporal de un User ID. Permite que
   * `Login.jsx`, tras un F5, retome la cuenta regresiva sin reiniciarla.
   */
  checkLockStatus: async (userCode) => {
    const code = String(userCode ?? get().lastIdentifier ?? '').trim().toLowerCase()
    if (!code) return { isLocked: false, remainingSeconds: 0, failedAttempts: 0 }

    try {
      const data = await authApi.lockStatus(code)
      const requiresOsi = Boolean(data.isLocked && data.requiresOsi)
      const remainingSeconds = Math.max(0, Number(data.remainingSeconds ?? 0))
      const failedAttempts = Math.min(MAX_ATTEMPTS, Math.max(0, Number(data.failedAttempts ?? 0)))
      set({
        attempts: data.isLocked ? MAX_ATTEMPTS : failedAttempts,
        lockedUntil: requiresOsi ? Number.MAX_SAFE_INTEGER : data.isLocked ? Date.now() + remainingSeconds * 1000 : null,
        lockRequiresOsi: requiresOsi,
        lastIdentifier: code,
      })
      return { ...data, remainingSeconds }
    } catch (error) {
      // Sin conexion o cuenta inexistente: no se altera el estado de bloqueo.
      if (error instanceof ApiError && error.status === 429) {
        return { isLocked: false, remainingSeconds: 0, failedAttempts: 0, rateLimited: true, error: error.message }
      }
      return { isLocked: false, remainingSeconds: 0, failedAttempts: 0 }
    }
  },

  /** Directorio de usuarios para la pantalla de login (requiere sesion). */
  loadDirectory: async () => {
    try {
      const data = await authApi.directory()
      set({ directory: (data.users ?? []).map(apiDirectoryToEntry) })
      return data.users?.length ?? 0
    } catch (error) {
      noteApiFailure(set, error, 'directory')
      return 0
    }
  },

  /** Avisos de seguridad del titular (bloqueos, tokens, desbloqueos). */
  loadNotifications: async () => {
    try {
      const data = await authApi.notifications()
      const list = data.notifications ?? []
      set({
        notifications: list,
        unreadNotifications: Number(data.unread ?? list.filter((n) => !n.isRead).length),
      })
      return data.notifications?.length ?? 0
    } catch (error) {
      noteApiFailure(set, error, 'notifications')
      return 0
    }
  },

  /**
   * Marca un aviso como leido. El cambio es optimista y se revierte si el
   * servidor lo rechaza (p. ej. 403 mientras la clave inicial siga pendiente).
   */
  markNotificationRead: async (id) => {
    const target = get().notifications.find((n) => n.id === id)
    if (!target || target.isRead) return
    const setRead = (isRead) =>
      set((s) => ({
        notifications: s.notifications.map((n) => (n.id === id ? { ...n, isRead } : n)),
        unreadNotifications: Math.max(0, s.unreadNotifications + (isRead ? -1 : 1)),
      }))

    setRead(true)
    try {
      await authApi.readNotification(id)
    } catch (error) {
      setRead(false)
      noteApiFailure(set, error, 'notifications')
    }
  },

  /* ------------------------------- ABM / USERS --------------------------- */

  /** Carga la lista del ABM desde MySQL (requiere permiso de gestion de usuarios). */
  loadUsers: async () => {
    if (!get().hasAnyPermission(['USERS_READ', 'USERS_MANAGE'])) {
      set({ users: [] })
      return 0
    }
    try {
      const data = await usersApi.list({ limit: 200 })
      set({ users: data.users.map(apiUserToAdminUser) })
      ok(set)
      return data.users.length
    } catch (error) {
      noteApiFailure(set, error, 'users')
      return 0
    }
  },

  /**
   * Cuentas auto-registradas pendientes de rol definitivo. Solo el OSI la
   * consulta; alimenta el modal de alerta del Dashboard.
   */
  loadPendingUsers: async () => {
    if (get().session?.role !== 'osi') {
      set({ pendingUsers: [] })
      return []
    }
    try {
      const data = await usersApi.pendingReview()
      const list = (data.users ?? []).map(apiUserToAdminUser)
      set({ pendingUsers: list })
      ok(set)
      return list
    } catch (error) {
      noteApiFailure(set, error, 'pending-users')
      return []
    }
  },

  /**
   * Marca como leidos los avisos NEW_USER_PENDING_ROLE del OSI. Se usa cuando
   * acepta la alerta y va a asignar el rol.
   */
  markPendingRoleNotificationsRead: async () => {
    const targets = get().notifications.filter(
      (n) => !n.isRead && n.type === 'NEW_USER_PENDING_ROLE',
    )
    await Promise.allSettled(targets.map((n) => get().markNotificationRead(n.id)))
  },

  /** Alta granular (USERS_CREATE): User ID nombre.apellido emitido por el backend. */
  createUserAdmin: async ({ firstName, lastName, email, role, firm, department, phone, password }) => {
    const data = await usersApi.create({ firstName, lastName, email, role, firm, department, phone, password })
    const user = apiUserToAdminUser(data.user)
    set((s) => ({ users: [user, ...s.users] }))
    ok(set)
    return { user, tempPassword: data.tempPassword }
  },

  /** Edicion granular (USERS_UPDATE): datos personales, rol o estado. */
  updateUserAdmin: async (id, payload) => {
    const data = await usersApi.update(id, payload)
    const updated = apiUserToAdminUser(data.user)
    set((s) => ({
      users: s.users.map((u) => (u.id === id ? updated : u)),
      pendingUsers: updated.pendingRoleReview
        ? s.pendingUsers.map((u) => (u.id === id ? updated : u))
        : s.pendingUsers.filter((u) => u.id !== id),
    }))
    ok(set)
    return updated
  },

  /** Baja logica / reactivacion (USERS_DELETE). */
  setUserStatusAdmin: async (id, active) => {
    await usersApi.status(id, { active })
    set((s) => ({ users: s.users.map((u) => (u.id === id ? { ...u, isActive: active } : u)) }))
    ok(set)
    return true
  },

  /** Desbloqueo administrativo (USERS_UNLOCK): el titular conserva su clave. */
  unlockUserAdmin: async (id) => {
    const data = await usersApi.unlock(id, {})
    set((s) => ({
      users: s.users.map((u) => (u.id === id ? { ...u, isLocked: false, failedAttempts: 0, status: 'ACTIVE' } : u)),
    }))
    ok(set)
    return { data }
  },

  /** Emision de OTP por el OSI. El token se devuelve al componente y no se almacena. */
  generateUnlockToken: async (id) => {
    const data = await usersApi.generateUnlockToken(id)
    ok(set)
    return { token: data.token, expiresAt: data.expiresAt, expiresInMinutes: data.expiresInMinutes }
  },

  /** Token de reinicio de clave emitido por el OSI. Se devuelve al componente; no se almacena. */
  generateResetToken: async (id) => {
    const data = await usersApi.generateResetToken(id)
    ok(set)
    return { token: data.token, expiresAt: data.expiresAt, expiresInMinutes: data.expiresInMinutes }
  },

  /* -------------------------------- PERFIL ------------------------------- */

  /** Ficha completa del titular (incluye telefono, despacho e historial). */
  loadProfile: async () => {
    try {
      const data = await authApi.profile()
      set({ profile: apiProfileToUser(data) })
      ok(set)
      return data.profile
    } catch (error) {
      noteApiFailure(set, error, 'profile')
      return null
    }
  },

  /** Edicion autoexigible de contacto. El User ID y el codigo no son editables. */
  updateProfile: async ({ phone, email }) => {
    const userId = get().session?.userId
    const data = await authApi.updateProfile({ phone, email })
    set((s) => ({
      directory: s.directory.map((u) => (u.userId === userId ? { ...u, phone, email } : u)),
      session: s.session ? { ...s.session, email } : null,
    }))
    await get().loadProfile()
    ok(set)
    return data.profile
  },

  /**
   * Cambio de clave (punto 9.3): valida la clave actual y no admite las ultimas
   * 5 contrasenas. La comprobacion la ejecuta el servidor con bcrypt.
   */
  changePassword: async ({ current, next }) => {
    try {
      await authApi.changePassword(current, next)
      // La clave inicial ya fue reemplazada: se levanta la restriccion de la sesion.
      set((s) => ({ session: s.session ? { ...s.session, mustChangePassword: false } : null }))
      await get().loadProfile()
      get().loadDirectory().catch(() => {})
      get().loadMatrix().catch(() => {})
      ok(set)
      return { ok: true }
    } catch (error) {
      if (error instanceof ApiError && error.isAuth) {
        return { ok: false, reason: 'current' }
      }
      if (error instanceof ApiError && error.status === 422) {
        return error.details?.reuseBlocked
          ? { ok: false, reason: 'reused', reuse: error.details }
          : { ok: false, reason: 'weak' }
      }
      noteApiFailure(set, error, 'password')
      return { ok: false, reason: 'error' }
    }
  },

  /**
   * Desbloqueo autoservicio con el OTP emitido por el OSI. La clave del titular
   * no cambia. El OTP nunca se guarda en el estado.
   */
  verifyUnlockToken: async (userCode, token) => {
    const code = String(userCode ?? '').trim().toUpperCase()
    try {
      const data = await authApi.verifyUnlockToken({ userCode: code, token })
      set({ attempts: 0, lockedUntil: null, lockRequiresOsi: false })
      ok(set)
      return { ok: true, message: data.message }
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        noteApiFailure(set, error, 'unlock-token')
        return { ok: false, reason: CONNECTION_ERROR }
      }
      if (error instanceof ApiError && error.status === 429) {
        return { ok: false, reason: error.message || 'Demasiados intentos. Espere unos minutos antes de reintentar' }
      }
      return { ok: false, reason: error.message ?? 'Token invalido o expirado' }
    }
  },

  /**
   * Reinicio de clave con el token del OSI. Ni el token ni la clave nueva se guardan
   * en el store; solo viajan en la peticion. `policy` indica un 422: el token sigue vivo.
   */
  resetPassword: async (userCode, token, newPassword) => {
    const code = String(userCode ?? '').trim().toUpperCase()
    try {
      const data = await authApi.resetPassword({ userCode: code, token, newPassword })
      ok(set)
      return { ok: true, message: data.message }
    } catch (error) {
      if (error instanceof ApiError && error.status === 0) {
        noteApiFailure(set, error, 'reset-password')
        return { ok: false, reason: CONNECTION_ERROR }
      }
      if (error instanceof ApiError && error.status === 429) {
        return { ok: false, reason: error.message || 'Demasiados intentos. Espere unos minutos antes de reintentar' }
      }
      return {
        ok: false,
        policy: error instanceof ApiError && error.status === 422,
        reason: error.message ?? 'Token invalido o expirado',
      }
    }
  },

  resetLock: () => set({ attempts: 0, lockedUntil: null, lockRequiresOsi: false }),

  logout: async () => {
    const user = get().session
    try {
      if (user) await authApi.logout()
    } catch {
      /* el cierre local no depende de la respuesta del servidor */
    }
    clearTokens()
    set({ session: null, profile: null, directory: [], notifications: [], unreadNotifications: 0, users: [], pendingUsers: [], logs: [], activityLogs: [], cases: [] })
  },

  /* -------------------------------- RBAC --------------------------------- */

  hasPermission: (permissionId, roleId) => {
    const state = get()
    const role = roleId ?? state.session?.role
    if (!role) return false

    // Con sesion autenticada manda la lista de permisos que resolvio el servidor.
    if (!roleId && state.session?.permissions?.length) {
      return state.session.permissions.includes(permissionId)
    }
    return (state.rbac[role] ?? []).includes(permissionId)
  },

  /** True si la sesion vigente posee al menos uno de los permisos indicados. */
  hasAnyPermission: (permissionIds = []) => {
    const permissions = get().session?.permissions
    if (!permissions?.length) return false
    return permissionIds.some((code) => permissions.includes(code))
  },

  /** True si la sesion vigente posee todos los permisos indicados. */
  hasAllPermissions: (permissionIds = []) => {
    const permissions = get().session?.permissions ?? []
    return permissionIds.every((code) => permissions.includes(code))
  },

  /**
   * Concesion/revocacion de un permiso atomico. El cambio optimista repinta la
   * matriz al instante y la API lo confirma; si el servidor lo rechaza se revierte.
   */
  togglePermission: async (roleId, permissionId) => {
    const current = get().rbac[roleId] ?? []
    const granting = !current.includes(permissionId)

    set((s) => ({ rbac: { ...s.rbac, [roleId]: toggleInList(current, permissionId) } }))

    let applied = []
    try {
      const data = await rolesApi.updatePermissions([{ role: roleId, permission: permissionId, granted: granting }])
      set({ rbac: structuredClone(data.assignments) })
      applied = data.applied ?? []
      ok(set)
    } catch (error) {
      // La API rechazo el cambio: se revierte el estado optimista.
      set((s) => ({ rbac: { ...s.rbac, [roleId]: current } }))
      noteApiFailure(set, error, 'rbac')
      throw error
    }

    // Dependencias que el servidor aplico ademas (p. ej. LOGS_EXPORT -> AUDIT_VIEW).
    return { granting, alsoChanged: applied.filter((a) => a.derivedFrom).map((a) => a.permission) }
  },

  /** Carga la matriz rol x permiso desde MySQL (solo administradores RBAC). */
  loadMatrix: async () => {
    if (get().session?.mustChangePassword || !get().hasAnyPermission(['ROLES_MANAGE'])) {
      set({ rbac: {}, rbacRoles: [], rbacPermissions: [] })
      return null
    }
    try {
      const data = await rolesApi.matrix()
      set({
        rbac: structuredClone(data.assignments),
        rbacRoles: data.roles ?? [],
        rbacPermissions: data.permissions ?? [],
      })
      ok(set)
      return data
    } catch (error) {
      noteApiFailure(set, error, 'matrix')
      return null
    }
  },

  /** Permisos de una cuenta concreta (rol + excepciones + efectivos). */
  loadUserPermissions: (userCode) => rolesApi.userPermissions(userCode),

  /**
   * Excepcion solo para una cuenta. granted: true/false, o null para volver a
   * lo que da su rol. Si es la propia sesion, se refrescan sus permisos.
   */
  setUserPermission: async (userCode, permission, granted) => {
    const data = await rolesApi.setUserPermission(userCode, permission, granted)
    if (userCode === get().session?.userId) await get().refreshPermissions()
    return data
  },

  /**
   * Relee los permisos vigentes desde el servidor. La matriz puede cambiar en
   * cualquier momento (otro OSI la edita): sin esto el menu y los botones
   * seguirian mostrando los permisos del momento del login.
   * Devuelve true si cambiaron.
   */
  refreshPermissions: async () => {
    const session = get().session
    if (!session || session.mustChangePassword) return false
    try {
      const data = await authApi.me()
      const next = data.user.permissions ?? []
      const prev = session.permissions ?? []
      const changed = next.length !== prev.length || next.some((p) => !prev.includes(p))
      if (changed) set((s) => ({ session: s.session ? { ...s.session, permissions: next } : null }))
      return changed
    } catch {
      return false
    }
  },

  /** Restaura la matriz base delegando en el backend. */
  resetRbac: async () => {
    await rolesApi.reset()
    return get().loadMatrix()
  },

  /**
   * Bitacora de SEGURIDAD (acceso y control). Exclusiva del OSI: si la sesion
   * no tiene SECURITY_LOGS_VIEW no se consulta y no se marca la conexion como
   * degradada (el 403 es una restriccion de RBAC esperada, no un fallo).
   */
  loadSecurityLogs: async (filters = {}) => {
    const full = get().hasPermission('SECURITY_LOGS_VIEW')
    if (!full && !get().hasPermission('AUDIT_VIEW')) {
      set({ logs: [] })
      return 0
    }
    try {
      // OSI: vista unificada (seguridad + actividad de todos los roles). Con solo
      // AUDIT_VIEW: la bitacora de actividad del despacho, sin eventos de seguridad.
      const data = full
        ? await auditApi.all({ limit: 200, ...filters })
        : await auditApi.activity({ limit: 200, ...filters })
      set({ logs: data.logs.map(apiLogToLog) })
      ok(set)
      return data.logs.length
    } catch (error) {
      noteApiFailure(set, error, 'security-logs')
      return 0
    }
  },

  /** Bitacora de ACTIVIDAD (acciones de negocio del despacho). */
  loadActivityLogs: async (filters = {}) => {
    if (!get().hasAnyPermission(['LOGS_VIEW', 'SECURITY_LOGS_VIEW'])) {
      set({ activityLogs: [] })
      return 0
    }
    try {
      const data = await auditApi.activity({ limit: 80, ...filters })
      set({ activityLogs: data.logs.map(apiLogToLog) })
      ok(set)
      return data.logs.length
    } catch (error) {
      noteApiFailure(set, error, 'activity-logs')
      return 0
    }
  },

  /** Alias de compatibilidad: la bitacora por defecto es la de seguridad. */
  loadLogs: async (filters = {}) => get().loadSecurityLogs(filters),

  /* ------------- Matriz de clasificacion de informacion ------------------ */
  setInfoAssetValue: (assetId, dimension, value) => {
    const next = Math.min(3, Math.max(1, Number(value)))
    set((s) => ({
      infoAssets: s.infoAssets.map((a) => (a.id === assetId ? { ...a, [dimension]: next } : a)),
    }))
  },

  resetInfoAssets: () => set({ infoAssets: structuredClone(INFO_ASSETS) }),

  /* --------------------- EFECTOS DIDACTICOS (React Bits) ------------------ */
  setDidactic: (value) => set({ didactic: Boolean(value) }),

  /* ------------------------------ EXPEDIENTES ---------------------------- */
  /**
   * Archivo logico contra la API (el servidor no borra: marca `archivado`).
   * `dbId` es la clave primaria que espera la ruta; `id` es el caseNumber visible.
   */
  archiveCase: async (caseId) => {
    const target = get().cases.find((c) => c.id === caseId)
    if (!target?.dbId) throw new Error('No se pudo identificar el expediente en el servidor')

    await casesApi.archiveCase(target.dbId)
    set((s) => ({ cases: s.cases.filter((c) => c.id !== caseId) }))
    ok(set)
    await get().loadCases({ status: 'abierto,en_tramite,suspendido' })
  },

  /** Actualiza el avance con respuesta optimista y refresco de activity_logs. */
  updateCaseProgress: async (caseId, progress) => {
    const target = get().cases.find((c) => c.id === caseId)
    if (!target?.dbId) throw new Error('No se pudo identificar el expediente en el servidor')

    const nextProgress = Math.min(100, Math.max(0, Math.round(Number(progress))))
    if (!Number.isFinite(nextProgress)) throw new Error('El avance debe ser un numero entre 0 y 100')
    if (target.progress === nextProgress) return nextProgress

    const previousProgress = target.progress
    set((s) => ({
      cases: s.cases.map((c) => (c.id === caseId ? { ...c, progress: nextProgress } : c)),
    }))

    try {
      const data = await casesApi.update(target.dbId, { progress: nextProgress })
      const serverProgress = Number(data.case?.progress ?? nextProgress)
      set((s) => ({
        cases: s.cases.map((c) => (c.id === caseId ? { ...c, progress: serverProgress } : c)),
      }))
      ok(set)
      if (get().hasPermission('LOGS_VIEW')) await get().loadActivityLogs()
      return serverProgress
    } catch (error) {
      set((s) => ({
        cases: s.cases.map((c) => (c.id === caseId ? { ...c, progress: previousProgress } : c)),
      }))
      throw error
    }
  },

  /** Aprueba el expediente y deja CASE_APPROVED en activity_logs. */
  approveCase: async (caseId) => {
    const target = get().cases.find((c) => c.id === caseId)
    if (!target?.dbId) throw new Error('No se pudo identificar el expediente en el servidor')

    const data = await casesApi.approveCase(target.dbId)
    const updated = apiCaseToCase(data.case)
    set((s) => ({
      cases: s.cases.map((c) =>
        c.dbId === target.dbId
          ? { ...c, approvedAt: updated.approvedAt, approvedBy: updated.approvedBy }
          : c,
      ),
    }))
    if (get().hasPermission('LOGS_VIEW')) await get().loadActivityLogs()
    return updated
  },

  /** Marca un documento como revisado y deja DOCUMENT_REVIEWED en activity_logs. */
  reviewCaseDocument: async (caseDbId, docDbId) => {
    const data = await casesApi.reviewDocument(caseDbId, docDbId)
    set((s) => ({
      cases: s.cases.map((c) =>
        c.dbId === caseDbId
          ? {
              ...c,
              docs: c.docs.map((doc) =>
                doc.dbId === docDbId
                  ? {
                      ...doc,
                      reviewStatus: 'revisado',
                      reviewedAt: data.document?.reviewedAt ?? new Date().toISOString(),
                      reviewedBy: data.document?.reviewedBy ?? get().session?.userId ?? null,
                    }
                  : doc,
              ),
            }
          : c,
      ),
    }))
    if (get().hasPermission('LOGS_VIEW')) await get().loadActivityLogs()
    return data
  },

  /** Carga los expedientes respetando el alcance por ambito del servidor. */
  loadCases: async (filters = {}) => {
    // El OSI no ve expedientes (segregacion): sin CASES_READ ni se consulta.
    if (!get().hasPermission('CASES_READ')) {
      set({ cases: [] })
      return 0
    }
    try {
      const data = await casesApi.list({ limit: 60, ...filters })
      set((s) => {
        const cachedDocs = new Map(s.cases.map((c) => [c.dbId, c.docs]))
        return {
          cases: data.cases.map((row) => {
            const mapped = apiCaseToCase(row)
            const docs = cachedDocs.get(mapped.dbId)
            return docs?.length ? { ...mapped, docs } : mapped
          }),
        }
      })
      ok(set)
      return data.cases.length
    } catch (error) {
      noteApiFailure(set, error, 'cases')
      return 0
    }
  },

  /**
   * Alta de expediente. Sin alcance global el servidor lo asigna al propio
   * abogado; devuelve el expediente ya mapeado y refresca la lista.
   */
  createCase: async (payload) => {
    const data = await casesApi.create(payload)
    await get().loadCases()
    if (get().hasPermission('LOGS_VIEW')) get().loadActivityLogs().catch(() => {})
    return apiCaseToCase(data.case)
  },

  /** Cuentas elegibles para el equipo del expediente (asistentes, clientes). */
  loadCaseAssignees: async () => {
    if (!get().hasPermission('CASES_CREATE')) return { lawyers: [], assistants: [], clients: [] }
    return casesApi.assignees()
  },

  /** Carga la prueba documental de un expediente bajo demanda. */
  loadCaseDocuments: async (caseDbId) => {
    try {
      const data = await casesApi.documents(caseDbId)
      set((s) => ({
        cases: s.cases.map((c) =>
          c.dbId === caseDbId
            ? {
                ...c,
                docs: data.documents.map(apiDocumentToDoc),
                documentCount: Number(data.total),
                hiddenDocuments: Number(data.hidden ?? 0),
              }
            : c,
        ),
      }))
      ok(set)
      return data.total
    } catch (error) {
      noteApiFailure(set, error, 'case-documents')
      return 0
    }
  },

  /** Sube un archivo a la prueba documental y recarga la lista del expediente. */
  uploadCaseDocument: async (caseDbId, file, { classification = 'Publica', isPrivileged = false } = {}) => {
    const data = await casesApi.uploadDocument(caseDbId, {
      filename: file.name,
      data: await fileToBase64(file),
      classification,
      isPrivileged,
    })
    await get().loadCaseDocuments(caseDbId)
    get().loadCases().catch(() => {})
    return data.document
  },

  /** Descarga el archivo original y lo entrega al navegador. */
  downloadCaseDocument: async (caseDbId, docDbId) => {
    const { blob, filename } = await casesApi.downloadDocument(caseDbId, docDbId)
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  },

  /* --------------------------- DOCUMENTOS RESTRINGIDOS -------------------- */
  revealDocument: async (docId, meta = {}) => {
    if (!get().hasPermission('DOCS_REVEAL')) {
      throw new Error('Permiso DOCS_REVEAL requerido para revelar documentos restringidos')
    }

    const container = get().cases.find((c) => c.docs.some((doc) => doc.id === docId))
    const document = container?.docs.find((doc) => doc.id === docId)
    if (!container?.dbId || !document?.dbId) {
      throw new Error('El documento no esta disponible en la lista del expediente')
    }

    const data = await casesApi.revealDocument(container.dbId, {
      documentId: document.dbId,
      justification: meta.justification ?? 'sin justificacion',
    })

    set((s) => ({
      revealedDocs: s.revealedDocs.includes(docId) ? s.revealedDocs : [...s.revealedDocs, docId],
      cases: s.cases.map((c) =>
        c.dbId === container.dbId
          ? {
              ...c,
              docs: c.docs.map((doc) =>
                doc.id === docId
                  ? { ...doc, content: data.document?.content ?? doc.content, revealedAt: new Date().toISOString() }
                  : doc,
              ),
            }
          : c,
      ),
    }))
    if (get().hasPermission('LOGS_VIEW')) await get().loadActivityLogs()
    return data
  },

  concealDocument: (docId) =>
    set((s) => ({
      revealedDocs: s.revealedDocs.filter((id) => id !== docId),
      cases: s.cases.map((c) => ({
        ...c,
        docs: c.docs.map((doc) => (doc.id === docId ? { ...doc, content: null } : doc)),
      })),
    })),

  /* --------------------------- COMPROBANTES / TOKENS --------------------- */
  issueReceipt: ({ title, subject, logId }) => {
    const receipt = {
      id: cryptoId('RC'),
      serial: String(get().receipts.length + 1).padStart(4, '0'),
      title,
      subject,
      // Sello de 64 caracteres hexadecimales (32 bytes) para que "Copiar
      // SHA-256" entregue un valor completo y comparable con el del reporte.
      hash: randomHex(32),
      signer: get().session?.name ?? 'Administrador',
      issuedAt: nowIso(),
      sourceLog: logId ?? null,
      status: 'disponible',
    }
    set((s) => ({ receipts: [receipt, ...s.receipts] }))
    return receipt
  },

  tearReceipt: (receiptId) =>
    set((s) => ({
      receipts: s.receipts.map((r) => (r.id === receiptId ? { ...r, status: 'validado' } : r)),
    })),

  issueResetToken: (userId) => {
    const token = { id: cryptoId('TK'), userId, ttl: 900, issuedAt: nowIso(), status: 'activo' }
    set((s) => ({ tokens: [token, ...s.tokens] }))
    return token
  },

  tearToken: (tokenId) =>
    set((s) => ({ tokens: s.tokens.map((t) => (t.id === tokenId ? { ...t, status: 'consumido' } : t)) })),

  /* ------------------------------ ISO 27001 ------------------------------ */
  setControlScore: (controlId, score) => {
    set((s) => ({
      riskControls: s.riskControls.map((c) => (c.id === controlId ? { ...c, score } : c)),
    }))
  },

  setRiskCell: (riskId, probability, impact) => {
    set((s) => ({
      risks: s.risks.map((r) => (r.id === riskId ? { ...r, probability, impact } : r)),
    }))
  },

  /* --------------------------------- RESET ------------------------------- */
  /** Recarga desde MySQL todos los conjuntos de negocio del rol vigente. */
  refreshAll: async () => {
    const state = get()
    await Promise.allSettled([
      state.hasPermission('CASES_READ') ? state.loadCases() : Promise.resolve(),
      state.hasAnyPermission(['SECURITY_LOGS_VIEW', 'AUDIT_VIEW']) ? state.loadSecurityLogs() : Promise.resolve(),
      state.hasPermission('LOGS_VIEW') ? state.loadActivityLogs() : Promise.resolve(),
      state.hasAnyPermission(['ROLES_MANAGE']) ? state.loadMatrix() : Promise.resolve(),
      state.hasAnyPermission(['USERS_READ', 'USERS_MANAGE']) ? state.loadUsers() : Promise.resolve(),
      state.session?.role === 'osi' ? state.loadPendingUsers() : Promise.resolve(),
    ])
  },
}))

export { MAX_ATTEMPTS, PASSWORD_HISTORY_LIMIT, PERMISSIONS }
