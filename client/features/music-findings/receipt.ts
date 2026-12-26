const WIDTH = 960
const MARGIN = 52
const LINE = 31

/** Wrap by measured width, including a single word wider than the paper. */
export function wrapReceiptText(text: string, width: number, measure: (value: string) => number): string[] {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  return text.split(/\r\n|\r|\n/).flatMap(paragraph => {
    const lines: string[] = []
    let line = ''
    for (const word of paragraph.trim().split(/\s+/u)) {
      const next = line ? `${line} ${word}` : word
      if (measure(next) <= width) {
        line = next
        continue
      }
      if (line) lines.push(line)
      line = ''
      for (const { segment } of segmenter.segment(word)) {
        if (line && measure(line + segment) > width) {
          lines.push(line)
          line = ''
        }
        line += segment
      }
    }
    return [...lines, line]
  })
}

async function loadCover(url: string | null, signal: AbortSignal): Promise<ImageBitmap | null> {
  if (!url) return null
  try {
    const response = await fetch(url, {
      mode: 'cors', credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(2500)]),
    })
    if (!response.ok) return null
    return await createImageBitmap(await response.blob())
  } catch {
    return null
  }
}

export async function makeReceipt({
  heading, caseNumber, title, details, testimony, note, stamps, cover, signal,
}: {
  heading: string
  caseNumber: string
  title: string
  details: string[]
  testimony: string
  note: string
  stamps: string[]
  cover: string | null
  signal: AbortSignal
}) {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  const ctx = context
  const width = WIDTH - MARGIN * 2
  const font = '22px system-ui, sans-serif'
  const titleFont = 'bold 38px Georgia, serif'
  function wrap(value: string, style = font, lineWidth = width) {
    ctx.font = style
    return wrapReceiptText(value, lineWidth, line => ctx.measureText(line).width)
  }
  const bitmap = await loadCover(cover, signal)
  try {
    signal.throwIfAborted()
    const detailWidth = bitmap ? width - 182 : width
    const lines = details.flatMap(detail => wrap(detail, font, detailWidth))
    const titleLines = wrap(title, titleFont, detailWidth)
    // A note with hundreds of manual breaks still fits within a mobile canvas.
    const noteLines = wrap(note.split(/\r\n|\r|\n/).length > 60 ? note.replace(/\s+/gu, ' ') : note)
    const stampLines = stamps.flatMap(stamp => wrap(stamp))
    const recordHeight = Math.max(bitmap ? 150 : 0, titleLines.length * 48 + lines.length * LINE)
    canvas.width = WIDTH
    canvas.height = 240 + recordHeight + (noteLines.length + stampLines.length) * LINE
    ctx.fillStyle = '#faf0dc'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.strokeStyle = '#a07e56'
    ctx.strokeRect(22, 22, canvas.width - 44, canvas.height - 44)
    let y = 68
    function row(text: string, style: string, leading: number, color = '#30261c') {
      ctx.fillStyle = color
      ctx.font = style
      ctx.fillText(text, MARGIN, y, width)
      y += leading
    }
    row(heading, 'bold 20px system-ui, sans-serif', 34, '#78392d')
    row(caseNumber, '20px monospace', 48)
    if (bitmap) {
      const side = Math.min(bitmap.width, bitmap.height)
      ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, WIDTH - MARGIN - 150, y - 27, 150, 150)
    }
    const endRecord = y + recordHeight
    titleLines.forEach(line => row(line, titleFont, 48))
    lines.forEach(line => row(line, font, LINE))
    y = endRecord + 14
    ctx.beginPath()
    ctx.moveTo(MARGIN, y - 27)
    ctx.lineTo(WIDTH - MARGIN, y - 27)
    ctx.stroke()
    row(testimony, 'bold 25px Georgia, serif', 40)
    noteLines.forEach(line => row(line, font, LINE))
    stampLines.forEach(line => row(line, font, LINE, '#78392d'))
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG unavailable')), 'image/png'))
  } finally {
    bitmap?.close()
  }
}
