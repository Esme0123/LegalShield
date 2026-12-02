import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Activity,
  CalendarRange,
  Copy,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  QrCode,
  RefreshCcw,
  Radio,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import TearTicket from '@/components/reactbits/TearTicket'
import { Badge, SectionTitle } from '@/components/ui/primitives'
import { useAppStore } from '@/store/useAppStore'
import { toast } from '@/store/toastStore'
import { exportPdf } from '@/lib/exporters'
import { exportAuditXlsx } from '@/lib/excelExport'
import { copyText } from '@/lib/clipboard'
import { cn } from '@/lib/cn'
import { formatDateTime, formatIpAddress, timeAgo, timeZoneLabel } from '@/lib/format'

const SEVERITY = {
  info: { tone: 'info', cls: 'text-info', dot: 'bg-info' },
  warn: { tone: 'accent', cls: 'text-accent', dot: 'bg-accent' },
  critico: { tone: 'danger', cls: 'text-danger', dot: 'bg-danger' },
}

/** Clasificación de eventos: acceso/control (seguridad) vs. negocio. */
const SECURITY_TYPES = new Set([
  'AUTH_SUCCESS',
  'AUTH_FAILED',
  'AUTH_LOCKED',
  'AUTH_DISABLED',
  'AUTH_UNLOCK',
  'LOGIN_LOCKED',
  'LOGOUT',
  'REGISTER',
  'TOKEN_REFRESH',
  'TOKEN_ISSUED',
  'PASSWORD_CHANGED',
  'PASSWORD_CHANGE_FAILED',
  'ACCESS_DENIED',
  'RATE_LIMITED',
  'USER_CREATED',
  'USER_UPDATED',
  'USER_DEACTIVATED',
  'USER_REACTIVATED',
  'USER_UNLOCKED',
  'ACCOUNT_UNLOCK_TOKEN_GENERATED',
  'ACCOUNT_UNLOCKED_VIA_TOKEN',
  'UNLOCK_TOKEN_FAILED',
  'UNLOCK_TOKEN_EXPIRED_ATTEMPT',
  'UNLOCK_TOKEN_REUSE_ATTEMPT',
  'UNLOCK_TOKEN_EXHAUSTED',
  'UNLOCK_TOKEN_ISSUE_LIMITED',
  'PASSWORD_CHANGE_REQUIRED',
  'REGISTRATION_BLOCKED',
  'PROFILE_IDENTITY_CHANGE_BLOCKED',
  'PERMISSION_CHANGED',
  'PERMISSION_DENIED',
  'INTRUSION_BLOCKED',
])

/** Eventos que representan un rechazo o un intento fallido. */
const DENIAL_TYPES = new Set([
  'AUTH_FAILED',
  'AUTH_LOCKED',
  'AUTH_DISABLED',
  'LOGIN_LOCKED',
  'PASSWORD_CHANGE_FAILED',
  'ACCESS_DENIED',
  'PERMISSION_DENIED',
  'RATE_LIMITED',
  'INTRUSION_BLOCKED',
  'REGISTRATION_BLOCKED',
  'PROFILE_IDENTITY_CHANGE_BLOCKED',
  'UNLOCK_TOKEN_FAILED',
  'UNLOCK_TOKEN_EXPIRED_ATTEMPT',
  'UNLOCK_TOKEN_REUSE_ATTEMPT',
  'UNLOCK_TOKEN_EXHAUSTED',
  'UNLOCK_TOKEN_ISSUE_LIMITED',
])

const FILTERS = [
  { id: 'all', label: 'Todos' },
  { id: 'seguridad', label: 'Seguridad' },
  { id: 'operativo', label: 'Operativos' },
  { id: 'denegaciones', label: 'Denegaciones' },
]

const ROLE_FILTERS = ['OSI', 'Socio', 'Abogado', 'Asistente', 'Cliente']

const TYPE_TONE = {
  AUTH_SUCCESS: 'text-accent',
  AUTH_FAILED: 'text-ok',
  AUTH_LOCKED: 'text-danger',
  AUTH_DISABLED: 'text-danger',
  AUTH_UNLOCK: 'text-ok',
  LOGOUT: 'text-muted',
  LOGIN_LOCKED: 'text-danger',
  REGISTER: 'text-info',
  TOKEN_REFRESH: 'text-info',
  PASSWORD_CHANGED: 'text-accent',
  PASSWORD_CHANGE_FAILED: 'text-danger',
  ACCESS_DENIED: 'text-danger',
  RATE_LIMITED: 'text-danger',
  USER_CREATED: 'text-ok',
  USER_UPDATED: 'text-accent',
  USER_DEACTIVATED: 'text-danger',
  USER_REACTIVATED: 'text-ok',
  USER_UNLOCKED: 'text-ok',
  ACCOUNT_UNLOCK_TOKEN_GENERATED: 'text-info',
  ACCOUNT_UNLOCKED_VIA_TOKEN: 'text-ok',
  UNLOCK_TOKEN_FAILED: 'text-danger',
  UNLOCK_TOKEN_EXPIRED_ATTEMPT: 'text-danger',
  UNLOCK_TOKEN_REUSE_ATTEMPT: 'text-danger',
  UNLOCK_TOKEN_EXHAUSTED: 'text-danger',
  UNLOCK_TOKEN_ISSUE_LIMITED: 'text-danger',
  PASSWORD_CHANGE_REQUIRED: 'text-accent',
  REGISTRATION_BLOCKED: 'text-warn',
  PROFILE_IDENTITY_CHANGE_BLOCKED: 'text-warn',
  PERMISSION_CHANGED: 'text-accent',
  PERMISSION_DENIED: 'text-danger',
  DOC_REVEALED: 'text-ok',
  CASE_ARCHIVED: 'text-info',
  TOKEN_ISSUED: 'text-danger',
  AUDIT_RECEIPT: 'text-info',
  INTRUSION_BLOCKED: 'text-danger',
  CONTROL_ASSESSED: 'text-muted',
  RISK_REVIEWED: 'text-ok',
}

/** Detalle crudo legible: si es JSON se reindenta; si no, se muestra tal cual. */
function prettyDetails(raw) {
  if (raw === null || raw === undefined || raw === '') return 'Sin detalle técnico adicional'
  if (typeof raw === 'object') return JSON.stringify(raw, null, 2)
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return String(raw)
  }
}

export default function Audit() {
  // Bitacora de SEGURIDAD: eventos de acceso y control, exclusiva del OSI.
  const logs = useAppStore((s) => s.logs)
  const session = useAppStore((s) => s.session)
  const liveFeedOn = useAppStore((s) => s.liveFeedOn)
  const loadSecurityLogs = useAppStore((s) => s.loadSecurityLogs)
  const receipts = useAppStore((s) => s.receipts)
  const tokens = useAppStore((s) => s.tokens)
  const issueReceipt = useAppStore((s) => s.issueReceipt)
  const tearReceipt = useAppStore((s) => s.tearReceipt)
  const issueResetToken = useAppStore((s) => s.issueResetToken)
  const tearToken = useAppStore((s) => s.tearToken)
  const hasPermission = useAppStore((s) => s.hasPermission)

  const [category, setCategory] = useState('all')
  const [query, setQuery] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')
  // TOKEN_REFRESH lo emite el navegador solo cada pocos minutos: oculto por defecto.
  const [showRefresh, setShowRefresh] = useState(false)
  const [tick, setTick] = useState(0)
  const [inspect, setInspect] = useState(null)

  const timezone = timeZoneLabel()

  // OSI: bitacora completa (seguridad + actividad). Con AUDIT_VIEW (activado por
  // el OSI a un usuario o rol): solo la actividad del despacho.
  const fullAudit = hasPermission('SECURITY_LOGS_VIEW')
  const canView = fullAudit || hasPermission('AUDIT_VIEW')
  const canExport = hasPermission('LOGS_EXPORT')
  const canTokens = hasPermission('ACCOUNT_UNLOCK') || hasPermission('TOKEN_RESET')

  // Se recarga si cambian los permisos en vivo (p. ej. el OSI activa la seccion).
  useEffect(() => {
    if (canView) loadSecurityLogs()
  }, [canView, fullAudit, loadSecurityLogs])

  useEffect(() => {
    if (!liveFeedOn) return undefined
    const timer = setInterval(() => loadSecurityLogs(), 8000)
    return () => clearInterval(timer)
  }, [liveFeedOn, loadSecurityLogs])

  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 30000)
    return () => clearInterval(timer)
  }, [])

  // Cerrar la traza con Escape, como cualquier panel lateral.
  useEffect(() => {
    if (!inspect) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') setInspect(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [inspect])

  const roleOptions = useMemo(() => {
    const present = logs.map((log) => log.actorRole).filter(Boolean)
    return [...new Set([...ROLE_FILTERS, ...present])]
  }, [logs])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return logs.filter((l) => {
      if (!showRefresh && l.type === 'TOKEN_REFRESH') return false
      const isSecurity = l.stream ? l.stream === 'security' : SECURITY_TYPES.has(l.type)
      const isDenial = DENIAL_TYPES.has(l.type)
      if (category === 'seguridad' && !isSecurity) return false
      if (category === 'operativo' && isSecurity) return false
      if (category === 'denegaciones' && !isDenial) return false

      const ts = formatDateTime(l.ts)
      if (fromDate && ts.dateKey < fromDate) return false
      if (toDate && ts.dateKey > toDate) return false
      if (roleFilter !== 'all' && String(l.actorRole ?? '') !== roleFilter) return false

      const okQuery =
        !q ||
        [
          l.type,
          l.actor,
          l.actorCode,
          l.actorRole,
          l.message,
          l.target,
          formatIpAddress(l.target),
          ts.full,
        ]
          .join(' ')
          .toLowerCase()
          .includes(q)
      return okQuery
    })
  }, [logs, category, query, showRefresh, fromDate, toDate, roleFilter])

  const hasFilters = Boolean(fromDate || toDate || roleFilter !== 'all' || query.trim())

  const resetFilters = () => {
    setFromDate('')
    setToDate('')
    setRoleFilter('all')
    setQuery('')
  }

  const exportDay = () => formatDateTime(new Date().toISOString()).dateKey || 'bitacora'

  const scopeLabel = () =>
    [
      FILTERS.find((f) => f.id === category)?.label ?? 'Todos',
      roleFilter !== 'all' ? `Rol: ${roleFilter}` : null,
      fromDate ? `Desde: ${fromDate}` : null,
      toDate ? `Hasta: ${toDate}` : null,
      query.trim() ? `Búsqueda: ${query.trim()}` : null,
    ]
      .filter(Boolean)
      .join(' · ')

  const handleExportXlsx = async () => {
    if (!canExport) {
      toast.danger('Exportacion bloqueada', 'LOGS_EXPORT no esta habilitado para tu rol')
      return
    }
    try {
      const hash = await exportAuditXlsx({
        filename: `bitacora-seguridad-${exportDay()}.xlsx`,
        rows: filtered,
        generatedBy: session?.name ?? session?.userId ?? 'Usuario LegalShield',
        filter: scopeLabel(),
        timezone,
      })
      toast.info(
        'Excel descargado',
        `${filtered.length} eventos · sello ${hash.slice(0, 12)}…`,
      )
    } catch (error) {
      toast.danger('No se pudo exportar el Excel', error.message)
    }
  }

  const handleExportPdf = async () => {
    if (!canExport) {
      toast.danger('Exportacion bloqueada', 'LOGS_EXPORT no esta habilitado para tu rol')
      return
    }
    try {
      const hash = await exportPdf({
        filename: `bitacora-seguridad-${exportDay()}.pdf`,
        title: 'LegalShield · Bitácora de Seguridad',
        rows: filtered,
        filter: scopeLabel(),
        generatedBy: session?.name ?? session?.userId ?? 'Usuario LegalShield',
        timezone,
      })
      toast.info('PDF descargado', `${filtered.length} eventos · sello SHA-256 ${hash.slice(0, 12)}…`)
    } catch (error) {
      toast.danger('No se pudo exportar el PDF', error.message)
    }
  }

  const emitReceipt = (log) => {
    const receipt = issueReceipt({
      title: 'Comprobante de auditoria',
      subject: `${log.actor} · ${log.message} · ${formatDateTime(log.ts).full} (${timezone})`,
      logId: log.id,
    })
    toast.info('Comprobante emitido', `${receipt.id} listo para rasgar y validar`)
  }

  const copyValue = async (value, label) => {
    const ok = await copyText(value)
    if (ok) toast.info(`${label} copiado`, String(value))
    else toast.danger('No se pudo copiar', 'Seleccione el valor manualmente')
  }

  const activeTokens = tokens.filter((t) => t.status === 'activo')

  if (!canView) {
    return (
      <div className="ls-card grid place-items-center gap-2 p-12 text-center">
        <ShieldCheck className="h-8 w-8 text-danger" />
        <p className="font-display text-sm font-bold">Sección Auditoría no activada para su cuenta</p>
        <p className="max-w-sm text-[12px] text-muted">
          El Oficial de Seguridad (OSI) puede activarla desde la Matriz de Permisos. Cuando lo haga, esta
          pantalla se abrirá sola, sin cerrar sesión.
        </p>
      </div>
    )
  }

  return (
    <div className="relative">
      <div className="space-y-5">
        <SectionTitle
          icon={Activity}
          title={fullAudit ? 'Bitácora de auditoría' : 'Bitácora de actividad'}
          subtitle={
            fullAudit
              ? `Quién hizo qué y a qué hora · ${timezone} · inspeccione cualquier fila con «Ver traza»`
              : `Quién hizo qué y a qué hora en los expedientes y perfiles del despacho · ${timezone}`
          }
          actions={
            canExport ? (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={handleExportXlsx} className="ls-btn-secondary text-xs">
                  <FileSpreadsheet className="h-3.5 w-3.5" /> Exportar Excel
                </button>
                <button type="button" onClick={handleExportPdf} className="ls-btn-secondary text-xs">
                  <FileText className="h-3.5 w-3.5" /> Exportar PDF
                </button>
              </div>
            ) : null
          }
        />

        <div className="grid gap-4 xl:grid-cols-[1.5fr_1fr]">
          {/* Tabla */}
          <div className="ls-card overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-line/40 p-3">
              <Radio
                className={cn(
                  'h-4 w-4 shrink-0 transition-colors',
                  liveFeedOn ? 'animate-pulse text-accent' : 'text-muted',
                )}
              />
              <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                Flujo en vivo
              </span>
              <Badge tone={liveFeedOn ? 'accent' : 'neutral'} pulse={liveFeedOn}>
                {liveFeedOn ? 'ESCUCHANDO' : 'EN PAUSA'}
              </Badge>

              <div className="ml-auto flex flex-wrap items-center gap-1.5">
                <Filter className="h-3.5 w-3.5 text-muted" />
                {fullAudit && FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setCategory(f.id)}
                    className={cn(
                      'rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase transition-all duration-300',
                      category === f.id
                        ? 'border-accent/70 bg-accent/15 text-accent'
                        : 'border-line/50 text-muted hover:text-ink',
                    )}
                  >
                    {f.label}
                  </button>
                ))}
                {fullAudit && <button
                  type="button"
                  onClick={() => setShowRefresh((v) => !v)}
                  aria-pressed={showRefresh}
                  title="Renovaciones automáticas de sesión (TOKEN_REFRESH)"
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase transition-all duration-300',
                    showRefresh
                      ? 'border-accent/70 bg-accent/15 text-accent'
                      : 'border-line/50 text-muted hover:text-ink',
                  )}
                >
                  Renovaciones
                </button>}
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted" />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="User ID / código…"
                    className="ls-input h-8 w-48 py-1 pl-7 font-mono text-[11px]"
                    aria-label="Filtrar por User ID, código o evento"
                  />
                </div>
              </div>
            </div>

            {/* Filtros avanzados: rango de fechas y rol */}
            <div className="flex flex-wrap items-end gap-2 border-b border-line/40 bg-surface2/20 px-3 py-2">
              <CalendarRange className="mb-1.5 h-3.5 w-3.5 shrink-0 text-muted" />
              <label className="block">
                <span className="mb-0.5 block font-mono text-[9px] uppercase tracking-wider text-muted">
                  Desde
                </span>
                <input
                  type="date"
                  value={fromDate}
                  max={toDate || undefined}
                  onChange={(e) => setFromDate(e.target.value)}
                  className="ls-input h-8 w-36 py-1 font-mono text-[11px]"
                  aria-label="Fecha desde"
                />
              </label>
              <label className="block">
                <span className="mb-0.5 block font-mono text-[9px] uppercase tracking-wider text-muted">
                  Hasta
                </span>
                <input
                  type="date"
                  value={toDate}
                  min={fromDate || undefined}
                  onChange={(e) => setToDate(e.target.value)}
                  className="ls-input h-8 w-36 py-1 font-mono text-[11px]"
                  aria-label="Fecha hasta"
                />
              </label>
              <label className="block">
                <span className="mb-0.5 block font-mono text-[9px] uppercase tracking-wider text-muted">
                  Rol
                </span>
                <select
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className="ls-input h-8 w-40 py-1 text-[11px]"
                  aria-label="Filtrar por rol"
                >
                  <option value="all">Todos los roles</option>
                  {roleOptions.map((role) => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </select>
              </label>
              {hasFilters && (
                <button type="button" onClick={resetFilters} className="ls-btn-ghost mb-0.5 h-8 px-2 text-[11px]">
                  <X className="h-3 w-3" /> Limpiar
                </button>
              )}
              <span className="ml-auto mb-1.5 font-mono text-[10px] text-muted">
                {filtered.length} coincidencia(s)
              </span>
            </div>

            <div className="max-h-[32rem] overflow-auto">
              <table className="ls-table">
                <thead>
                  <tr>
                    <th>
                      Fecha y hora
                      <span className="block font-mono text-[8.5px] font-normal normal-case tracking-normal text-muted/80">
                        {timezone}
                      </span>
                    </th>
                    <th>Usuario</th>
                    <th>Acción realizada</th>
                    <th className="text-right">Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  <AnimatePresence initial={false}>
                    {filtered.map((l) => {
                      const ts = formatDateTime(l.ts)
                      const tone = SEVERITY[l.severity] ?? SEVERITY.info
                      return (
                        <motion.tr
                          key={l.id}
                          layout
                          data-inspect={l.id}
                          initial={{ opacity: 0, backgroundColor: 'rgb(var(--ls-accent) / 0.18)' }}
                          animate={{ opacity: 1, backgroundColor: 'rgba(0,0,0,0)' }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.45 }}
                          className="group cursor-crosshair"
                        >
                          <td className="whitespace-nowrap font-mono" title={`${ts.full} (${timezone})`}>
                            <span className="flex items-center gap-1.5 text-[12px] font-bold text-ink">
                              <span className={cn('h-1.5 w-1.5 rounded-full', tone.dot)} />
                              {ts.time}
                            </span>
                            <span className="block text-[10px] text-muted">{ts.date}</span>
                            <span className="block text-[9px] text-muted/80">{timeAgo(l.ts)}</span>
                          </td>
                          <td className="whitespace-nowrap">
                            <span className="block text-[12px] font-semibold text-ink">{l.actor}</span>
                            <span className="block font-mono text-[9.5px] text-muted">
                              {[l.actorRole, l.actorCode].filter(Boolean).join(' · ')}
                            </span>
                          </td>
                          <td className="min-w-[14rem] max-w-md">
                            <p className="text-[12px] leading-snug text-ink">{l.message}</p>
                            <p className="font-mono text-[9.5px] text-muted">
                              <span className={cn('font-bold', TYPE_TONE[l.type] ?? 'text-info')}>{l.type}</span>
                              {' · IP '}
                              {formatIpAddress(l.target)}
                            </p>
                          </td>
                          <td className="text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setInspect(l)}
                                title="Abrir el detalle técnico completo"
                                className="inline-flex items-center gap-1 rounded-md border border-accent/50 bg-accent/10 px-2 py-1 font-mono text-[10px] font-semibold text-accent transition-all duration-300 hover:bg-accent/20"
                              >
                                <Eye className="h-3 w-3" /> Ver traza
                              </button>
                              <button
                                type="button"
                                onClick={() => emitReceipt(l)}
                                title="Emitir comprobante de auditoría"
                                className="inline-flex items-center rounded-md border border-line/60 px-1.5 py-1 text-muted transition-all duration-300 hover:border-accent/70 hover:text-accent"
                              >
                                <QrCode className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </motion.tr>
                      )
                    })}
                  </AnimatePresence>
                </tbody>
              </table>
              {filtered.length === 0 && (
                <p className="p-8 text-center text-[12px] text-muted">
                  Ningun evento coincide con los filtros actuales.
                </p>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-line/40 px-3 py-2 font-mono text-[10px] text-muted">
              <span>{filtered.length} de {logs.length} eventos</span>
              <span>reloj de sesion · {tick}s</span>
            </div>
          </div>

          {/* Comprobantes y tokens */}
          <div className="space-y-4">
            <div className="ls-card p-4">
              <SectionTitle
                icon={QrCode}
                title="Tear Ticket · comprobantes"
                subtitle="Rasure la linea de perforacion para validar el sello"
                actions={
                  <button
                    type="button"
                    onClick={() => {
                      const r = issueReceipt({
                        title: 'Certificado de integridad',
                        subject: `Cierre de bitacora · ${logs.length} eventos sellados`,
                      })
                      toast.info('Comprobante emitido', r.id)
                    }}
                    className="ls-btn-ghost text-[11px]"
                  >
                    <RefreshCcw className="h-3.5 w-3.5" /> Emitir
                  </button>
                }
              />
              <div className="space-y-3">
                {receipts.slice(0, 4).map((r) => (
                  <TearTicket
                    key={r.id}
                    serial={r.serial}
                    title={r.title}
                    subject={r.subject}
                    hash={r.hash}
                    signer={r.signer}
                    issuedAt={r.issuedAt}
                    status={r.status}
                    onTear={() => {
                      tearReceipt(r.id)
                      toast.pastel('Comprobante validado', `${r.id} · sello consumido, uso unico`)
                    }}
                  />
                ))}
              </div>
            </div>

            {canTokens && <div className="ls-card p-4">
              <SectionTitle
                icon={ShieldCheck}
                title="Tokens de desbloqueo"
                subtitle="Código temporal válido por 15 minutos y de uso único"
                actions={
                  canTokens ? (
                    <button
                      type="button"
                      onClick={() => {
                        const target = logs.find((l) => l.type === 'AUTH_LOCKED' || l.type === 'LOGIN_LOCKED')?.actor
                        if (!target) {
                          toast.info('Sin cuentas bloqueadas', 'No hay bloqueos recientes que requieran token')
                          return
                        }
                        const tk = issueResetToken(target)
                        toast.info('Token emitido', `${tk.id} para ${tk.userId} · válido 15 minutos`)
                      }}
                      className="ls-btn-ghost text-[11px]"
                    >
                      <RefreshCcw className="h-3.5 w-3.5" /> Emitir
                    </button>
                  ) : (
                    <Badge tone="danger">ACCOUNT_UNLOCK denegado</Badge>
                  )
                }
              />
              {tokens.length === 0 ? (
                <p className="text-[12px] text-muted">Sin tokens emitidos en esta sesion.</p>
              ) : (
                <div className="space-y-3">
                  {tokens.slice(0, 3).map((t) => (
                    <TearTicket
                      key={t.id}
                      kind="token"
                      serial={t.id}
                      title="Token temporal"
                      subject={`Desbloqueo de clave para ${t.userId} · uso unico · valido 15 minutos`}
                      hash={`${Math.abs(t.userId.length * 977)}f2a91c4d`}
                      signer="LegalShield Auth"
                      issuedAt={t.issuedAt}
                      status={t.status === 'consumido' ? 'validado' : 'disponible'}
                      onTear={() => {
                        tearToken(t.id)
                        toast.info('Token consumido', `${t.id} invalidado tras el uso`)
                      }}
                    />
                  ))}
                </div>
              )}
              {activeTokens.length > 0 && (
                <p className="mt-3 font-mono text-[10px] text-muted">
                  <span className="text-accent">{activeTokens.length}</span> token(s) activos · rotacion
                  recomendada cada 15 min
                </p>
              )}
            </div>}
          </div>
        </div>
      </div>

      {/* Traza forense: detalle técnico completo del evento */}
      <AnimatePresence>
        {inspect && (
          <motion.div
            key="audit-inspect"
            className="fixed inset-0 z-40"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
          >
            <div
              className="absolute inset-0 bg-bgdeep/70 backdrop-blur-sm"
              onClick={() => setInspect(null)}
              aria-hidden="true"
            />
            <motion.aside
              role="dialog"
              aria-modal="true"
              aria-label={`Detalle técnico del evento ${inspect.id}`}
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] }}
              className="absolute inset-y-0 right-0 flex w-full max-w-lg flex-col border-l border-line/60 bg-surface shadow-2xl"
            >
              <div className="flex items-start justify-between gap-3 border-b border-line/40 p-4">
                <div className="min-w-0">
                  <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">
                    Traza técnica · {inspect.id}
                  </p>
                  <h3 className="ls-heading truncate text-base">{inspect.type}</h3>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Badge tone={(SEVERITY[inspect.severity] ?? SEVERITY.info).tone}>
                      {inspect.severity}
                    </Badge>
                    <Badge tone={inspect.stream === 'activity' ? 'info' : 'accent'}>
                      {inspect.stream === 'activity' ? 'Actividad' : 'Seguridad'}
                    </Badge>
                    {DENIAL_TYPES.has(inspect.type) && <Badge tone="danger">Denegación</Badge>}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInspect(null)}
                  className="ls-btn-ghost -mr-2 -mt-2 shrink-0 px-2 py-2"
                  aria-label="Cerrar detalle"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 space-y-5 overflow-y-auto p-4">
                <p className="rounded-lg border border-line/40 bg-surface2/30 p-3 text-[12.5px] leading-relaxed text-ink">
                  {inspect.message}
                </p>

                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 font-mono text-[11px]">
                  <dt className="text-muted">Fecha y hora</dt>
                  <dd className="text-ink">
                    {formatDateTime(inspect.ts).full}{' '}
                    <span className="text-muted">({timezone})</span>
                  </dd>
                  <dt className="text-muted">Actor</dt>
                  <dd className="text-ink">{inspect.actor}</dd>
                  <dt className="text-muted">User ID</dt>
                  <dd className="break-all text-ink">{inspect.actorCode ?? 'Sin sesión'}</dd>
                  <dt className="text-muted">Rol</dt>
                  <dd className="text-ink">{inspect.actorRole ?? '—'}</dd>
                  <dt className="text-muted">IP / Origen</dt>
                  <dd className="break-all text-ink">{formatIpAddress(inspect.target)}</dd>
                  <dt className="text-muted">Evento</dt>
                  <dd className={cn('font-bold', TYPE_TONE[inspect.type] ?? 'text-info')}>
                    {inspect.type}
                  </dd>
                  <dt className="text-muted">Marca</dt>
                  <dd className="text-ink">{inspect.id}</dd>
                </dl>

                <div>
                  <p className="ls-label">Detalle técnico</p>
                  <pre className="max-h-72 overflow-auto rounded-lg border border-line/50 bg-bgdeep/60 p-3 font-mono text-[10px] leading-relaxed text-muted">
                    {prettyDetails(inspect.details)}
                  </pre>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-line/40 p-4">
                <button
                  type="button"
                  onClick={() => emitReceipt(inspect)}
                  className="ls-btn-primary text-xs"
                >
                  <QrCode className="h-3.5 w-3.5" /> Emitir comprobante
                </button>
                <button
                  type="button"
                  onClick={() => copyValue(inspect.id, 'ID de marca')}
                  className="ls-btn-secondary text-xs"
                >
                  <Copy className="h-3.5 w-3.5" /> Copiar ID
                </button>
              </div>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
