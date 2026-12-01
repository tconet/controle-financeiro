/**
 * Interpreta o resultado do OCR (Tesseract) de uma lista em tabela com as
 * colunas NOME | VALOR | ASSINATURA (ex.: lista semanal de passagens).
 *
 * Usa a posição de cada palavra na imagem: a coluna "VALOR" do cabeçalho
 * separa nomes de valores, e cada valor encontrado marca o início de uma linha
 * da tabela. Tudo que estiver na coluna de nomes entre um valor e o próximo
 * pertence à mesma pessoa (nomes quebrados em duas linhas, CPF, PIX, banco).
 *
 * Função pura, sem dependências, para poder ser testada fora do navegador.
 */

export interface OcrWord {
  text: string
  x0: number
  y0: number
  x1: number
  y1: number
  /** Identificador da linha do OCR a que a palavra pertence */
  lineKey: string
}

export interface ParsedEntry {
  name: string
  amount: number | null
  extra: string
}

export interface ParsedList {
  title: string | null
  periodStart: string | null
  entries: ParsedEntry[]
}

// Caracteres que o OCR costuma "ler" nas bordas da tabela
const EDGE_JUNK = /^[|[\](){}“”"'‘’`´_=~—–\-:;.,!*#¦\\/]+|[|[\](){}“”"'‘’`´_=~—–\-:;,!*#¦\\/]+$/g
const EXTRA_PREFIX = /^(CPF|PIX|BANCO|BCO|AG(ENCIA|ÊNCIA)?|CONTA|C\/C|CHAVE|TEL|FONE)\b/i

const cx = (w: OcrWord) => (w.x0 + w.x1) / 2
const cy = (w: OcrWord) => (w.y0 + w.y1) / 2
const letters = (s: string) => s.replace(/[^A-Za-zÀ-ÿ]/g, '')

function median(nums: number[]): number {
  if (!nums.length) return 0
  const s = [...nums].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** Extrai um valor em reais de um texto como "R$: 54,00", "R$:5400", "R$ 1.250,00". */
export function parseMoney(raw: string): number | null {
  const s = raw
    .replace(/R\s*[$S5]\s*:?/gi, ' ')
    .replace(/[Oo](?=\d)|(?<=\d)[Oo]/g, '0')
    .replace(/\s+/g, '')
  // Com separador decimal: 54,00 | 1.250,00 | 54.00
  let m = s.match(/(\d{1,3}(?:\.\d{3})+|\d+)[,.](\d{2})(?!\d)/)
  if (m) return Number(m[1].replace(/\./g, '') + '.' + m[2])
  // Sem separador (OCR perdeu a vírgula): "5400" -> 54,00
  m = s.match(/(\d{3,7})/)
  if (m) return Number(m[1].slice(0, -2) + '.' + m[1].slice(-2))
  // Apenas reais: "54"
  m = s.match(/(\d{1,2})/)
  if (m) return Number(m[1])
  return null
}

function cleanToken(t: string): string {
  return t.replace(EDGE_JUNK, '')
}

function groupLines(words: OcrWord[]): OcrWord[][] {
  const map = new Map<string, OcrWord[]>()
  for (const w of words) {
    const arr = map.get(w.lineKey) ?? []
    arr.push(w)
    map.set(w.lineKey, arr)
  }
  return [...map.values()]
    .map((ws) => ws.sort((a, b) => a.x0 - b.x0))
    .sort((a, b) => median(a.map(cy)) - median(b.map(cy)))
}

function lineText(ws: OcrWord[]): string {
  return ws.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim()
}

/**
 * Limpa uma linha de nome: tira lixo das bordas, tokens sem letras ("25", "|"),
 * letras soltas que são traços da tabela ("I", "l") e, quando o nome está em
 * maiúsculas, pedacinhos em minúsculas que são ruído do OCR ("nn").
 */
function cleanNameLine(ws: OcrWord[]): string[] {
  return ws
    .map((w) => cleanToken(w.text).replace(/\.+$/, ''))
    .filter((t) => letters(t).length > 0)
    .filter((t) => !/^[IlLi1|]$/.test(t))
}

function joinName(tokens: string[]): string {
  const isUpper = (t: string) => letters(t) === letters(t).toUpperCase()
  const upper = tokens.filter(isUpper).length
  const kept =
    upper > tokens.length / 2
      ? tokens.filter((t) => !(letters(t) === letters(t).toLowerCase() && t.length <= 3))
      : tokens
  return kept.join(' ').replace(/\s+/g, ' ').trim()
}

function formatExtra(parts: string[]): string {
  return parts
    .map((p) =>
      p
        .replace(/^CPF\s*[:.]?\s*/i, 'CPF ')
        .replace(/^PIX\s*[:.]?\s*/i, 'PIX ')
        // CPF lido com vírgula no lugar do ponto: 720,160.734-03
        .replace(/(\d{3})[,.](\d{3})[,.](\d{3})[-–]?(\d{2})/, '$1.$2.$3-$4')
        // "@" de e-mail lido como "(", "(O", "©"...
        .replace(/(\w)[(\[{©®]?[O0@]?(?=(gmail|hotmail|outlook|yahoo|icloud|live|bol|uol)\.)/i, '$1@')
        .trim()
    )
    .filter(Boolean)
    .join(' · ')
}

function parsePeriodStart(title: string): string | null {
  const dates = [...title.matchAll(/(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{4}))?/g)].map((m) => ({
    d: Number(m[1]),
    mo: Number(m[2]),
    y: m[3] ? Number(m[3]) : null,
  }))
  if (!dates.length) return null
  const first = dates[0]
  const year = first.y ?? dates.find((d) => d.y)?.y ?? null
  if (!year || first.d < 1 || first.d > 31 || first.mo < 1 || first.mo > 12) return null
  // Período que vira o ano (ex.: 29/12 a 04/01/2027): início no ano anterior
  const last = dates[dates.length - 1]
  const y = !first.y && last.y && first.mo > last.mo ? year - 1 : year
  return `${y}-${String(first.mo).padStart(2, '0')}-${String(first.d).padStart(2, '0')}`
}

export function parseNameValueList(allWords: OcrWord[]): ParsedList {
  const words = allWords.filter((w) => w.text.trim() !== '')
  if (!words.length) return { title: null, periodStart: null, entries: [] }

  const charH = median(words.filter((w) => letters(w.text).length >= 2).map((w) => w.y1 - w.y0)) || 15

  // ----- Cabeçalho -----
  const norm = (w: OcrWord) => letters(w.text).toUpperCase()
  const valorHdr = words.find((w) => norm(w) === 'VALOR')
  const nomeHdr = words.find((w) => norm(w) === 'NOME')
  const assHdr = words.find((w) => norm(w).startsWith('ASSINATURA'))

  const headerY = valorHdr ? valorHdr.y1 : nomeHdr ? nomeHdr.y1 : -Infinity
  const headerTop = Math.min(valorHdr?.y0 ?? Infinity, nomeHdr?.y0 ?? Infinity)

  // Título: linhas acima do cabeçalho
  let title: string | null = null
  if (isFinite(headerTop)) {
    const titleLines = groupLines(words.filter((w) => cy(w) < headerTop - charH * 0.5))
      .map(lineText)
      .filter((t) => letters(t).length >= 3)
    title = titleLines.find((t) => /\d{1,2}\s*\/\s*\d{1,2}/.test(t)) ?? titleLines[titleLines.length - 1] ?? null
  }

  // ----- Colunas -----
  // Sem cabeçalho "VALOR": estima a coluna pelos textos com "R$"
  let valueLeft: number
  let valueRight: number
  if (valorHdr) {
    const wHdr = valorHdr.x1 - valorHdr.x0
    valueLeft = valorHdr.x0 - wHdr * 0.4
    valueRight = assHdr ? valorHdr.x1 + (assHdr.x0 - valorHdr.x1) * 0.5 : valorHdr.x1 + wHdr * 2
  } else {
    const money = words.filter((w) => /R\s*[$S5]/i.test(w.text) && cy(w) > headerY)
    if (!money.length) return { title, periodStart: title ? parsePeriodStart(title) : null, entries: [] }
    valueLeft = median(money.map((w) => w.x0)) - charH
    valueRight = valueLeft + charH * 12
  }

  const body = words.filter((w) => cy(w) > headerY + charH * 0.3)
  const nameWords = body.filter((w) => cx(w) < valueLeft)
  const valueWords = body.filter((w) => cx(w) >= valueLeft && cx(w) <= valueRight)

  // ----- Âncoras: um valor = uma linha da tabela -----
  const anchors = groupLines(valueWords)
    .map((ws) => ({ y: median(ws.map(cy)), amount: parseMoney(lineText(ws)), text: lineText(ws) }))
    // Só conta como valor se parecer dinheiro: "R$" ou centavos (ignora ruídos como "25")
    .filter((a) => a.amount !== null && (/R\s*[$S5]/i.test(a.text) || /\d[,.]\d{2}(?!\d)/.test(a.text)))
    .sort((a, b) => a.y - b.y)
  if (!anchors.length) return { title, periodStart: title ? parsePeriodStart(title) : null, entries: [] }

  // ----- Linhas de nome agrupadas por âncora -----
  const tol = charH * 0.8
  const buckets: OcrWord[][][] = anchors.map(() => [])
  const lastY = anchors[anchors.length - 1].y
  for (const ws of groupLines(nameWords)) {
    const y = median(ws.map(cy))
    if (y < anchors[0].y - tol * 1.5) continue
    if (y > lastY + charH * 8) continue // abaixo do fim da tabela
    let idx = 0
    for (let i = 0; i < anchors.length; i++) if (anchors[i].y - tol <= y) idx = i
    buckets[idx].push(ws)
  }

  const entries: ParsedEntry[] = anchors.map((a, i) => {
    const nameTokens: string[] = []
    const extraParts: string[] = []
    for (const ws of buckets[i]) {
      const raw = lineText(ws.map((w) => ({ ...w, text: cleanToken(w.text) })))
      if (!raw) continue
      if (EXTRA_PREFIX.test(raw) || extraParts.length > 0) {
        // Continuação curta de uma linha extra quebrada (ex.: "gmail.co" + "m")
        if (extraParts.length && raw.length <= 3 && !raw.includes(' ')) {
          extraParts[extraParts.length - 1] += raw
        } else {
          extraParts.push(raw)
        }
      } else {
        nameTokens.push(...cleanNameLine(ws))
      }
    }
    return {
      name: joinName(nameTokens),
      amount: a.amount,
      extra: formatExtra(extraParts),
    }
  })

  return {
    title,
    periodStart: title ? parsePeriodStart(title) : null,
    entries: entries.filter((e) => e.name || e.amount !== null),
  }
}
