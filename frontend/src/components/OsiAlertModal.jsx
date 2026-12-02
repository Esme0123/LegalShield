import { motion } from 'framer-motion'
import { ArrowRight, BellRing, IdCard, ShieldCheck, UserCheck, X } from 'lucide-react'
import { Badge } from '@/components/ui/primitives'

const displayName = (user) => {
  const full = [user.firstName, user.lastName].filter(Boolean).join(' ').trim()
  return full || user.username || user.userCode
}

/**
 * Alerta de seguridad del OSI: aparece al cargar el Dashboard cuando existen
 * auto-registros con el rol de minimo privilegio pendientes de asignacion.
 */
export default function OsiAlertModal({ users = [], onAssign, onLater }) {
  if (!users.length) return null

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[85] grid place-items-center bg-navy/80 p-4 backdrop-blur-md"
      role="alertdialog"
      aria-labelledby="osi-alert-title"
      aria-describedby="osi-alert-desc"
    >
      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -12, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 240, damping: 24 }}
        className="ls-card relative w-full max-w-lg overflow-hidden p-5 sm:p-6"
      >
        <div className="absolute inset-x-0 top-0 h-1.5 bg-accent" />

        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-accent/50 bg-accent/15 text-accent">
              <BellRing className="h-5 w-5" />
            </span>
            <div>
              <h2 id="osi-alert-title" className="font-display text-lg font-bold text-ink">
                🔔 Nuevo(s) usuario(s) registrado(s)
              </h2>
              <p id="osi-alert-desc" className="mt-0.5 text-[11.5px] text-muted">
                Cuentas auto-registradas pendientes de asignacion de rol definitivo.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onLater}
            className="rounded-lg p-1.5 text-muted transition hover:bg-surface2/60 hover:text-ink"
            aria-label="Cerrar alerta"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[45vh] space-y-2 overflow-y-auto pr-1">
          {users.map((user) => (
            <div key={user.id} className="rounded-xl border border-line/40 bg-surface2/25 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12.5px] font-semibold text-ink">{displayName(user)}</p>
                <Badge tone="ice">
                  <ShieldCheck className="h-3 w-3" /> Cliente
                </Badge>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10.5px] text-muted">
                <span className="inline-flex items-center gap-1">
                  <IdCard className="h-3 w-3" /> {user.username}
                </span>
                <span>{user.userCode}</span>
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-muted">
                Tiene asignado el rol de minimo privilegio (<strong className="text-ink">Cliente</strong>)
                hasta que usted le asigne su rol definitivo.
              </p>
            </div>
          ))}
        </div>

        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={onLater} className="ls-btn-ghost text-xs">
            Revisar más tarde
          </button>
          <button type="button" onClick={onAssign} className="ls-btn-primary text-xs" autoFocus>
            <UserCheck className="h-3.5 w-3.5" /> Ir a asignar rol
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}
