import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Database,
  FileStack,
  ShieldAlert,
  ShieldCheck,
  Users2,
} from 'lucide-react'
import AeroShards from '@/components/reactbits/AeroShards'
import FolderFloat from '@/components/reactbits/FolderFloat'
import OsiAlertModal from '@/components/OsiAlertModal'
import ConnectionError from '@/components/ui/ConnectionError'
import { Badge, Progress, RiskBadge, SectionTitle, StatCard } from '@/components/ui/primitives'
import { useAppStore } from '@/store/useAppStore'
import { auditApi, risksApi, usersApi } from '@/lib/apiClient'
import { describeAuditEvent } from '@/lib/auditDescribe'
import { displayNameFor } from '@/lib/identity'
import { formatDateTime, formatIpAddress, timeAgo, relativePercent } from '@/lib/format'
import { cn } from '@/lib/cn'

const ALERT_ACTIONS = 'AUTH_FAILED,LOGIN_LOCKED,ACCESS_DENIED'

/** Nivel de riesgo sin acentos: CRÍTICO -> CRITICO. */
const plainLevel = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')

const severityOf = (row) => {
  const raw = String(row?.severity ?? row?.status ?? 'INFO').toLowerCase()
  if (raw.startsWith('crit')) return 'critico'
  if (raw === 'warn' || raw === 'warning' || raw === 'alerta') return 'warn'
  return 'info'
}

const eventName = (row) => row?.action ?? row?.type ?? 'EVENTO'
const eventStamp = (row) => row?.timestamp ?? row?.ts ?? null
const eventIp = (row) => formatIpAddress(row?.ipAddress ?? row?.target)

const eventActor = (row) => {
  if (row?.actor) return row.actor
  const name = row?.actorUsername
  const code = row?.userCode
  if (name && code) return `${name} (${code})`
  return name ?? code ?? 'SISTEMA'
}

const eventText = (row) => row?.message ?? describeAuditEvent(row ?? {})

const initialStats = {
  loading: true,
  error: '',
  users: { active: 0, locked: 0, total: 0 },
  alerts24h: 0,
  risks: { total: 0, critical: 0, high: 0 },
  audit: { total: 0, triggers: '—', active: false, lastEntryAt: null },
}

export default function Dashboard() {
  const navigate = useNavigate()
  const cases = useAppStore((s) => s.cases)
  const rbac = useAppStore((s) => s.rbac)
  const rbacRoles = useAppStore((s) => s.rbacRoles)
  const rbacPermissions = useAppStore((s) => s.rbacPermissions)
  const session = useAppStore((s) => s.session)
  const loadCases = useAppStore((s) => s.loadCases)
  const loadActivityLogs = useAppStore((s) => s.loadActivityLogs)
  const loadMatrix = useAppStore((s) => s.loadMatrix)
  const loadPendingUsers = useAppStore((s) => s.loadPendingUsers)
  const markPendingRoleNotificationsRead = useAppStore((s) => s.markPendingRoleNotificationsRead)
  const hasAnyPermission = useAppStore((s) => s.hasAnyPermission)
  const canViewRbac = hasAnyPermission(['ROLES_MANAGE'])

  // Segregacion de funciones: el OSI custodia identidades y bitacoras, no ve
  // expedientes ni metricas legales.
  const isOsi = session?.role === 'osi'
  const seesSecurity = (session?.permissions ?? []).includes('SECURITY_LOGS_VIEW')

  const [stats, setStats] = useState(initialStats)
  const [recent, setRecent] = useState([])
  const [recentLoading, setRecentLoading] = useState(true)
  const [osiAlertUsers, setOsiAlertUsers] = useState([])
  const [osiAlertOpen, setOsiAlertOpen] = useState(false)

  useEffect(() => {
    loadCases()
    loadActivityLogs()
    if (canViewRbac) loadMatrix()
  }, [loadCases, loadActivityLogs, loadMatrix, canViewRbac])

  // Alerta de seguridad del OSI: auto-registros con rol base pendientes.
  useEffect(() => {
    if (!isOsi) return undefined
    let active = true

    const readCodes = (storage, key) => {
      try {
        const parsed = JSON.parse(storage.getItem(key) ?? '[]')
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    }

    loadPendingUsers().then((list) => {
      if (!active || !list.length) return
      const seen = new Set(readCodes(window.localStorage, 'legalshield.osiAlertSeen'))
      const later = new Set(readCodes(window.sessionStorage, 'legalshield.osiAlertLater'))
      const fresh = list.filter((u) => !seen.has(u.userCode) && !later.has(u.userCode))
      if (fresh.length > 0) {
        setOsiAlertUsers(fresh)
        setOsiAlertOpen(true)
      }
    })

    return () => {
      active = false
    }
  }, [isOsi, loadPendingUsers])

  const rememberCodes = (storage, key, codes) => {
    try {
      const current = new Set(JSON.parse(storage.getItem(key) ?? '[]'))
      codes.forEach((code) => current.add(code))
      storage.setItem(key, JSON.stringify([...current]))
    } catch {
      /* almacenamiento no disponible */
    }
  }

  const assignPendingRole = () => {
    const codes = osiAlertUsers.map((u) => u.userCode)
    rememberCodes(window.localStorage, 'legalshield.osiAlertSeen', codes)
    markPendingRoleNotificationsRead().catch(() => {})
    setOsiAlertOpen(false)
    navigate('/users')
  }

  const reviewPendingLater = () => {
    const codes = osiAlertUsers.map((u) => u.userCode)
    rememberCodes(window.sessionStorage, 'legalshield.osiAlertLater', codes)
    setOsiAlertOpen(false)
  }

  /** KPIs de seguridad del OSI, consultados en paralelo contra la API. */
  const loadSecurityStats = useCallback(async () => {
    if (!isOsi) return
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const [usersResult, alertsResult, risksResult, auditResult] = await Promise.allSettled([
      usersApi.list({ limit: 200 }),
      auditApi.security({ from: since, action: ALERT_ACTIONS, limit: 1 }),
      risksApi.list(),
      auditApi.health(),
    ])

    const missing = []

    let users = null
    if (usersResult.status === 'fulfilled') {
      const list = Array.isArray(usersResult.value?.users) ? usersResult.value.users : []
      const now = Date.now()
      // Un locked_until vencido ya no inhabilita la cuenta: solo cuentan los bloqueos vigentes.
      const lockedNow = (user) =>
        Boolean(user.isLocked) &&
        (!user.lockedUntil || new Date(user.lockedUntil).getTime() > now)
      users = {
        active: list.filter((user) => Boolean(user.isActive)).length,
        locked: list.filter(lockedNow).length,
        total: list.length,
      }
    } else {
      missing.push('usuarios')
    }

    let alerts24h = null
    if (alertsResult.status === 'fulfilled') {
      alerts24h = Number(alertsResult.value?.total ?? 0)
    } else {
      missing.push('alertas')
    }

    let risks = null
    if (risksResult.status === 'fulfilled') {
      const list = Array.isArray(risksResult.value?.risks) ? risksResult.value.risks : []
      risks = {
        total: list.length,
        critical: list.filter((risk) => plainLevel(risk.riskLevel) === 'CRITICO').length,
        high: list.filter((risk) => plainLevel(risk.riskLevel) === 'ALTO').length,
      }
    } else {
      missing.push('riesgos')
    }

    let audit = null
    if (auditResult.status === 'fulfilled') {
      const data = auditResult.value
      audit = {
        total: Number(data?.totalSecurityLogs ?? 0),
        triggers: data?.triggers?.status ?? 'INACTIVO',
        active: Boolean(data?.triggers?.active),
        lastEntryAt: data?.lastEntryAt ?? null,
      }
    } else {
      missing.push('bitácora')
    }

    setStats((prev) => ({
      ...prev,
      loading: false,
      error: missing.length ? `Sin datos de ${missing.join(', ')}; reintentando…` : '',
      users: users ?? prev.users,
      alerts24h: alerts24h ?? prev.alerts24h,
      risks: risks ?? prev.risks,
      audit: audit ?? prev.audit,
    }))
  }, [isOsi])

  useEffect(() => {
    if (!isOsi) return undefined
    loadSecurityStats()
    const timer = setInterval(loadSecurityStats, 30000)
    return () => clearInterval(timer)
  }, [isOsi, loadSecurityStats])

  /** Widget de actividad: security_logs para el OSI, activity_logs para legales. */
  const loadRecent = useCallback(async () => {
    setRecentLoading(true)
    try {
      const data = isOsi
        ? await auditApi.security({ limit: 6 })
        : await auditApi.activity({ limit: 6 })
      setRecent(Array.isArray(data?.logs) ? data.logs.slice(0, 6) : [])
    } catch {
      const state = useAppStore.getState()
      setRecent((isOsi ? state.logs : state.activityLogs).slice(0, 6))
    } finally {
      setRecentLoading(false)
    }
  }, [isOsi])

  useEffect(() => {
    loadRecent()
    const timer = setInterval(loadRecent, 30000)
    return () => clearInterval(timer)
  }, [loadRecent])

  // session.userId es el codigo LEG-AAAA-NNNN; el saludo se arma con el username.
  const displayName = displayNameFor(session?.name ?? session?.username)

  const recentTitle = isOsi ? 'Eventos de seguridad recientes' : 'Actividad reciente'
  const recentSubtitle = isOsi
    ? 'Últimos accesos, bloqueos y cambios RBAC'
    : 'Ultimas acciones de negocio registradas por el despacho'

  return (
    <div className="space-y-6">
      <ConnectionError />

      {/* Hero */}
      <section className="relative overflow-hidden rounded-2xl border border-line/60 bg-surface/60 p-5 shadow-card backdrop-blur-md sm:p-7">
        <AeroShards density={0.00016} className="opacity-60" />
        <div className="ls-grid-overlay" />
        <div className="relative grid gap-6 lg:items-center">
          <div>
            {isOsi && (
              <Badge tone="accent" className="mb-2">
                Modo seguridad · OSI
              </Badge>
            )}
            <h2 className="font-display text-2xl font-bold leading-tight tracking-tight text-balance sm:text-3xl">
              Bienvenido, {displayName}.
            </h2>
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted">
              {isOsi
                ? 'Custodia de identidades, accesos y trazabilidad forense del despacho en tiempo real.'
                : 'Panel operativo y supervisión del despacho.'}
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              {isOsi ? (
                <>
                  <Link to="/audit" className="ls-btn-primary">
                    <Activity className="h-4 w-4" /> Bitácora de seguridad
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                  <Link to="/users" className="ls-btn-secondary">
                    <Users2 className="h-4 w-4" /> Gestión de Usuarios (ABM)
                  </Link>
                </>
              ) : (
                <>
                  <Link to="/cases" className="ls-btn-primary">
                    <FileStack className="h-4 w-4" /> Revisar expedientes
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                  {seesSecurity && (
                    <Link to="/audit" className="ls-btn-secondary">
                      <Activity className="h-4 w-4" /> Bitácora de seguridad
                    </Link>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Metricas */}
      {isOsi ? (
        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            icon={Users2}
            label="Usuarios del sistema"
            value={stats.loading ? '—' : stats.users.active}
            delta={`${stats.users.locked} bloqueadas · ${stats.users.total} cuentas`}
            tone="info"
            foot={
              <Progress
                value={relativePercent(stats.users.active, stats.users.total || 1)}
                tone="info"
              />
            }
          />
          <StatCard
            icon={ShieldAlert}
            label="Alertas de acceso (24 h)"
            value={stats.loading ? '—' : stats.alerts24h}
            delta="AUTH_FAILED · LOGIN_LOCKED · ACCESS_DENIED"
            tone="danger"
          />
          <StatCard
            icon={AlertTriangle}
            label="Riesgos activos"
            value={stats.loading ? '—' : stats.risks.total}
            delta={`${stats.risks.critical} críticos · ${stats.risks.high} altos`}
            tone="accent"
            foot={
              <Progress
                value={relativePercent(stats.risks.critical + stats.risks.high, stats.risks.total || 1)}
              />
            }
          />
          <StatCard
            icon={Database}
            label="Salud de bitácora"
            value={stats.loading ? '—' : stats.audit.total}
            delta={`Triggers ${stats.audit.triggers}${
              stats.audit.lastEntryAt ? ` · último ${timeAgo(stats.audit.lastEntryAt)}` : ''
            }`}
            tone={stats.audit.active ? 'pastel' : 'danger'}
            foot={<Progress value={stats.audit.active ? 100 : 0} tone={stats.audit.active ? 'pastel' : 'accent'} />}
          />
        </section>
      ) : (
        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            icon={FileStack}
            label="Casos activos"
            value={cases.length}
            delta={`${cases.filter((c) => c.risk === 'critico').length} en riesgo critico`}
            tone="accent"
            foot={<Progress value={relativePercent(cases.filter((c) => c.progress > 60).length, cases.length || 1)} />}
          />
          <StatCard
            icon={Activity}
            label="Próximos Vencimientos"
            value={0}
            delta="vencimientos por vencer"
            tone="danger"
            foot={<Progress value={0} tone="pastel" />}
          />
          <StatCard
            icon={ShieldCheck}
            label="Documentos Guardados"
            value={0}
            delta="documentación del despacho"
            tone="pastel"
            foot={<Progress value={0} tone="pastel" />}
          />
          <StatCard
            icon={Users2}
            label="Clientes Registrados"
            value={0}
            delta="total de clientes"
            tone="info"
            foot={<Progress value={0} tone="info" />}
          />
        </section>
      )}

      {isOsi && stats.error && (
        <p className="font-mono text-[10px] text-danger">{stats.error}</p>
      )}

      {/* Carpetas (solo roles legales) */}
      {!isOsi && (
        <section>
          <SectionTitle
            icon={FileStack}
            title="Vista previa de expedientes"
            subtitle="Folder Float · pase el cursor para desplegar la prueba documental"
            actions={
              <Link to="/cases" className="ls-btn-ghost text-xs">
                Ver todos <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            }
          />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {cases.slice(0, 6).map((c, i) => (
              <motion.div
                key={c.id}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, delay: i * 0.05 }}
                className="ls-card p-3"
              >
                <FolderFloat
                  docs={c.docs}
                  tabLabel={c.id.slice(0, 13)}
                  className="cursor-pointer"
                  onTap={() => navigate('/cases')}
                >
                  <div className="rounded-xl border border-line/50 bg-bg/40 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <p className="line-clamp-1 text-[12.5px] font-semibold">{c.title}</p>
                      <RiskBadge risk={c.risk} />
                    </div>
                    <p className="mt-1 truncate font-mono text-[10px] text-muted">
                      {c.court} · {c.matter}
                    </p>
                    <div className="mt-2.5 flex items-center gap-2">
                      <Badge tone="info">{c.stage}</Badge>
                      <span className="font-mono text-[10px] text-muted">{c.progress}%</span>
                    </div>
                    <Progress value={c.progress} className="mt-1.5" />
                  </div>
                </FolderFloat>
              </motion.div>
            ))}
          </div>
        </section>
      )}

      {/* Actividad reciente / eventos de seguridad */}
      <section className={cn('grid gap-4', canViewRbac && 'lg:grid-cols-[1.4fr_1fr]')}>
        <div className="ls-card p-4">
          <SectionTitle
            icon={Activity}
            title={recentTitle}
            subtitle={recentSubtitle}
            actions={
              <Link to="/audit" className="ls-btn-ghost text-xs">
                {isOsi ? 'Bitácora completa' : 'Logs completos'} <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            }
          />
          <ul className="divide-y divide-line/25">
            {recent.map((row, index) => {
              const severity = severityOf(row)
              const stamp = eventStamp(row)
              return (
                <li key={`${row.id ?? index}-${eventName(row)}`} className="flex items-start gap-3 py-2.5">
                  <span
                    className={cn(
                      'mt-1.5 h-2 w-2 shrink-0 rounded-full',
                      severity === 'critico' ? 'bg-danger' : severity === 'warn' ? 'bg-accent' : 'bg-info',
                    )}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'font-mono text-[10.5px] font-bold',
                          severity === 'critico'
                            ? 'text-danger'
                            : severity === 'warn'
                              ? 'text-accent'
                              : 'text-info',
                        )}
                      >
                        {eventName(row)}
                      </span>
                      <span
                        className="font-mono text-[9.5px] text-muted"
                        title={stamp ? formatDateTime(stamp).full : undefined}
                      >
                        {stamp ? timeAgo(stamp) : '—'}
                      </span>
                      {isOsi && (
                        <span className="font-mono text-[9.5px] text-muted">· IP {eventIp(row)}</span>
                      )}
                    </p>
                    {isOsi ? (
                      <>
                        <p className="truncate font-mono text-[11px] text-ink/90">{eventActor(row)}</p>
                        <p className="truncate text-[11.5px] leading-snug text-muted">{eventText(row)}</p>
                      </>
                    ) : (
                      <p className="text-[12px] leading-snug text-ink/90">{eventText(row)}</p>
                    )}
                  </div>
                </li>
              )
            })}
            {!recentLoading && recent.length === 0 && (
              <p className="py-3 text-[12px] text-muted">
                {isOsi ? 'Sin eventos de seguridad registrados' : 'Sin actividad registrada'}
              </p>
            )}
            {recentLoading && recent.length === 0 && (
              <p className="py-3 font-mono text-[11px] text-muted">Consultando la bitácora…</p>
            )}
          </ul>
        </div>

        {canViewRbac && (
          <div className="ls-card p-4">
            <SectionTitle icon={Users2} title="Cobertura por rol" subtitle="Permisos activos tras el ultimo reajuste" />
            <div className="space-y-3">
              {rbacRoles.map((r) => (
                <div key={r.code}>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[12px] font-medium">{r.name}</span>
                    <span className="font-mono text-[10px] text-muted">
                      {(rbac[r.code] ?? []).length}/{rbacPermissions.length}
                    </span>
                  </div>
                  <Progress
                    value={rbac[r.code]?.length ?? 0}
                    max={rbacPermissions.length}
                    tone={r.code === 'osi' ? 'pastel' : 'accent'}
                  />
                </div>
              ))}
            </div>
            {seesSecurity && (
              <Link to="/roles" className="ls-btn-secondary mt-4 w-full text-xs">
                Ajustar matriz RBAC
              </Link>
            )}
          </div>
        )}
      </section>

      <AnimatePresence>
        {osiAlertOpen && (
          <OsiAlertModal
            users={osiAlertUsers}
            onAssign={assignPendingRole}
            onLater={reviewPendingLater}
          />
        )}
      </AnimatePresence>
    </div>
  )
}
