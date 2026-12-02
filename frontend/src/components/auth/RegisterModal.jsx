import { useState } from 'react'
import { motion } from 'framer-motion'
import {
  CheckCircle2,
  IdCard,
  KeyRound,
  Mail,
  ShieldCheck,
  User,
  UserPlus,
  X,
} from 'lucide-react'
import PasswordInput from '@/components/ui/PasswordInput'
import PasswordStrength from '@/components/auth/PasswordStrength'
import { Badge } from '@/components/ui/primitives'
import { useAppStore } from '@/store/useAppStore'
import { cn } from '@/lib/cn'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i

/** Misma politica 9.3 que valida el backend: 12 caracteres y 4 clases. */
function passwordPolicyOk(value = '') {
  return (
    value.length >= 12 &&
    /[A-Z]/.test(value) &&
    /[a-z]/.test(value) &&
    /\d/.test(value) &&
    /[^\w\s]/.test(value) &&
    !/(0123|1234|2345|3456|4567|abcd|qwer|asdf)/i.test(value) &&
    !/(.)\1{3,}/.test(value)
  )
}

export default function RegisterModal({ onClose }) {
  const registerAccount = useAppStore((s) => s.registerAccount)

  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    password: '',
    confirmPassword: '',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState(null)

  const set = (key) => (e) => {
    setForm((f) => ({ ...f, [key]: e.target.value }))
    setError('')
  }

  const emailOk = EMAIL_RE.test(form.email.trim())
  const namesOk = form.firstName.trim().length > 1 && form.lastName.trim().length > 1
  const policyOk = passwordPolicyOk(form.password)
  const matches = form.password.length > 0 && form.password === form.confirmPassword
  const canSubmit = namesOk && emailOk && policyOk && matches

  const submit = async (e) => {
    e.preventDefault()
    if (busy || !canSubmit) return

    setBusy(true)
    setError('')
    const result = await registerAccount({
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      email: form.email.trim(),
      password: form.password,
      confirmPassword: form.confirmPassword,
    })
    setBusy(false)

    if (!result.ok) {
      setError(result.reason ?? 'No se pudo crear la cuenta')
      return
    }
    setCreated(result.user)
  }

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[80] grid place-items-center bg-navy/80 p-4 backdrop-blur-md"
      onClick={onClose}
    >
      <motion.div
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, y: 24, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -12, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 240, damping: 24 }}
        className="ls-card relative max-h-[92vh] w-full max-w-lg overflow-y-auto p-5 sm:p-6"
        role="dialog"
        aria-labelledby="register-title"
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h2 id="register-title" className="ls-heading flex items-center gap-2 text-lg">
              <UserPlus className="h-5 w-5 text-accent" /> Crear cuenta
            </h2>
            <p className="mt-0.5 text-[11.5px] text-muted">
              El rol y el User ID los asigna el sistema con el principio de minimo privilegio.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-muted transition hover:bg-surface2/60 hover:text-ink"
            aria-label="Cerrar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {created ? (
          <div className="space-y-4 text-center">
            <span className="mx-auto grid h-16 w-16 place-items-center rounded-2xl border border-ok/50 bg-ok/10 text-ok">
              <CheckCircle2 className="h-8 w-8" />
            </span>
            <div>
              <h3 className="font-display text-lg font-bold text-ink">Cuenta creada correctamente</h3>
              <p className="mt-1 text-[12.5px] leading-snug text-muted">
                Su User ID generado es:
              </p>
            </div>
            <div className="rounded-xl border border-accent/50 bg-accent/10 px-4 py-3">
              <p className="font-mono text-xl font-bold tracking-wide text-accent">{created.username}</p>
              <p className="mt-1 font-mono text-[11px] text-muted">{created.userCode}</p>
            </div>
            <div className="flex items-start gap-2 rounded-xl border border-warn/50 bg-warn/10 px-3.5 py-3 text-left text-[12px] leading-snug text-ink/85">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-warn" />
              Inicia con acceso basico (rol <strong>Cliente</strong>). El Oficial de Seguridad (OSI)
              revisara su cuenta y le asignara el rol definitivo.
            </div>
            <p className="text-[11.5px] text-muted">
              Ya puede iniciar sesion con su User ID y la contrasena que definio.
            </p>
            <button type="button" onClick={onClose} className="ls-btn-primary w-full justify-center text-xs" autoFocus>
              Entendido
            </button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="ls-label">
                  <User className="mr-1 inline h-3 w-3" /> Nombre
                </span>
                <input
                  value={form.firstName}
                  onChange={set('firstName')}
                  className="ls-input"
                  placeholder="Ej. Juan Carlos"
                  autoComplete="given-name"
                  autoFocus
                />
              </label>
              <label className="block">
                <span className="ls-label">
                  <User className="mr-1 inline h-3 w-3" /> Apellido
                </span>
                <input
                  value={form.lastName}
                  onChange={set('lastName')}
                  className="ls-input"
                  placeholder="Ej. Mamani"
                  autoComplete="family-name"
                />
              </label>
            </div>

            <label className="block">
              <span className="ls-label">
                <Mail className="mr-1 inline h-3 w-3" /> Correo electronico
              </span>
              <input
                type="email"
                value={form.email}
                onChange={set('email')}
                className={cn('ls-input', form.email && !emailOk && 'border-danger/70')}
                placeholder="nombre.apellido@correo.com"
                autoComplete="email"
              />
            </label>

            <div>
              <label className="ls-label" htmlFor="register-password">
                <KeyRound className="mr-1 inline h-3 w-3" /> Contrasena
              </label>
              <PasswordInput
                id="register-password"
                value={form.password}
                onChange={set('password')}
                autoComplete="new-password"
                placeholder="••••••••••••"
              />
              <PasswordStrength value={form.password} className="mt-3" />
            </div>

            <div>
              <label className="ls-label" htmlFor="register-confirm">
                <KeyRound className="mr-1 inline h-3 w-3" /> Confirmar contrasena
              </label>
              <PasswordInput
                id="register-confirm"
                value={form.confirmPassword}
                onChange={set('confirmPassword')}
                autoComplete="new-password"
                placeholder="••••••••••••"
                className={cn(form.confirmPassword && !matches && 'border-warn/70')}
              />
              {form.confirmPassword && !matches ? (
                <p className="mt-1.5 font-mono text-[10.5px] text-warn">
                  La confirmacion no coincide con la contrasena.
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line/40 bg-surface2/30 px-3 py-2">
              <Badge tone="accent">
                <IdCard className="h-3 w-3" /> User ID automatico
              </Badge>
              <span className="font-mono text-[10.5px] text-muted">nombre.apellido · codigo LEG-AAAA-NNNN</span>
            </div>

            {error ? (
              <p className="rounded-lg border border-danger/50 bg-danger/10 px-3 py-2 text-[11.5px] text-danger">
                {error}
              </p>
            ) : null}

            <button type="submit" disabled={busy || !canSubmit} className="ls-btn-primary w-full justify-center py-3 text-xs">
              {busy ? 'Creando cuenta…' : 'Crear cuenta con acceso basico'}
            </button>
          </form>
        )}
      </motion.div>
    </motion.div>
  )
}
