import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CalendarDays,
  Download,
  FileSpreadsheet,
  Grid3x3,
  ListChecks,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react'
import { Badge, EmptyState, Progress, SectionTitle } from '@/components/ui/primitives'
import { useAppStore } from '@/store/useAppStore'
import { toast } from '@/store/toastStore'
import { risksApi, usersApi } from '@/lib/apiClient'
import { exportCsv, exportRiskPdf } from '@/lib/exporters'
import { cn } from '@/lib/cn'

const LEVELS = ['BAJO', 'MEDIO', 'ALTO', 'CRÍTICO']

const LEVEL_META = {
  BAJO: { tone: 'pastel', cell: 'bg-ok/20 border-ok/60', text: 'text-ok' },
  MEDIO: { tone: 'info', cell: 'bg-accent/20 border-accent/60', text: 'text-accent' },
  ALTO: { tone: 'accent', cell: 'bg-indigo/30 border-indigo/70', text: 'text-cream' },
  'CRÍTICO': { tone: 'danger', cell: 'bg-danger/25 border-danger/70', text: 'text-danger' },
}

const STATUS_META = {
  IDENTIFICADO: { label: 'Identificado', tone: 'info' },
  EN_MITIGACION: { label: 'En mitigación', tone: 'warn' },
  MITIGADO: { label: 'Mitigado', tone: 'pastel' },
  ACEPTADO: { label: 'Aceptado', tone: 'neutral' },
}

const STATUS_OPTIONS = Object.entries(STATUS_META).map(([value, meta]) => ({ value, ...meta }))

function levelFor(score) {
  if (score <= 4) return 'BAJO'
  if (score <= 9) return 'MEDIO'
  if (score <= 16) return 'ALTO'
  return 'CRÍTICO'
}

function isoDate(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function todayPlus(days = 30) {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return isoDate(date)
}

function emptyForm() {
  return {
    assetName: '',
    eventDescription: '',
    probability: 3,
    impact: 3,
    consequences: '',
    actionPlan: '',
    targetDate: todayPlus(),
    responsibleUserId: '',
    status: 'IDENTIFICADO',
  }
}

function showDate(value) {
  if (!value) return '—'
  const [year, month, day] = String(value).slice(0, 10).split('-')
  return year && month && day ? `${day}/${month}/${year}` : value
}

function SummaryCard({ label, value, tone = 'accent', hint }) {
  const tones = {
    accent: 'text-accent border-accent/40 bg-accent/10',
    danger: 'text-danger border-danger/40 bg-danger/10',
    warn: 'text-warn border-warn/40 bg-gold/20',
    info: 'text-info border-info/40 bg-info/10',
  }
  return (
    <div className="ls-panel flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-muted">{label}</p>
        <p className="font-display text-2xl font-bold tabular-nums text-ink">{value}</p>
        {hint ? <p className="text-[10.5px] text-muted">{hint}</p> : null}
      </div>
      <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full border', tones[tone])} />
    </div>
  )
}

export default function RiskAnalysis() {
  const session = useAppStore((s) => s.session)

  const [risks, setRisks] = useState([])
  const [people, setPeople] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [form, setForm] = useState(emptyForm)
  const [editingId, setEditingId] = useState(null)
  const [busy, setBusy] = useState(false)
  const [statusBusy, setStatusBusy] = useState(null)
  const [selectedId, setSelectedId] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await risksApi.list()
      setRisks(Array.isArray(data?.risks) ? data.risks : [])
    } catch (err) {
      setError(err?.message ?? 'No se pudo cargar el análisis de riesgos')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    let active = true
    usersApi
      .list({ limit: 200 })
      .then((data) => {
        if (active) setPeople(Array.isArray(data?.users) ? data.users : [])
      })
      .catch(() => {
        /* sin lista de usuarios: el responsable queda opcional */
      })
    return () => {
      active = false
    }
  }, [])

  const summary = useMemo(() => {
    return risks.reduce(
      (acc, risk) => {
        acc.total += 1
        if (risk.riskLevel === 'CRÍTICO') acc.critical += 1
        if (risk.status === 'EN_MITIGACION') acc.mitigation += 1
        if (!risk.responsibleUserId) acc.unassigned += 1
        return acc
      },
      { total: 0, critical: 0, mitigation: 0, unassigned: 0 },
    )
  }, [risks])

  const liveScore = Number(form.probability) * Number(form.impact)
  const liveLevel = levelFor(liveScore)
  const liveMeta = LEVEL_META[liveLevel]

  const setField = (key) => (event) => {
    setForm((prev) => ({ ...prev, [key]: event.target.value }))
  }

  const resetForm = () => {
    setEditingId(null)
    setForm(emptyForm())
  }

  const startEdit = (risk) => {
    setEditingId(risk.id)
    setSelectedId(risk.id)
    setForm({
      assetName: risk.assetName ?? '',
      eventDescription: risk.eventDescription ?? '',
      probability: risk.probability ?? 3,
      impact: risk.impact ?? 3,
      consequences: risk.consequences ?? '',
      actionPlan: risk.actionPlan ?? '',
      targetDate: risk.targetDate ?? todayPlus(),
      responsibleUserId: risk.responsibleUserId ? String(risk.responsibleUserId) : '',
      status: risk.status ?? 'IDENTIFICADO',
    })
    document.getElementById('risk-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  const chooseCell = (probability, impact) => {
    setForm((prev) => ({ ...prev, probability, impact }))
    document.getElementById('risk-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    const payload = {
      assetName: form.assetName.trim(),
      eventDescription: form.eventDescription.trim(),
      probability: Number(form.probability),
      impact: Number(form.impact),
      consequences: form.consequences.trim(),
      actionPlan: form.actionPlan.trim(),
      targetDate: form.targetDate,
      responsibleUserId: form.responsibleUserId ? Number(form.responsibleUserId) : null,
      status: form.status,
    }
    try {
      if (editingId) {
        const data = await risksApi.update(editingId, payload)
        toast.mint('Riesgo actualizado', `${data.risk.riskCode} · ${data.risk.riskLevel}`)
      } else {
        const data = await risksApi.create(payload)
        toast.mint('Riesgo registrado', `${data.risk.riskCode} · ${data.risk.riskLevel}`)
      }
      resetForm()
      await load()
    } catch (err) {
      toast.danger('Operación rechazada', err?.message ?? 'No se pudo guardar el riesgo')
    } finally {
      setBusy(false)
    }
  }

  const changeStatus = async (risk, status) => {
    if (status === risk.status || statusBusy) return
    setStatusBusy(risk.id)
    try {
      const data = await risksApi.update(risk.id, { status })
      setRisks((prev) => prev.map((item) => (item.id === risk.id ? data.risk : item)))
      toast.mint('Estado actualizado', `${risk.riskCode} → ${STATUS_META[status]?.label ?? status}`)
    } catch (err) {
      toast.danger('No se pudo cambiar el estado', err?.message ?? 'Permiso insuficiente o fallo de API')
    } finally {
      setStatusBusy(null)
    }
  }

  const remove = async (risk) => {
    if (!window.confirm(`¿Eliminar el riesgo ${risk.riskCode}? Esta acción no se puede deshacer.`)) return
    try {
      await risksApi.remove(risk.id)
      toast.pastel('Riesgo eliminado', risk.riskCode)
      if (editingId === risk.id) resetForm()
      await load()
    } catch (err) {
      toast.danger('No se pudo eliminar', err?.message ?? 'Permiso insuficiente o fallo de API')
    }
  }

  const handleCsv = () => {
    const headers = [
      'Código',
      'Activo',
      'Evento',
      'Probabilidad',
      'Impacto',
      'Puntaje',
      'Nivel',
      'Consecuencias',
      'Plan de acción',
      'Fecha compromiso',
      'Responsable',
      'Estado',
    ]
    const rows = risks.map((risk) => [
      risk.riskCode,
      risk.assetName,
      risk.eventDescription,
      risk.probability,
      risk.impact,
      risk.riskScore,
      risk.riskLevel,
      risk.consequences,
      risk.actionPlan,
      risk.targetDate,
      risk.responsibleName ? `${risk.responsibleName} (${risk.responsibleUserCode})` : 'Sin asignar',
      STATUS_META[risk.status]?.label ?? risk.status,
    ])
    exportCsv(`analisis-riesgos-${isoDate(new Date())}.csv`, headers, rows)
  }

  const handlePdf = async () => {
    try {
      await exportRiskPdf({
        rows: risks,
        generatedBy: session?.name ? `${session.name} (${session.userId})` : 'Usuario LegalShield',
      })
    } catch (err) {
      toast.danger('No se pudo generar el PDF', err?.message ?? 'Intente nuevamente')
    }
  }

  return (
    <div className="space-y-6">
      <SectionTitle
        icon={ShieldAlert}
        title="Análisis de Riesgos"
        subtitle="SIS-321 · Punto 15 · evaluación P × I, tratamiento y responsables con trazabilidad en la bitácora"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={load} className="ls-btn-ghost text-[11px]" disabled={loading}>
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} /> Actualizar
            </button>
            <button type="button" onClick={handleCsv} className="ls-btn-secondary text-[11px]" disabled={!risks.length}>
              <FileSpreadsheet className="h-3.5 w-3.5" /> Excel
            </button>
            <button type="button" onClick={handlePdf} className="ls-btn-primary text-[11px]" disabled={!risks.length}>
              <Download className="h-3.5 w-3.5" /> PDF
            </button>
          </div>
        }
      />

      {error ? (
        <div className="rounded-xl border border-danger/50 bg-danger/10 px-4 py-3 text-[12px] text-danger">
          {error}
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard label="Riesgos registrados" value={summary.total} hint="Matriz completa" />
        <SummaryCard label="Nivel crítico" value={summary.critical} tone="danger" hint="Puntaje 17-25" />
        <SummaryCard label="En mitigación" value={summary.mitigation} tone="warn" hint="Plan en ejecución" />
        <SummaryCard label="Sin responsable" value={summary.unassigned} tone="info" hint="Asignar seguimiento" />
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.05fr_1fr]">
        <section id="risk-form" className="ls-card p-6">
          <SectionTitle
            icon={editingId ? Pencil : Plus}
            title={editingId ? 'Editar riesgo' : 'Registrar riesgo'}
            subtitle="El puntaje y el nivel se calculan en el servidor a partir de probabilidad × impacto"
            actions={
              editingId ? (
                <button type="button" onClick={resetForm} className="ls-btn-ghost text-[11px]">
                  <X className="h-3.5 w-3.5" /> Cancelar edición
                </button>
              ) : null
            }
          />

          <form onSubmit={submit} className="space-y-3">
            <div>
              <label className="ls-label" htmlFor="risk-asset">Activo de información</label>
              <input
                id="risk-asset"
                value={form.assetName}
                onChange={setField('assetName')}
                maxLength={160}
                required
                className="ls-input"
                placeholder="Ej. Base de datos de plazos procesales"
              />
            </div>

            <div>
              <label className="ls-label" htmlFor="risk-event">Evento de riesgo</label>
              <textarea
                id="risk-event"
                value={form.eventDescription}
                onChange={setField('eventDescription')}
                rows={2}
                required
                className="ls-input resize-none"
                placeholder="Qué podría ocurrir y por qué"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="ls-label" htmlFor="risk-probability">Probabilidad (1-5)</label>
                <select
                  id="risk-probability"
                  value={form.probability}
                  onChange={setField('probability')}
                  className="ls-input"
                >
                  {[1, 2, 3, 4, 5].map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="ls-label" htmlFor="risk-impact">Impacto (1-5)</label>
                <select
                  id="risk-impact"
                  value={form.impact}
                  onChange={setField('impact')}
                  className="ls-input"
                >
                  {[1, 2, 3, 4, 5].map((value) => (
                    <option key={value} value={value}>{value}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="rounded-xl border border-line/50 bg-surface2/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted">Evaluación</p>
                <div className="flex items-center gap-1.5">
                  <Badge tone="info">P{form.probability}</Badge>
                  <Badge tone="info">I{form.impact}</Badge>
                  <Badge tone={liveMeta.tone}>{liveLevel}</Badge>
                </div>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className={cn('font-display text-2xl font-bold tabular-nums', liveMeta.text)}>{liveScore}</span>
                <span className="font-mono text-[10px] text-muted">/ 25</span>
              </div>
              <Progress
                value={liveScore}
                max={25}
                tone={liveLevel === 'BAJO' ? 'pastel' : liveLevel === 'MEDIO' ? 'info' : 'accent'}
                className="mt-2"
              />
            </div>

            <div>
              <label className="ls-label" htmlFor="risk-consequences">Consecuencias</label>
              <textarea
                id="risk-consequences"
                value={form.consequences}
                onChange={setField('consequences')}
                rows={2}
                required
                className="ls-input resize-none"
                placeholder="Impacto jurídico, económico o reputacional"
              />
            </div>

            <div>
              <label className="ls-label" htmlFor="risk-action">Plan de acción</label>
              <textarea
                id="risk-action"
                value={form.actionPlan}
                onChange={setField('actionPlan')}
                rows={2}
                required
                className="ls-input resize-none"
                placeholder="Controles para reducir probabilidad o impacto"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="ls-label" htmlFor="risk-target">
                  <CalendarDays className="mr-1 inline h-3 w-3" /> Fecha compromiso
                </label>
                <input
                  id="risk-target"
                  type="date"
                  value={form.targetDate}
                  onChange={setField('targetDate')}
                  required
                  className="ls-input"
                />
              </div>
              <div>
                <label className="ls-label" htmlFor="risk-responsible">Responsable</label>
                <select
                  id="risk-responsible"
                  value={form.responsibleUserId}
                  onChange={setField('responsibleUserId')}
                  className="ls-input"
                >
                  <option value="">Sin asignar</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.username ?? person.name} ({person.userCode})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="ls-label" htmlFor="risk-status">Estado</label>
              <select id="risk-status" value={form.status} onChange={setField('status')} className="ls-input">
                {STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>

            <button type="submit" disabled={busy} className="ls-btn-primary w-full text-[12px]">
              <Save className="h-4 w-4" />
              {busy ? 'Guardando…' : editingId ? 'Guardar cambios' : 'Registrar riesgo'}
            </button>
          </form>
        </section>

        <section className="ls-card p-6">
          <SectionTitle
            icon={Grid3x3}
            title="Mapa de calor 5 × 5"
            subtitle="Probabilidad × Impacto · clic en una celda para fijar la evaluación del formulario"
          />

          <div className="grid grid-cols-[auto_1fr] gap-2">
            <div className="flex flex-col justify-between py-6 pr-1 text-right font-mono text-[9.5px] text-muted">
              {[5, 4, 3, 2, 1].map((probability) => (
                <span key={probability}>P{probability}</span>
              ))}
            </div>

            <div className="space-y-1.5">
              {[5, 4, 3, 2, 1].map((probability) => (
                <div key={probability} className="flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((impact) => {
                    const score = probability * impact
                    const level = levelFor(score)
                    const meta = LEVEL_META[level]
                    const here = risks.filter((risk) => risk.probability === probability && risk.impact === impact)
                    const selected = here.some((risk) => risk.id === selectedId)
                    return (
                      <button
                        key={impact}
                        type="button"
                        onClick={() => chooseCell(probability, impact)}
                        title={`Probabilidad ${probability} × Impacto ${impact} = ${score} (${level})`}
                        className={cn(
                          'group relative h-12 flex-1 rounded-md border text-center transition-all duration-300 ease-shield hover:scale-[1.06] hover:shadow-glow',
                          meta.cell,
                          selected && 'ring-2 ring-accent ring-offset-1 ring-offset-bg',
                        )}
                      >
                        <span className={cn('font-mono text-[10px] font-bold', meta.text)}>{score}</span>
                        {here.length > 0 && (
                          <span className="absolute inset-x-0 bottom-0.5 truncate px-1 font-mono text-[8px] font-bold text-ink/80">
                            {here.map((risk) => risk.riskCode.split('-').pop()).join(' ')}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              ))}
              <div className="flex justify-between pt-1 font-mono text-[9.5px] text-muted">
                {[1, 2, 3, 4, 5].map((impact) => (
                  <span key={impact} className="flex-1 text-center">I{impact}</span>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            {LEVELS.map((level) => (
              <span key={level} className="flex items-center gap-1.5">
                <span className={cn('h-3 w-5 rounded border', LEVEL_META[level].cell)} />
                <span className="font-mono text-[10px] text-muted">{level}</span>
              </span>
            ))}
          </div>

          <div className="mt-4 space-y-1.5 border-t border-line/40 pt-3">
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted">Riesgos ubicados</p>
            {risks.length === 0 ? (
              <p className="text-[11.5px] text-muted">Aún no hay riesgos registrados.</p>
            ) : (
              risks.map((risk) => (
                <button
                  key={risk.id}
                  type="button"
                  onClick={() => setSelectedId(risk.id === selectedId ? null : risk.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors duration-300',
                    selectedId === risk.id ? 'bg-accent/12' : 'hover:bg-surface2/40',
                  )}
                >
                  <span className={cn('h-2 w-2 shrink-0 rounded-full border', LEVEL_META[risk.riskLevel]?.cell)} />
                  <span className="font-mono text-[10px] text-info">{risk.riskCode}</span>
                  <span className="min-w-0 flex-1 truncate text-[11.5px]">{risk.assetName}</span>
                  <span className="shrink-0 font-mono text-[10px] text-muted">{risk.riskScore}</span>
                </button>
              ))
            )}
          </div>
        </section>
      </div>

      <section className="ls-card p-6">
        <SectionTitle
          icon={ListChecks}
          title="Registro de riesgos"
          subtitle="Estado, responsable y fecha compromiso · cada cambio queda auditado"
        />

        {loading ? (
          <p className="py-8 text-center text-[12px] text-muted">Cargando riesgos…</p>
        ) : risks.length === 0 ? (
          <EmptyState
            icon={ShieldAlert}
            title="Sin riesgos registrados"
            description="Registre el primer riesgo con el formulario de arriba para poblar la matriz."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line/60 font-mono text-[9.5px] uppercase tracking-[0.14em] text-muted">
                  <th className="px-2 py-2">Código</th>
                  <th className="px-2 py-2">Activo / evento</th>
                  <th className="px-2 py-2 text-center">P × I</th>
                  <th className="px-2 py-2 text-center">Nivel</th>
                  <th className="px-2 py-2">Estado</th>
                  <th className="px-2 py-2">Responsable</th>
                  <th className="px-2 py-2">Compromiso</th>
                  <th className="px-2 py-2 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {risks.map((risk) => (
                  <tr
                    key={risk.id}
                    className={cn(
                      'border-b border-line/30 align-top transition-colors duration-300',
                      selectedId === risk.id ? 'bg-accent/8' : 'hover:bg-surface2/30',
                    )}
                  >
                    <td className="px-2 py-2.5 font-mono text-[10.5px] font-bold text-info">{risk.riskCode}</td>
                    <td className="max-w-[320px] px-2 py-2.5">
                      <p className="text-[12px] font-semibold text-ink">{risk.assetName}</p>
                      <p className="line-clamp-2 text-[11px] text-muted" title={risk.eventDescription}>
                        {risk.eventDescription}
                      </p>
                    </td>
                    <td className="px-2 py-2.5 text-center">
                      <span className="font-mono text-[10.5px] text-muted">P{risk.probability}·I{risk.impact}</span>
                      <p className={cn('font-display text-sm font-bold tabular-nums', LEVEL_META[risk.riskLevel]?.text)}>
                        {risk.riskScore}
                      </p>
                    </td>
                    <td className="px-2 py-2.5 text-center">
                      <Badge tone={LEVEL_META[risk.riskLevel]?.tone ?? 'neutral'}>{risk.riskLevel}</Badge>
                    </td>
                    <td className="px-2 py-2.5">
                      <select
                        value={risk.status}
                        onChange={(event) => changeStatus(risk, event.target.value)}
                        disabled={statusBusy === risk.id}
                        className="ls-input !w-auto min-w-[140px] !py-1 text-[11px]"
                        aria-label={`Estado del riesgo ${risk.riskCode}`}
                      >
                        {STATUS_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-2.5">
                      {risk.responsibleName ? (
                        <>
                          <p className="text-[11.5px] font-medium text-ink">{risk.responsibleName}</p>
                          <p className="font-mono text-[9.5px] text-muted">{risk.responsibleUserCode}</p>
                        </>
                      ) : (
                        <Badge tone="warn">Sin asignar</Badge>
                      )}
                    </td>
                    <td className="px-2 py-2.5 font-mono text-[10.5px] text-muted">{showDate(risk.targetDate)}</td>
                    <td className="px-2 py-2.5">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => startEdit(risk)}
                          className="rounded-md p-1.5 text-muted transition hover:bg-accent/15 hover:text-accent"
                          aria-label={`Editar ${risk.riskCode}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => remove(risk)}
                          className="rounded-md p-1.5 text-muted transition hover:bg-danger/15 hover:text-danger"
                          aria-label={`Eliminar ${risk.riskCode}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
