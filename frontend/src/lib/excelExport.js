import { APP_TIMEZONE, formatDateTime, formatIpAddress, timeZoneLabel } from './format.js'
import { sha256Hex } from './pdfExport.js'

/**
 * Exportacion nativa a Excel (.xlsx) de la bitacora de auditoria.
 *
 * Se usa `write-excel-file` (SheetJS/ExcelJS no estan en el bundle): escribe un
 * libro real, no un CSV disfrazado, de modo que Excel en espanol respeta las
 * columnas, los acentos y los colores por nivel.
 */

const COLUMNS = [
  'ID Marca',
  'Fecha / Hora (UTC-4)',
  'Evento / Acción',
  'Nivel',
  'Actor (User ID)',
  'Código',
  'Rol',
  'Detalles / Origen',
  'IP',
]

const COLUMN_BOUNDS = [
  { min: 10, max: 16 },
  { min: 20, max: 24 },
  { min: 30, max: 42 },
  { min: 10, max: 12 },
  { min: 20, max: 28 },
  { min: 15, max: 20 },
  { min: 11, max: 14 },
  { min: 40, max: 64 },
  { min: 16, max: 24 },
]

const HEADER_HEX = '#0F172A'
const BODY_HEX = '#334155'
const BORDER_HEX = '#E2E8F0'
const ZEBRA_HEX = '#F8FAFC'

const SEVERITY_STYLES = {
  critico: { label: 'CRÍTICO', tint: '#FEE2E2', hex: '#991B1B' },
  warn: { label: 'ALERTA', tint: '#FEF3C7', hex: '#92400E' },
  info: { label: 'INFO', tint: '#E0F2FE', hex: '#075985' },
}

function severityStyle(value) {
  const key = String(value ?? '').trim().toLowerCase()
  if (key.startsWith('crit') || key === 'critical' || key === 'danger') return SEVERITY_STYLES.critico
  if (['warn', 'warning', 'alerta', 'alert'].includes(key)) return SEVERITY_STYLES.warn
  return SEVERITY_STYLES.info
}

function text(value, fallback = '') {
  const normalized = String(value ?? '').trim()
  return normalized || fallback
}

function stampDay(date = new Date()) {
  return formatDateTime(date.toISOString()).dateKey || date.toISOString().slice(0, 10)
}

function recordOf(item) {
  const ts = formatDateTime(item.ts)
  return {
    id: text(item.id, '-'),
    stamp: ts.full,
    event: text(item.type, '-'),
    severity: text(item.severity, 'info'),
    actor: text(item.actor, 'SISTEMA'),
    code: text(item.actorCode, '-'),
    role: text(item.actorRole, '-'),
    message: text(item.message, '-'),
    ip: formatIpAddress(item.target),
  }
}

function toValues(record) {
  return [
    record.id,
    record.stamp,
    record.event,
    record.severity,
    record.actor,
    record.code,
    record.role,
    record.message,
    record.ip,
  ]
}

function columnWidths(records) {
  return COLUMNS.map((header, column) => {
    const longest = records.reduce(
      (max, record) => Math.max(max, toValues(record)[column].length),
      header.length,
    )
    const bounds = COLUMN_BOUNDS[column]
    return Math.min(bounds.max, Math.max(bounds.min, longest + 2))
  })
}

export async function exportAuditXlsx({
  filename = `bitacora-seguridad-${stampDay()}.xlsx`,
  rows = [],
  generatedBy = 'Usuario LegalShield',
  generatedAt = new Date(),
  filter = 'Todos',
  timezone = timeZoneLabel(generatedAt),
} = {}) {
  const { default: writeXlsxFile } = await import('write-excel-file/browser')
  const records = rows.map(recordOf)

  const integrityHash = await sha256Hex(
    [
      'LegalShield · Bitácora de Seguridad',
      `Zona horaria: ${timezone}`,
      `Emitido: ${generatedAt.toISOString()} por ${generatedBy}`,
      `Filtro: ${filter}`,
      ...records.map((record) => toValues(record).join(' | ')),
    ].join('\n'),
  )

  const span = (cell) => [cell, ...Array.from({ length: COLUMNS.length - 1 }, () => null)]
  const metaLine = [
    `Emitido: ${generatedAt.toLocaleString('es-BO', {
      timeZone: APP_TIMEZONE,
      dateStyle: 'medium',
      timeStyle: 'short',
    })} (${timezone})`,
    `Usuario: ${generatedBy}`,
    `Filtro: ${filter}`,
    `Eventos: ${records.length}`,
  ].join('   |   ')

  const header = COLUMNS.map((value) => ({
    value,
    backgroundColor: HEADER_HEX,
    textColor: '#FFFFFF',
    fontWeight: 'bold',
    fontSize: 9,
    align: 'center',
    verticalAlign: 'center',
    wrap: true,
    height: 30,
    borderColor: HEADER_HEX,
    borderStyle: 'thin',
  }))

  const dataRows = records.map((record, index) => {
    const severity = severityStyle(record.severity)
    const zebra = index % 2 === 1 ? ZEBRA_HEX : '#FFFFFF'
    return toValues(record).map((value, column) => {
      const cell = {
        value,
        fontSize: 9,
        textColor: BODY_HEX,
        backgroundColor: zebra,
        verticalAlign: 'center',
        wrap: true,
        height: 26,
        borderColor: BORDER_HEX,
        borderStyle: 'thin',
      }
      if (column === 0) return { ...cell, fontWeight: 'bold', textColor: '#1E293B' }
      if (column === 2) return { ...cell, fontWeight: 'bold', textColor: '#1E293B', wrap: false }
      if (column === 3) {
        return {
          ...cell,
          value: severity.label,
          textColor: severity.hex,
          backgroundColor: severity.tint,
          fontWeight: 'bold',
          align: 'center',
        }
      }
      if (column === 4) return { ...cell, fontWeight: 'bold' }
      if (column === 8) return { ...cell, align: 'center' }
      return cell
    })
  })

  const data = [
    span({
      value: 'LegalShield · Bitácora de Seguridad',
      columnSpan: COLUMNS.length,
      backgroundColor: '#1E293B',
      textColor: '#FFFFFF',
      fontWeight: 'bold',
      fontSize: 14,
      verticalAlign: 'center',
      height: 28,
    }),
    span({
      value: metaLine,
      columnSpan: COLUMNS.length,
      backgroundColor: '#EFF6FF',
      textColor: '#1E3A8A',
      fontSize: 9,
      verticalAlign: 'center',
      height: 20,
    }),
    span({
      value: `Sello de Integridad SHA-256 del Reporte: ${integrityHash}`,
      columnSpan: COLUMNS.length,
      backgroundColor: '#F8FAFC',
      textColor: '#475569',
      fontSize: 8,
      verticalAlign: 'center',
      height: 18,
    }),
    span({ value: '', height: 6 }),
    header,
    ...dataRows,
    span({ value: '', height: 8 }),
    span({
      value: 'Documento generado por LegalShield Enterprise - Inmutable y Confidencial',
      columnSpan: COLUMNS.length,
      backgroundColor: '#F8FAFC',
      textColor: '#64748B',
      fontSize: 8,
      align: 'center',
      verticalAlign: 'center',
      height: 22,
    }),
  ]

  await writeXlsxFile(data, {
    sheet: 'Bitácora',
    columns: columnWidths(records).map((width) => ({ width })),
    stickyRowsCount: 5,
    orientation: 'landscape',
    showGridLines: false,
  }).toFile(filename)

  return integrityHash
}
