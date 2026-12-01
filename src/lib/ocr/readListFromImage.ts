'use client'

import { parseNameValueList, type OcrWord, type ParsedList } from './parseNameValueList'

/**
 * Lê uma lista NOME | VALOR de uma foto usando Tesseract.js, direto no navegador
 * (a imagem não é enviada para nenhum servidor). Na primeira vez o navegador baixa
 * o dicionário de português (~10 MB), que fica em cache para as próximas leituras.
 */

export type OcrProgress = { stage: 'carregando' | 'lendo'; percent: number }

// Largura ideal para o OCR: em testes, ampliar fotos pequenas para ~1800px
// corrigiu leituras como "30/11" -> "30/14" e nomes grudados.
const TARGET_WIDTH = 1800

/** Converte para tons de cinza, ajusta o contraste e redimensiona para ~1800px de largura. */
async function preprocess(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('Não foi possível abrir a imagem.'))
      el.src = url
    })
    const scale = Math.min(3, Math.max(0.4, TARGET_WIDTH / img.naturalWidth))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(img.naturalWidth * scale)
    canvas.height = Math.round(img.naturalHeight * scale)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('Não foi possível processar a imagem.')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

    // Tons de cinza + esticar contraste (min/max)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const px = data.data
    let min = 255
    let max = 0
    for (let i = 0; i < px.length; i += 4) {
      const g = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
      px[i] = g
      if (g < min) min = g
      if (g > max) max = g
    }
    const range = Math.max(1, max - min)
    for (let i = 0; i < px.length; i += 4) {
      const v = ((px[i] - min) * 255) / range
      px[i] = px[i + 1] = px[i + 2] = v
    }
    ctx.putImageData(data, 0, 0)
    return canvas
  } finally {
    URL.revokeObjectURL(url)
  }
}

interface TBox { x0: number; y0: number; x1: number; y1: number }
interface TWord { text: string; bbox: TBox }
interface TLine { words?: TWord[] }
interface TParagraph { lines?: TLine[] }
interface TBlock { paragraphs?: TParagraph[] }

function blocksToWords(blocks: TBlock[] | null | undefined): OcrWord[] {
  const words: OcrWord[] = []
  ;(blocks ?? []).forEach((b, bi) =>
    (b.paragraphs ?? []).forEach((p, pi) =>
      (p.lines ?? []).forEach((l, li) =>
        (l.words ?? []).forEach((w) => {
          if (!w.text?.trim()) return
          words.push({ text: w.text, ...w.bbox, lineKey: `${bi}-${pi}-${li}` })
        })
      )
    )
  )
  return words
}

export async function readListFromImage(
  file: File,
  onProgress?: (p: OcrProgress) => void
): Promise<ParsedList> {
  const canvas = await preprocess(file)
  const { createWorker } = await import('tesseract.js')

  onProgress?.({ stage: 'carregando', percent: 0 })
  const worker = await createWorker('por', 1, {
    logger: (m: { status: string; progress: number }) => {
      const percent = Math.round((m.progress ?? 0) * 100)
      if (m.status === 'recognizing text') onProgress?.({ stage: 'lendo', percent })
      else onProgress?.({ stage: 'carregando', percent })
    },
  })
  try {
    const { data } = await worker.recognize(canvas, {}, { blocks: true })
    return parseNameValueList(blocksToWords((data as { blocks?: TBlock[] | null }).blocks))
  } finally {
    await worker.terminate()
  }
}
