import { formatDateTime } from './format.js'
import {
  PDF_MARGIN,
  PDF_PALETTE,
  PDF_TABLE_START,
  corporateTableStyles,
  drawPdfHeader,
  loadPdfTools,
  paintPdfFooters,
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

export function exportCsv(filename, headers, rows) {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(','))
  const csv = `\uFEFF${lines.join('\r\n')}\r\n`
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename)
}

const LOG_COLUMNS = [
  'Fecha / Hora',
  'Evento / Acción',
  'Nivel',
  'Actor / User ID',
  'Detalles / Origen',
]

const LOG_COLUMN_WIDTHS = [84, 108, 56, 84, 183]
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

function logRow(item) {
  const ts = formatDateTime(item.ts)
  const origin = text(item.target)
  const details = [text(item.message, '-'), origin ? `Origen: ${origin}` : '']
    .filter(Boolean)
    .join('\n')
  return [ts.full, text(item.type, '-'), text(item.severity, 'info'), text(item.actor, '-'), details]
}

export async function exportPdf({
  filename = 'bitacora-seguridad.pdf',
  title = 'LegalShield · Bitácora de Seguridad',
  rows = [],
  generatedBy = 'Usuario LegalShield',
  generatedAt = new Date(),
  filter = 'Todos',
} = {}) {
  const { jsPDF, autoTable } = await loadPdfTools()

  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  const pageWidth = doc.internal.pageSize.getWidth()
  const tableWidth = pageWidth - PDF_MARGIN * 2
  const columnWidths = LOG_COLUMN_WIDTHS.map(
    (width) => (width / LOG_COLUMN_WIDTH_TOTAL) * tableWidth,
  )
  const meta = [
    {
      label: 'Fecha de emisión',
      value: generatedAt.toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }),
    },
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

  autoTable(doc, {
    ...tableStyles,
    startY: PDF_TABLE_START,
    margin: { top: PDF_TABLE_START, right: PDF_MARGIN, bottom: 54, left: PDF_MARGIN },
    head: [LOG_COLUMNS],
    body,
    columnStyles: {
      0: { cellWidth: columnWidths[0], textColor: PDF_PALETTE.muted },
      1: { cellWidth: columnWidths[1], fontStyle: 'bold', textColor: PDF_PALETTE.navy },
      2: { cellWidth: columnWidths[2], halign: 'center' },
      3: { cellWidth: columnWidths[3] },
      4: { cellWidth: columnWidths[4] },
    },
    didParseCell: (data) => {
      if (data.section !== 'body' || data.column.index !== 2) return
      const severity = severityStyle(data.cell.raw)
      data.cell.text = [severity.label]
      data.cell.styles.fillColor = severity.bg
      data.cell.styles.textColor = severity.text
      data.cell.styles.fontStyle = 'bold'
      data.cell.styles.halign = 'center'
    },
    didDrawPage: () => drawPdfHeader(doc, { title, meta }),
  })

  paintPdfFooters(doc)

  doc.setProperties({
    title,
    subject: 'Bitácora de seguridad',
    author: 'LegalShield Enterprise',
    creator: 'LegalShield Enterprise',
  })

  downloadBlob(doc.output('blob'), filename)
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
