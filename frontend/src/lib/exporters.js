import { APP_TIMEZONE, formatDateTime, formatIpAddress, timeZoneLabel } from './format.js'
import {
  PDF_MARGIN,
  PDF_PALETTE,
  PDF_TABLE_START,
  corporateTableStyles,
  drawPdfHeader,
  loadPdfTools,
  paintPdfFooters,
  sha256Hex,
} from './pdfExport.js'

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

const csvCell = (value) => {
  const text = String(value ?? '')
  return /[",\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/**
 * CSV secundario compatible con Excel en espanol: BOM UTF-8 para que respete
 * los acentos y punto y coma como separador (la coma es el decimal local).
 */
export function exportCsv(filename, headers, rows) {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(';'))
  const csv = `\uFEFF${lines.join('\r\n')}\r\n`
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename)
}

const LOG_COLUMNS = [
  'ID Marca',
  'Fecha / Hora (UTC-4)',
  'Evento / Acción',
  'Nivel',
  'Actor (User ID · Código · Rol)',
  'Detalles / Origen',
]

// Reporte horizontal (A4 landscape, 762 pt utiles): la columna de evento queda
// con 196 pt, suficiente para que PASSWORD_CHANGE_REQUIRED o
// ACCOUNT_UNLOCK_TOKEN_GENERATED se lean de una pieza, sin partir palabras.
const LOG_COLUMN_WIDTHS = [52, 84, 196, 50, 122, 258]
const LOG_COLUMN_WIDTH_TOTAL = LOG_COLUMN_WIDTHS.reduce((total, width) => total + width, 0)

const SEVERITY_STYLES = {
  critico: { label: 'CRÍTICO', bg: [254, 226, 226], text: [153, 27, 27] },
  warn: { label: 'ALERTA', bg: [254, 243, 199], text: [146, 64, 14] },
  info: { label: 'INFO', bg: [224, 242, 254], text: [7, 89, 133] },
}

function severityStyle(value) {
  const key = String(value ?? '').trim().toLowerCase()
  if (key.startsWith('crit') || key === 'critical' || key === 'danger') {
    return SEVERITY_STYLES.critico
  }
  if (['warn', 'warning', 'alerta', 'alert'].includes(key)) return SEVERITY_STYLES.warn
  return SEVERITY_STYLES.info
}

function text(value, fallback = '') {
  const normalized = String(value ?? '').trim()
  return normalized || fallback
}

function logActor(item) {
  const name = text(item.actor, 'SISTEMA')
  const code = text(item.actorCode, '-')
  const role = text(item.actorRole, '-')
  return `${name}\n${code} · ${role}`
}

function logRow(item) {
  const ts = formatDateTime(item.ts)
  const origin = formatIpAddress(item.target)
  const details = [text(item.message, '-'), `Origen: ${origin}`].filter(Boolean).join('\n')
  return [
    text(item.id, '-'),
    ts.full,
    text(item.type, '-'),
    text(item.severity, 'info'),
    logActor(item),
    details,
  ]
}

export async function exportPdf({
  filename = 'bitacora-seguridad.pdf',
  title = 'LegalShield · Bitácora de Seguridad',
  rows = [],
  generatedBy = 'Usuario LegalShield',
  generatedAt = new Date(),
  filter = 'Todos',
  timezone = timeZoneLabel(generatedAt),
} = {}) {
  const { jsPDF, autoTable } = await loadPdfTools()

  // La bitacora es una tabla ancha: A4 horizontal evita cortes de texto en
  // eventos largos y deja dos lineas comodas para el actor.
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'landscape', compress: true })
  const pageWidth = doc.internal.pageSize.getWidth()
  const tableWidth = pageWidth - PDF_MARGIN * 2
  const columnWidths = LOG_COLUMN_WIDTHS.map(
    (width) => (width / LOG_COLUMN_WIDTH_TOTAL) * tableWidth,
  )
  const emittedAt = generatedAt.toLocaleString('es-BO', {
    timeZone: APP_TIMEZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const meta = [
    { label: 'Fecha de emisión', value: emittedAt },
    { label: 'Zona horaria', value: timezone },
    { label: 'Usuario emisor', value: generatedBy },
    { label: 'Filtro aplicado', value: filter },
    { label: 'Total de registros', value: String(rows.length) },
  ]
  const body = rows.length
    ? rows.map(logRow)
    : [[{
        content: 'Sin eventos de seguridad para exportar',
        colSpan: LOG_COLUMNS.length,
        styles: { halign: 'center', textColor: PDF_PALETTE.muted, fontStyle: 'italic' },
      }]]
  const tableStyles = corporateTableStyles()

  // Sello del reporte: huella SHA-256 de exactamente lo exportado.
  const integrityHash = await sha256Hex(
    [
      title,
      `Zona horaria: ${timezone}`,
      `Emitido: ${generatedAt.toISOString()} por ${generatedBy}`,
      `Filtro: ${filter}`,
      ...body.map((row) =>
        Array.isArray(row)
          ? row.map((cell) => (typeof cell === 'object' ? cell.content : cell)).join(' | ')
          : String(row),
      ),
    ].join('\n'),
  )

  autoTable(doc, {
    ...tableStyles,
    startY: PDF_TABLE_START,
    margin: { top: PDF_TABLE_START, right: PDF_MARGIN, bottom: 56, left: PDF_MARGIN },
    head: [LOG_COLUMNS],
    body,
    columnStyles: {
      0: { cellWidth: columnWidths[0], fontStyle: 'bold', textColor: PDF_PALETTE.navy, fontSize: 7.2 },
      1: { cellWidth: columnWidths[1], textColor: PDF_PALETTE.muted, fontSize: 7.2 },
      2: {
        cellWidth: columnWidths[2],
        fontStyle: 'bold',
        textColor: PDF_PALETTE.navy,
        fontSize: 8,
        overflow: 'linebreak',
        cellPadding: { top: 5, right: 6, bottom: 5, left: 6 },
      },
      3: { cellWidth: columnWidths[3], halign: 'center' },
      4: { cellWidth: columnWidths[4], fontSize: 7.2 },
      5: { cellWidth: columnWidths[5], fontSize: 7.2 },
    },
    didParseCell: (data) => {
      if (data.section !== 'body' || data.column.index !== 3) return
      const severity = severityStyle(data.cell.raw)
      data.cell.text = [severity.label]
      data.cell.styles.fillColor = severity.bg
      data.cell.styles.textColor = severity.text
      data.cell.styles.fontStyle = 'bold'
      data.cell.styles.halign = 'center'
    },
    didDrawPage: () => drawPdfHeader(doc, { title, meta }),
  })

  paintPdfFooters(doc, { integrityHash })

  doc.setProperties({
    title,
    subject: `Bitácora de seguridad · sello SHA-256 ${integrityHash}`,
    author: 'LegalShield Enterprise',
    creator: 'LegalShield Enterprise',
    keywords: `auditoria,sha256,${integrityHash}`,
  })

  downloadBlob(doc.output('blob'), filename)
  return integrityHash
}

const RISK_COLUMNS = [
  'Código',
  'Activo',
  'Evento de riesgo',
  'P',
  'I',
  'Puntaje',
  'Nivel',
  'Estado',
  'Responsable',
  'Compromiso',
]

const RISK_COLUMN_WIDTHS = [56, 92, 150, 18, 18, 34, 44, 62, 90, 56]
const RISK_COLUMN_WIDTH_TOTAL = RISK_COLUMN_WIDTHS.reduce((total, width) => total + width, 0)

const RISK_LEVEL_STYLES = {
  BAJO: { bg: [220, 252, 231], text: [22, 101, 52] },
  MEDIO: { bg: [224, 242, 254], text: [7, 89, 133] },
  ALTO: { bg: [254, 243, 199], text: [146, 64, 14] },
  'CRÍTICO': { bg: [254, 226, 226], text: [153, 27, 27] },
}

const RISK_STATUS_LABELS = {
  IDENTIFICADO: 'Identificado',
  EN_MITIGACION: 'En mitigación',
  MITIGADO: 'Mitigado',
  ACEPTADO: 'Aceptado',
}

function riskRow(item) {
  const responsible = item.responsibleName
    ? `${item.responsibleName} (${item.responsibleUserCode})`
    : 'Sin asignar'
  return [
    text(item.riskCode, '-'),
    text(item.assetName, '-'),
    text(item.eventDescription, '-'),
    String(item.probability ?? '-'),
    String(item.impact ?? '-'),
    String(item.riskScore ?? '-'),
    text(item.riskLevel, '-'),
    RISK_STATUS_LABELS[item.status] ?? text(item.status, '-'),
    responsible,
    text(item.targetDate, '-'),
  ]
}

export async function exportRiskPdf({
  filename = 'analisis-riesgos.pdf',
  title = 'LegalShield · Análisis de Riesgos',
  rows = [],
  generatedBy = 'Usuario LegalShield',
  generatedAt = new Date(),
  filter = 'Todos',
} = {}) {
  const { jsPDF, autoTable } = await loadPdfTools()

  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  const pageWidth = doc.internal.pageSize.getWidth()
  const tableWidth = pageWidth - PDF_MARGIN * 2
  const columnWidths = RISK_COLUMN_WIDTHS.map(
    (width) => (width / RISK_COLUMN_WIDTH_TOTAL) * tableWidth,
  )
  const meta = [
    {
      label: 'Fecha de emisión',
      value: generatedAt.toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }),
    },
    { label: 'Usuario emisor', value: generatedBy },
    { label: 'Filtro aplicado', value: filter },
    { label: 'Total de riesgos', value: String(rows.length) },
  ]
  const body = rows.length
    ? rows.map(riskRow)
    : [[{
        content: 'Sin riesgos registrados para exportar',
        colSpan: RISK_COLUMNS.length,
        styles: { halign: 'center', textColor: PDF_PALETTE.muted, fontStyle: 'italic' },
      }]]
  const tableStyles = corporateTableStyles()

  autoTable(doc, {
    ...tableStyles,
    startY: PDF_TABLE_START,
    margin: { top: PDF_TABLE_START, right: PDF_MARGIN, bottom: 54, left: PDF_MARGIN },
    head: [RISK_COLUMNS],
    body,
    columnStyles: {
      0: { cellWidth: columnWidths[0], fontStyle: 'bold', textColor: PDF_PALETTE.navy },
      1: { cellWidth: columnWidths[1] },
      2: { cellWidth: columnWidths[2] },
      3: { cellWidth: columnWidths[3], halign: 'center' },
      4: { cellWidth: columnWidths[4], halign: 'center' },
      5: { cellWidth: columnWidths[5], halign: 'center', fontStyle: 'bold' },
      6: { cellWidth: columnWidths[6], halign: 'center', fontStyle: 'bold' },
      7: { cellWidth: columnWidths[7], halign: 'center' },
      8: { cellWidth: columnWidths[8] },
      9: { cellWidth: columnWidths[9], halign: 'center' },
    },
    didParseCell: (data) => {
      if (data.section !== 'body' || data.column.index !== 6) return
      const level = RISK_LEVEL_STYLES[String(data.cell.raw ?? '').toUpperCase()]
      if (!level) return
      data.cell.styles.fillColor = level.bg
      data.cell.styles.textColor = level.text
    },
    didDrawPage: () => drawPdfHeader(doc, { title, meta }),
  })

  paintPdfFooters(doc)

  doc.setProperties({
    title,
    subject: 'Análisis de riesgos',
    author: 'LegalShield Enterprise',
    creator: 'LegalShield Enterprise',
  })

  downloadBlob(doc.output('blob'), filename)
}
