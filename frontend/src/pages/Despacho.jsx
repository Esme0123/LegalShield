import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import {
  BadgeCheck,
  Building2,
  Clock,
  Database,
  Fingerprint,
  Globe2,
  Lock,
  Mail,
  MapPin,
  RefreshCcw,
  Server,
  ShieldCheck,
  UserCheck,
} from 'lucide-react'
import AeroShards from '@/components/reactbits/AeroShards'
import { Badge, SectionTitle } from '@/components/ui/primitives'
import { healthCheck } from '@/lib/apiClient'
import { APP_TIMEZONE, formatDateTime, timeZoneLabel } from '@/lib/format'
import { cn } from '@/lib/cn'

/** Politicas efectivas del backend (passwordPolicy.js / authController.js). */
const POLICIES = [
  {
    id: 'longitud',
    icon: Lock,
    title: 'Longitud mínima de clave',
    value: '12 caracteres',
    detail: 'Mayúscula, minúscula, dígito y símbolo obligatorios; sin secuencias triviales.',
  },
  {
    id: 'caducidad',
    icon: Clock,
    title: 'Caducidad de credenciales',
    value: '90 días',
    detail: 'Cambio forzado al vencer; historial de las últimas 5 claves para impedir reutilización.',
  },
  {
    id: 'bloqueo',
    icon: Fingerprint,
    title: 'Bloqueo por intentos fallidos',
    value: '3.er intento',
    detail: 'La cuenta se bloquea y solo el OSI puede desbloquearla con token de un solo uso.',
  },
  {
    id: 'cifrado',
    icon: ShieldCheck,
    title: 'Cifrado en tránsito y reposo',
    value: 'bcrypt · TLS',
    detail: 'Claves con hash bcrypt y canal HTTPS/TLS; los tokens de acceso viven solo en memoria.',
  },
  {
    id: 'norma',
    icon: BadgeCheck,
    title: 'Marco de cumplimiento',
    value: 'ISO/IEC 27001',
    detail: 'Trazabilidad inmutable con triggers en security_logs y evaluación continua de riesgos.',
  },
]

const GOVERNANCE = [
  {
    name: 'esmeralda.medina',
    code: 'LEG-2026-0551',
    role: 'Oficial de Seguridad de la Información (OSI)',
    detail: 'Custodia identidades, accesos y bitácoras. Único rol con ABM y lectura forense completa.',
    icon: ShieldCheck,
    tone: 'accent',
    mail: 'esmeralda.medina@legalshield.bo',
  },
  {
    name: 'mariana.solis',
    code: 'LEG-2026-0001',
    role: 'Dirección Jurídica',
    detail: 'Supervisión del despacho, expedientes y estrategia procesal con alcance global.',
    icon: UserCheck,
    tone: 'info',
    mail: 'mariana.solis@legalshield.bo',
  },
]

const STATUS_VIEW = {
  ok: { label: 'En línea', tone: 'pastel', dot: 'bg-ok', text: 'text-ok' },
  degraded: { label: 'Degradado', tone: 'accent', dot: 'bg-accent', text: 'text-accent' },
  offline: { label: 'Sin conexión', tone: 'danger', dot: 'bg-danger', text: 'text-danger' },
}

/** Duracion legible de uptime del proceso Node. */
function formatUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (days) return `${days}d ${hours}h`
  if (hours) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

export default function Despacho() {
  const [health, setHealth] = useState({
    online: false,
    status: 'offline',
    database: 'unknown',
    uptime: 0,
    env: null,
  })
  const [checking, setChecking] = useState(true)
  const [checkedAt, setCheckedAt] = useState(null)

  const ping = useCallback(async () => {
    setChecking(true)
    const data = await healthCheck()
    setHealth(data)
    setCheckedAt(new Date().toISOString())
    setChecking(false)
  }, [])

  useEffect(() => {
    ping()
    const timer = setInterval(ping, 45000)
    return () => clearInterval(timer)
  }, [ping])

  const status = STATUS_VIEW[health.status] ?? STATUS_VIEW.offline
  const lastCheck = checkedAt ? formatDateTime(checkedAt) : null

  return (
    <div className="space-y-6">
      {/* Sede */}
      <section className="relative overflow-hidden rounded-2xl border border-line/60 bg-surface/60 p-5 shadow-card backdrop-blur-md sm:p-7">
        <AeroShards density={0.00014} className="opacity-60" />
        <div className="ls-grid-overlay" />
        <div className="relative space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <Badge tone="accent" className="mb-2">
                Sede institucional
              </Badge>
              <h2 className="font-display text-2xl font-bold leading-tight tracking-tight text-balance sm:text-3xl">
                LegalShield · Firma Jurídica &amp; Cumplimiento
              </h2>
              <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-muted">
                Información institucional del despacho: sede, gobernanza de seguridad y políticas
                activas que rigen la operación.
              </p>
            </div>

            <button
              type="button"
              onClick={ping}
              disabled={checking}
              className="ls-btn-secondary text-xs"
            >
              <RefreshCcw className={cn('h-3.5 w-3.5', checking && 'animate-spin')} />
              {checking ? 'Comprobando…' : 'Verificar servidor'}
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-line/50 bg-bg/40 p-3.5">
              <p className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.16em] text-muted">
                <MapPin className="h-3 w-3" /> Jurisdicción
              </p>
              <p className="mt-1 text-[13px] font-semibold">Bolivia · La Paz</p>
              <p className="mt-0.5 text-[11px] text-muted">Fuero ordinario y constitucional</p>
            </div>

            <div className="rounded-xl border border-line/50 bg-bg/40 p-3.5">
              <p className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.16em] text-muted">
                <Clock className="h-3 w-3" /> Horario operativo
              </p>
              <p className="mt-1 text-[13px] font-semibold">Lun–Vie · 08:30–18:30</p>
              <p className="mt-0.5 text-[11px] text-muted">{timeZoneLabel()} · {APP_TIMEZONE}</p>
            </div>

            <div className="rounded-xl border border-line/50 bg-bg/40 p-3.5">
              <p className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.16em] text-muted">
                <Globe2 className="h-3 w-3" /> Canal de atención
              </p>
              <p className="mt-1 truncate text-[13px] font-semibold">mesa@legalshield.bo</p>
              <p className="mt-0.5 text-[11px] text-muted">Respuesta en horario hábil</p>
            </div>

            <div className="rounded-xl border border-line/50 bg-bg/40 p-3.5">
              <p className="flex items-center gap-1.5 font-mono text-[9.5px] uppercase tracking-[0.16em] text-muted">
                <Server className="h-3 w-3" /> Servidor
              </p>
              <p className={cn('mt-1 flex items-center gap-1.5 text-[13px] font-semibold', status.text)}>
                <span className={cn('h-2 w-2 rounded-full', status.dot)} />
                {checking && !checkedAt ? 'Comprobando…' : status.label}
              </p>
              <p className="mt-0.5 font-mono text-[10.5px] text-muted">
                /health · BD {health.database === 'up' ? 'operativa' : health.database}
                {health.uptime ? ` · ${formatUptime(health.uptime)}` : ''}
              </p>
            </div>
          </div>

          <p className="font-mono text-[10px] text-muted">
            {lastCheck
              ? `Última comprobación: ${lastCheck.full} (${timeZoneLabel()})`
              : 'Sin comprobación todavía'}
            {health.env ? ` · entorno ${health.env}` : ''}
          </p>
        </div>
      </section>

      {/* Gobernanza */}
      <section>
        <SectionTitle
          icon={Building2}
          title="Directorio de gobernanza"
          subtitle="Responsables de seguridad de la información y dirección jurídica"
        />
        <div className="grid gap-4 md:grid-cols-2">
          {GOVERNANCE.map((person, index) => {
            const Icon = person.icon
            return (
              <motion.article
                key={person.code}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, delay: index * 0.06 }}
                className="ls-card p-4"
              >
                <div className="flex items-start gap-3">
                  <span
                    className={cn(
                      'grid h-11 w-11 shrink-0 place-items-center rounded-xl border',
                      person.tone === 'accent'
                        ? 'border-accent/40 bg-accent/10 text-accent'
                        : 'border-info/40 bg-info/10 text-info',
                    )}
                  >
                    <Icon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-[12px] font-bold text-ink">{person.name}</p>
                    <p className="font-mono text-[10px] text-muted">{person.code}</p>
                    <p className="mt-1 text-[12px] font-medium">{person.role}</p>
                  </div>
                </div>
                <p className="mt-3 text-[12px] leading-relaxed text-muted">{person.detail}</p>
                <a
                  href={`mailto:${person.mail}`}
                  className="mt-3 inline-flex items-center gap-1.5 font-mono text-[10.5px] text-muted transition hover:text-accent"
                >
                  <Mail className="h-3 w-3" /> {person.mail}
                </a>
              </motion.article>
            )
          })}
        </div>
      </section>

      {/* Politicas */}
      <section>
        <SectionTitle
          icon={ShieldCheck}
          title="Políticas de seguridad activas"
          subtitle="Controles vigentes configurados en el sistema"
          actions={
            <Link to="/audit" className="ls-btn-ghost text-xs">
              Ver bitácora <Database className="h-3.5 w-3.5" />
            </Link>
          }
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {POLICIES.map((policy) => {
            const Icon = policy.icon
            return (
              <div key={policy.id} className="ls-card flex h-full flex-col gap-2 p-4">
                <div className="flex items-start justify-between gap-2">
                  <span className="grid h-9 w-9 place-items-center rounded-lg border border-line/50 bg-surface2/40 text-accent">
                    <Icon className="h-4 w-4" />
                  </span>
                  <Badge tone="pastel">{policy.value}</Badge>
                </div>
                <p className="text-[12.5px] font-semibold">{policy.title}</p>
                <p className="text-[11.5px] leading-relaxed text-muted">{policy.detail}</p>
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}
