'use strict'

/**
 * Analisis de riesgos (SIS-321, Punto 15).
 *
 *   GET    /api/risks     -> RISK_ASSESS  lista con el responsable (JOIN users)
 *   POST   /api/risks     -> RISK_ASSESS  registra un evento de riesgo
 *   PUT    /api/risks/:id -> RISK_ASSESS  actualiza evaluacion / plan / estado
 *   DELETE /api/risks/:id -> RISK_ASSESS  elimina un registro
 *
 * El puntaje (probability * impact) y el nivel (BAJO/MEDIO/ALTO/CRÍTICO) se
 * calculan SIEMPRE en el servidor: el cliente no puede imponerlos. El codigo
 * RSK-AAAA-NNNN se emite con un lock consultivo para evitar colisiones.
 */

const { rows, one, query, withTransaction } = require('../config/db')
const { record } = require('../services/auditService')
const { badRequest, conflict, notFound, unprocessable } = require('../utils/errors')

const RISK_STATUSES = ['IDENTIFICADO', 'EN_MITIGACION', 'MITIGADO', 'ACEPTADO']
const RISK_LEVELS = ['BAJO', 'MEDIO', 'ALTO', 'CRÍTICO']

/** Puntaje -> nivel: 1-4 BAJO · 5-9 MEDIO · 10-16 ALTO · 17-25 CRÍTICO. */
function levelFor(score) {
  if (score <= 4) return 'BAJO'
  if (score <= 9) return 'MEDIO'
  if (score <= 16) return 'ALTO'
  return 'CRÍTICO'
}

/** Normaliza un nivel tecleado sin acento ("CRITICO") al valor canonico. */
function normalizeLevel(value) {
  const plain = String(value ?? '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
  return plain === 'CRITICO' ? 'CRÍTICO' : plain
}

const SELECT_RISK = `
  SELECT r.id, r.risk_code AS "riskCode", r.asset_name AS "assetName",
         r.event_description AS "eventDescription", r.probability, r.impact,
         r.risk_score AS "riskScore", r.risk_level AS "riskLevel",
         r.consequences, r.action_plan AS "actionPlan", r.target_date AS "targetDate",
         r.responsible_user_id AS "responsibleUserId", r.status,
         r.created_at AS "createdAt", r.updated_at AS "updatedAt",
         u.user_code AS "responsibleUserCode", u.username AS "responsibleName"
    FROM risk_assessments r
    LEFT JOIN users u ON u.id = r.responsible_user_id`

/** DATE de MySQL (Date local) -> "AAAA-MM-DD". */
function dateOnly(value) {
  if (!value) return null
  if (value instanceof Date) {
    const year = value.getFullYear()
    const month = String(value.getMonth() + 1).padStart(2, '0')
    const day = String(value.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }
  return String(value).slice(0, 10)
}

function toRisk(row) {
  if (!row) return null
  return {
    id: Number(row.id),
    riskCode: row.riskCode,
    assetName: row.assetName,
    eventDescription: row.eventDescription,
    probability: Number(row.probability),
    impact: Number(row.impact),
    riskScore: Number(row.riskScore),
    riskLevel: row.riskLevel,
    consequences: row.consequences,
    actionPlan: row.actionPlan,
    targetDate: dateOnly(row.targetDate),
    responsibleUserId: row.responsibleUserId === null ? null : Number(row.responsibleUserId),
    responsibleUserCode: row.responsibleUserCode ?? null,
    responsibleName: row.responsibleName ?? null,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** Primer alias presente en el cuerpo (acepta camelCase y snake_case). */
function pick(body, ...keys) {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(body, key)) return body[key]
  }
  return undefined
}

function parseId(req) {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) throw unprocessable('Identificador de riesgo invalido')
  return id
}

function parseScore(value, label) {
  const score = Number(value)
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    throw badRequest(`${label} debe ser un entero entre 1 y 5`)
  }
  return score
}

function requireText(value, label, maxLength) {
  const text = String(value ?? '').trim()
  if (!text) throw badRequest(`${label} es obligatorio`)
  if (maxLength && text.length > maxLength) throw badRequest(`${label} no puede superar ${maxLength} caracteres`)
  return text
}

function parseDateOnly(value) {
  const text = String(value ?? '').trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw badRequest('La fecha compromiso debe tener formato AAAA-MM-DD')
  const [year, month, day] = text.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    throw badRequest('La fecha compromiso no es valida')
  }
  return text
}

function parseStatus(value, fallback = 'IDENTIFICADO') {
  const status = String(value ?? fallback).trim().toUpperCase()
  if (!RISK_STATUSES.includes(status)) {
    throw badRequest(`status debe ser uno de: ${RISK_STATUSES.join(', ')}`)
  }
  return status
}

/** Verifica que el responsable exista y siga activo; null/'' = sin responsable. */
async function resolveResponsible(value) {
  if (value === null || value === undefined || value === '') return null
  const id = Number(value)
  if (!Number.isInteger(id) || id <= 0) throw badRequest('El responsable indicado no es valido')
  const user = await one('SELECT id FROM users WHERE id = ? AND is_active = TRUE', [id])
  if (!user) throw badRequest('El responsable indicado no existe o esta dado de baja')
  return id
}

/* -------------------------------------------------------------------------- */
/* GET /api/risks                                                              */
/* -------------------------------------------------------------------------- */

async function listRisks(req, res) {
  const where = []
  const params = []

  const { status, level } = req.query
  if (status) {
    const list = String(status).split(',').map((s) => s.trim().toUpperCase()).filter((s) => RISK_STATUSES.includes(s))
    if (list.length === 0) throw badRequest(`status debe ser uno de: ${RISK_STATUSES.join(', ')}`)
    where.push('r.status IN (?)')
    params.push(list)
  }
  if (level) {
    const list = String(level).split(',').map(normalizeLevel).filter((s) => RISK_LEVELS.includes(s))
    if (list.length === 0) throw badRequest(`level debe ser uno de: ${RISK_LEVELS.join(', ')}`)
    where.push('r.risk_level IN (?)')
    params.push(list)
  }

  const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
  const result = await rows(
    `${SELECT_RISK}
     ${clause}
     ORDER BY r.risk_score DESC, r.created_at DESC, r.id DESC`,
    params,
  )

  res.json({ total: result.length, risks: result.map(toRisk) })
}

/* -------------------------------------------------------------------------- */
/* POST /api/risks                                                             */
/* -------------------------------------------------------------------------- */

async function createRisk(req, res) {
  const body = req.body ?? {}
  const assetName = requireText(pick(body, 'assetName', 'asset_name'), 'El activo de informacion', 160)
  const eventDescription = requireText(pick(body, 'eventDescription', 'event_description'), 'El evento de riesgo')
  const probability = parseScore(pick(body, 'probability'), 'La probabilidad')
  const impact = parseScore(pick(body, 'impact'), 'El impacto')
  const consequences = requireText(pick(body, 'consequences'), 'Las consecuencias')
  const actionPlan = requireText(pick(body, 'actionPlan', 'action_plan'), 'El plan de accion')
  const targetDate = parseDateOnly(pick(body, 'targetDate', 'target_date'))
  const responsibleId = await resolveResponsible(pick(body, 'responsibleUserId', 'responsible_user_id'))
  const status = parseStatus(pick(body, 'status'), 'IDENTIFICADO')

  const riskScore = probability * impact
  const riskLevel = levelFor(riskScore)

  const created = await withTransaction(async (client) => {
    const lockName = 'legal-risks-correlative'
    const { rows: lockRows } = await client.query('SELECT GET_LOCK(?, 10) AS ok', [lockName])
    if (Number(lockRows[0]?.ok) !== 1) {
      throw conflict('No se pudo emitir el codigo del riesgo; reintente en unos segundos')
    }
    try {
      const year = new Date().getFullYear()
      const { rows: seq } = await client.query(
        `SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(risk_code, '-', -1) AS UNSIGNED)), 0) AS serial
           FROM risk_assessments
          WHERE risk_code LIKE ?`,
        [`RSK-${year}-%`],
      )
      const riskCode = `RSK-${year}-${String(Number(seq[0].serial) + 1).padStart(4, '0')}`
      const { insertId } = await client.query(
        `INSERT INTO risk_assessments
           (risk_code, asset_name, event_description, probability, impact, risk_score, risk_level,
            consequences, action_plan, target_date, responsible_user_id, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          riskCode, assetName, eventDescription, probability, impact, riskScore, riskLevel,
          consequences, actionPlan, targetDate, responsibleId, status,
        ],
      )
      return { id: insertId, riskCode }
    } finally {
      await client.query('SELECT RELEASE_LOCK(?)', [lockName])
    }
  })

  await record('RISK_CREATED', {
    userCode: req.user.user_code,
    req,
    details: { riskCode: created.riskCode, assetName, riskScore, riskLevel },
  })

  const risk = await one(`${SELECT_RISK} WHERE r.id = ?`, [created.id])
  res.status(201).json({ message: 'Riesgo registrado', risk: toRisk(risk) })
}

/* -------------------------------------------------------------------------- */
/* PUT /api/risks/:id                                                          */
/* -------------------------------------------------------------------------- */

async function updateRisk(req, res) {
  const id = parseId(req)
  const existing = await one('SELECT * FROM risk_assessments WHERE id = ?', [id])
  if (!existing) throw notFound(`No existe el riesgo con id ${id}`)

  const body = req.body ?? {}
  const sets = []
  const values = []
  const changed = []

  const add = (column, value, field) => {
    sets.push(`${column} = ?`)
    values.push(value)
    changed.push(field)
  }

  const assetName = pick(body, 'assetName', 'asset_name')
  if (assetName !== undefined) add('asset_name', requireText(assetName, 'El activo de informacion', 160), 'assetName')

  const eventDescription = pick(body, 'eventDescription', 'event_description')
  if (eventDescription !== undefined) add('event_description', requireText(eventDescription, 'El evento de riesgo'), 'eventDescription')

  const consequences = pick(body, 'consequences')
  if (consequences !== undefined) add('consequences', requireText(consequences, 'Las consecuencias'), 'consequences')

  const actionPlan = pick(body, 'actionPlan', 'action_plan')
  if (actionPlan !== undefined) add('action_plan', requireText(actionPlan, 'El plan de accion'), 'actionPlan')

  const targetDate = pick(body, 'targetDate', 'target_date')
  if (targetDate !== undefined) add('target_date', parseDateOnly(targetDate), 'targetDate')

  const responsible = pick(body, 'responsibleUserId', 'responsible_user_id')
  if (responsible !== undefined) add('responsible_user_id', await resolveResponsible(responsible), 'responsibleUserId')

  const status = pick(body, 'status')
  if (status !== undefined) add('status', parseStatus(status), 'status')

  let probability = Number(existing.probability)
  let impact = Number(existing.impact)
  let recalculate = false

  const rawProbability = pick(body, 'probability')
  if (rawProbability !== undefined) {
    probability = parseScore(rawProbability, 'La probabilidad')
    recalculate = true
  }
  const rawImpact = pick(body, 'impact')
  if (rawImpact !== undefined) {
    impact = parseScore(rawImpact, 'El impacto')
    recalculate = true
  }
  if (recalculate) {
    const riskScore = probability * impact
    add('risk_score', riskScore, 'riskScore')
    add('risk_level', levelFor(riskScore), 'riskLevel')
  }

  if (sets.length === 0) throw badRequest('No se envio ningun campo actualizable')
  sets.push('updated_at = NOW()')

  await query(`UPDATE risk_assessments SET ${sets.join(', ')} WHERE id = ?`, [...values, id])

  await record('RISK_UPDATED', {
    userCode: req.user.user_code,
    req,
    details: { riskCode: existing.risk_code, fields: changed },
  })

  const updated = await one(`${SELECT_RISK} WHERE r.id = ?`, [id])
  res.json({ message: 'Riesgo actualizado', risk: toRisk(updated) })
}

/* -------------------------------------------------------------------------- */
/* DELETE /api/risks/:id                                                       */
/* -------------------------------------------------------------------------- */

async function deleteRisk(req, res) {
  const id = parseId(req)
  const existing = await one('SELECT id, risk_code, asset_name FROM risk_assessments WHERE id = ?', [id])
  if (!existing) throw notFound(`No existe el riesgo con id ${id}`)

  await query('DELETE FROM risk_assessments WHERE id = ?', [id])

  await record('RISK_DELETED', {
    userCode: req.user.user_code,
    req,
    details: { riskCode: existing.risk_code, assetName: existing.asset_name },
  })

  res.json({ message: `Riesgo ${existing.risk_code} eliminado`, id })
}

module.exports = {
  listRisks,
  createRisk,
  updateRisk,
  deleteRisk,
  levelFor,
  RISK_STATUSES,
  RISK_LEVELS,
}
