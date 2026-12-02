export const PDF_PALETTE = {
  headerNavy: [15, 23, 42],
  navy: [30, 41, 59],
  primary: [37, 99, 235],
  altRow: [248, 250, 252],
  border: [226, 232, 240],
  muted: [100, 116, 139],
  body: [51, 65, 85],
  metaBg: [241, 245, 249],
}

export const PDF_MARGIN = 40
export const PDF_TABLE_START = 110
export const PRIVACY_LEGEND =
  'Documento generado por LegalShield Enterprise - Inmutable y Confidencial'

/**
 * Huella SHA-256 en hexadecimal (64 caracteres) del contenido exportado.
 * Usa `crypto.subtle` cuando esta disponible (HTTPS/localhost) y una
 * implementacion pura en JS en contextos no seguros, donde el navegador lo
 * deshabilita, para que el sello sea siempre un SHA-256 real.
 */
export async function sha256Hex(input) {
  const source = typeof input === 'string' ? input : JSON.stringify(input ?? '')
  const bytes = new TextEncoder().encode(source)
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    }
  } catch {
    /* sin WebCrypto: se usa la implementacion local */
  }
  return sha256Fallback(bytes)
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

const rotr = (value, shift) => (value >>> shift) | (value << (32 - shift))

/** SHA-256 sincrono (fallback FIPS 180-4) para navegadores sin WebCrypto. */
function sha256Fallback(bytes) {
  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const length = bytes.length
  const padded = new Uint8Array((((length + 9) + 63) >> 6) << 6)
  padded.set(bytes)
  padded[length] = 0x80
  const view = new DataView(padded.buffer)
  const bitLength = length * 8
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000))
  view.setUint32(padded.length - 4, bitLength >>> 0)

  const w = new Uint32Array(64)
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4)
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = hash[0]
    let b = hash[1]
    let c = hash[2]
    let d = hash[3]
    let e = hash[4]
    let f = hash[5]
    let g = hash[6]
    let h = hash[7]
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (s0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    hash[0] = (hash[0] + a) >>> 0
    hash[1] = (hash[1] + b) >>> 0
    hash[2] = (hash[2] + c) >>> 0
    hash[3] = (hash[3] + d) >>> 0
    hash[4] = (hash[4] + e) >>> 0
    hash[5] = (hash[5] + f) >>> 0
    hash[6] = (hash[6] + g) >>> 0
    hash[7] = (hash[7] + h) >>> 0
  }
  return Array.from(hash, (word) => word.toString(16).padStart(8, '0')).join('')
}

export async function loadPdfTools() {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ])
  return { jsPDF, autoTable }
}

function fitText(doc, value, maxWidth) {
  const raw = String(value ?? '').trim()
  if (!raw || doc.getTextWidth(raw) <= maxWidth) return raw
  let clipped = raw
  while (clipped.length > 1 && doc.getTextWidth(`${clipped}...`) > maxWidth) {
    clipped = clipped.slice(0, -1)
  }
  return `${clipped.trimEnd()}...`
}

export function drawPdfHeader(doc, { title, eyebrow = 'LEGALSHIELD ENTERPRISE', meta = [] }) {
  const pageWidth = doc.internal.pageSize.getWidth()
  const tableWidth = pageWidth - PDF_MARGIN * 2

  doc.setDrawColor(...PDF_PALETTE.primary)
  doc.setLineWidth(2)
  doc.line(PDF_MARGIN, 28, pageWidth - PDF_MARGIN, 28)

  doc.setFont('helvetica', 'bold')
  doc.setFontSize(7.5)
  doc.setTextColor(...PDF_PALETTE.primary)
  doc.text(eyebrow, PDF_MARGIN, 42)

  doc.setFontSize(15)
  doc.setTextColor(...PDF_PALETTE.navy)
  doc.text(title, PDF_MARGIN, 60)

  doc.setDrawColor(...PDF_PALETTE.border)
  doc.setLineWidth(0.6)
  doc.line(PDF_MARGIN, 68, pageWidth - PDF_MARGIN, 68)

  if (!meta.length) return 78

  const blockY = 72
  const blockHeight = 28
  doc.setFillColor(...PDF_PALETTE.metaBg)
  doc.roundedRect(PDF_MARGIN, blockY, tableWidth, blockHeight, 3, 3, 'F')

  const columnWidth = tableWidth / meta.length
  meta.forEach((item, index) => {
    const startX = PDF_MARGIN + index * columnWidth
    const textX = startX + 10
    const maxWidth = columnWidth - 20

    if (index > 0) {
      doc.setDrawColor(...PDF_PALETTE.border)
      doc.setLineWidth(0.5)
      doc.line(startX, blockY + 6, startX, blockY + blockHeight - 6)
    }

    doc.setFont('helvetica', 'bold')
    doc.setFontSize(6)
    doc.setTextColor(...PDF_PALETTE.muted)
    doc.text(fitText(doc, String(item.label).toUpperCase(), maxWidth), textX, blockY + 10)

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(8)
    doc.setTextColor(...PDF_PALETTE.body)
    doc.text(fitText(doc, item.value, maxWidth), textX, blockY + 21)
  })

  return blockY + blockHeight + 10
}

export function drawPdfFooter(doc, page, totalPages, { integrityHash } = {}) {
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()

  doc.setDrawColor(...PDF_PALETTE.border)
  doc.setLineWidth(0.6)
  doc.line(PDF_MARGIN, pageHeight - 38, pageWidth - PDF_MARGIN, pageHeight - 38)

  if (integrityHash) {
    doc.setFont('courier', 'normal')
    doc.setFontSize(6.6)
    doc.setTextColor(...PDF_PALETTE.muted)
    doc.text(
      `Sello de Integridad SHA-256 del Reporte: ${integrityHash}`,
      pageWidth / 2,
      pageHeight - 29,
      { align: 'center' },
    )
  }

  doc.setFont('helvetica', 'normal')
  doc.setFontSize(7.2)
  doc.setTextColor(...PDF_PALETTE.muted)
  doc.text(PRIVACY_LEGEND, pageWidth / 2, pageHeight - 18, { align: 'center' })
  doc.text(`Página ${page} de ${totalPages}`, pageWidth - PDF_MARGIN, pageHeight - 18, {
    align: 'right',
  })
}

export function paintPdfFooters(doc, options = {}) {
  const totalPages = doc.getNumberOfPages()
  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page)
    drawPdfFooter(doc, page, totalPages, options)
  }
}

export function corporateTableStyles() {
  return {
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.4,
      cellPadding: { top: 5, right: 4, bottom: 5, left: 4 },
      textColor: PDF_PALETTE.body,
      lineColor: PDF_PALETTE.border,
      lineWidth: 0.4,
      overflow: 'linebreak',
      valign: 'middle',
    },
    headStyles: {
      fillColor: PDF_PALETTE.headerNavy,
      textColor: 255,
      fontStyle: 'bold',
      halign: 'center',
      fontSize: 7.4,
      lineColor: PDF_PALETTE.headerNavy,
      lineWidth: 0.4,
      cellPadding: { top: 6, right: 4, bottom: 6, left: 4 },
    },
    alternateRowStyles: { fillColor: PDF_PALETTE.altRow },
  }
}
