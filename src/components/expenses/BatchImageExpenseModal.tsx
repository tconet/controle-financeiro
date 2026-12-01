'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { Category, ExpenseName, Shortcut, ExpenseStatus } from '@/lib/types'
import { createClient } from '@/lib/supabase/client'
import { readListFromImage, type OcrProgress } from '@/lib/ocr/readListFromImage'
import { createExpensesBatch } from '@/app/actions/expenses'
import { cn, formatCurrency, formatDate, parseCurrencyInput, STATUS_LABELS } from '@/lib/utils'
import { X, Upload, Loader2, Trash2, Plus, Undo2, CheckCircle2 } from 'lucide-react'

interface BatchImageExpenseModalProps {
  open: boolean
  shortcuts?: Shortcut[]
  onClose: () => void
  /** Chamado após gravar o lote, com a data de vencimento usada */
  onSuccess: (dueDate: string) => void
}

type Step = 'upload' | 'revisao' | 'feito'

interface Row {
  id: string
  name: string
  amount: string
  extra: string
  isNew?: boolean
}

const todayStr = () => new Date().toISOString().split('T')[0]

const inputCls =
  'w-full px-3 py-2 text-sm border border-gray-200 dark:border-gray-700 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500'
const labelCls = 'block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1'

function amountToInput(n: number | null): string {
  return n === null ? '' : n.toFixed(2).replace('.', ',')
}

let rowSeq = 0
const newRowId = () => `row-${Date.now()}-${rowSeq++}`

export function BatchImageExpenseModal({ open, shortcuts = [], onClose, onSuccess }: BatchImageExpenseModalProps) {
  const [categories, setCategories] = useState<Category[]>([])
  const [expenseNames, setExpenseNames] = useState<ExpenseName[]>([])

  const [step, setStep] = useState<Step>('upload')
  const [file, setFile] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)

  const [categoryId, setCategoryId] = useState('')
  const [expenseNameId, setExpenseNameId] = useState('')
  const [dueDate, setDueDate] = useState(todayStr())
  const [dueDateTouched, setDueDateTouched] = useState(false)
  const [status, setStatus] = useState<ExpenseStatus>('agendado')
  const [includeExtra, setIncludeExtra] = useState(false)

  const [title, setTitle] = useState<string | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [removed, setRemoved] = useState<{ row: Row; index: number }[]>([])

  const [reading, setReading] = useState(false)
  const [progress, setProgress] = useState<OcrProgress | null>(null)
  const [saving, setSaving] = useState(false)
  const [tried, setTried] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ count: number; total: number } | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)

  const reset = useCallback(() => {
    setStep('upload')
    setFile(null)
    setPreviewUrl((old) => {
      if (old) URL.revokeObjectURL(old)
      return null
    })
    setCategoryId('')
    setExpenseNameId('')
    setDueDate(todayStr())
    setDueDateTouched(false)
    setStatus('agendado')
    setIncludeExtra(false)
    setTitle(null)
    setRows([])
    setRemoved([])
    setReading(false)
    setSaving(false)
    setTried(false)
    setError('')
    setResult(null)
  }, [])

  // Carregar categorias/despesas e resetar ao abrir
  useEffect(() => {
    if (!open) return
    reset()
    const supabase = createClient()
    Promise.all([
      supabase.from('categories').select('*').order('name'),
      supabase.from('expense_names').select('*').order('name'),
    ]).then(([catRes, expRes]) => {
      setCategories(catRes.data ?? [])
      setExpenseNames(expRes.data ?? [])
    })
  }, [open, reset])

  function selectFile(f: File | null | undefined) {
    if (!f) return
    if (!f.type.startsWith('image/')) {
      setError('Selecione um arquivo de imagem (JPG, PNG ou WEBP).')
      return
    }
    setError('')
    setFile(f)
    setPreviewUrl((old) => {
      if (old) URL.revokeObjectURL(old)
      return URL.createObjectURL(f)
    })
  }

  // Esc fecha; Ctrl+V cola imagem no passo de upload
  useEffect(() => {
    if (!open) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !reading && !saving) onClose()
    }
    function onPaste(e: ClipboardEvent) {
      if (step !== 'upload') return
      const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith('image/'))
      const f = item?.getAsFile()
      if (f) selectFile(f)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('paste', onPaste)
    }
  }, [open, step, reading, saving, onClose])

  function applyShortcut(s: Shortcut) {
    if (s.category_id) setCategoryId(s.category_id)
    if (s.expense_name_id) setExpenseNameId(s.expense_name_id)
    if (s.status) setStatus(s.status)
  }

  const commonError = !categoryId
    ? 'Selecione a categoria.'
    : !expenseNameId
      ? 'Selecione a despesa/fornecedor.'
      : !dueDate
        ? 'Informe o vencimento.'
        : ''

  async function handleRead() {
    setTried(true)
    setError('')
    if (!file) {
      setError('Envie uma imagem.')
      return
    }
    if (commonError) return

    setReading(true)
    setProgress(null)
    try {
      const res = await readListFromImage(file, setProgress)
      const entries = res.entries
      if (entries.length === 0) {
        setError('Nenhum lançamento foi identificado. Confira se a foto mostra as colunas NOME e VALOR e tente uma foto mais nítida.')
        return
      }
      setRows(entries.map((e) => ({ id: newRowId(), name: e.name, amount: amountToInput(e.amount), extra: e.extra })))
      setRemoved([])
      setTitle(res.title)
      if (res.periodStart && !dueDateTouched) setDueDate(res.periodStart)
      setTried(false)
      setStep('revisao')
    } catch (err) {
      console.error('[lote por imagem] erro no OCR', err)
      setError('Erro ao ler a imagem. Verifique a conexão (na primeira leitura o dicionário de português é baixado) e tente novamente.')
    } finally {
      setReading(false)
      setProgress(null)
    }
  }

  // Validação das linhas
  const parsedRows = rows.map((r) => {
    const amount = parseCurrencyInput(r.amount)
    return {
      ...r,
      amountNum: amount,
      validAmount: amount !== null && amount > 0,
      validName: r.name.trim() !== '',
    }
  })
  const total = parsedRows.reduce((s, r) => s + (r.validAmount ? (r.amountNum as number) : 0), 0)
  const invalidCount = parsedRows.filter((r) => !r.validAmount || !r.validName).length
  const reviewError =
    commonError ||
    (rows.length === 0 ? 'Nenhuma linha para lançar.' : '') ||
    (invalidCount
      ? `${invalidCount} ${invalidCount > 1 ? 'linhas precisam' : 'linha precisa'} de descrição e valor.`
      : '')

  function updateRow(id: string, patch: Partial<Row>) {
    setRows((cur) => cur.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  function removeRow(id: string) {
    const index = rows.findIndex((r) => r.id === id)
    if (index < 0) return
    setRemoved((cur) => [...cur, { row: rows[index], index }])
    setRows((cur) => cur.filter((r) => r.id !== id))
  }

  function undoRemove() {
    const last = removed[removed.length - 1]
    if (!last) return
    setRemoved((cur) => cur.slice(0, -1))
    setRows((cur) => {
      const next = [...cur]
      next.splice(Math.min(last.index, next.length), 0, last.row)
      return next
    })
  }

  function addRow() {
    setRows((cur) => [...cur, { id: newRowId(), name: '', amount: '', extra: '', isNew: true }])
  }

  function buildDescription(r: Row) {
    const name = r.name.trim()
    return includeExtra && r.extra ? `${name} — ${r.extra}` : name
  }

  async function handleSubmit() {
    setTried(true)
    setError('')
    if (reviewError) return

    setSaving(true)
    try {
      const res = await createExpensesBatch(
        parsedRows.map((r) => ({
          category_id: categoryId,
          expense_name_id: expenseNameId,
          amount: r.amountNum as number,
          due_date: dueDate,
          description: buildDescription(r),
          status,
          is_recurring: false,
        }))
      )
      if (!res.ok) {
        setError(res.error ?? 'Erro ao gravar os lançamentos.')
        return
      }
      setResult({ count: res.count ?? rows.length, total })
      setStep('feito')
      onSuccess(dueDate)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gravar os lançamentos.')
    } finally {
      setSaving(false)
    }
  }

  if (!open) return null

  const categoryName = categories.find((c) => c.id === categoryId)?.name ?? '—'
  const expenseName = expenseNames.find((e) => e.id === expenseNameId)?.name ?? '—'
  const stepIndex = step === 'upload' ? 1 : step === 'revisao' ? 2 : 3

  // ---------- Blocos reutilizados ----------
  const commonFields = (
    <>
      {shortcuts.length > 0 && (
        <div>
          <p className="text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">Atalhos</p>
          <div className="flex flex-wrap gap-1.5">
            {shortcuts.map((s) => {
              const active =
                !!s.category_id && s.category_id === categoryId && !!s.expense_name_id && s.expense_name_id === expenseNameId
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => applyShortcut(s)}
                  className={cn(
                    'px-2.5 py-1 text-xs font-medium rounded-lg transition-colors',
                    active
                      ? 'bg-blue-600 text-white'
                      : 'bg-blue-50 text-blue-600 dark:bg-blue-950 dark:text-blue-400 hover:bg-blue-100'
                  )}
                >
                  {s.name}
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div>
        <label className={labelCls}>Categoria *</label>
        <select
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          className={cn(inputCls, tried && !categoryId && 'border-red-400 dark:border-red-500')}
        >
          <option value="">Selecionar...</option>
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>

      <div>
        <label className={labelCls}>Despesa / Fornecedor *</label>
        <select
          value={expenseNameId}
          onChange={(e) => setExpenseNameId(e.target.value)}
          className={cn(inputCls, tried && !expenseNameId && 'border-red-400 dark:border-red-500')}
        >
          <option value="">Selecionar...</option>
          {expenseNames.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </div>

      <div>
        <label className={labelCls}>Vencimento *</label>
        <input
          type="date"
          value={dueDate}
          onChange={(e) => { setDueDate(e.target.value); setDueDateTouched(true) }}
          className={cn(inputCls, tried && !dueDate && 'border-red-400 dark:border-red-500')}
        />
      </div>

      <div>
        <label className={labelCls}>Status</label>
        <div className="flex gap-1.5">
          {(['aberto', 'agendado', 'pago'] as ExpenseStatus[]).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatus(s)}
              className={cn(
                'flex-1 py-1.5 text-xs font-medium rounded-lg border transition-colors',
                status === s
                  ? s === 'aberto' ? 'bg-red-500 text-white border-red-500'
                    : s === 'agendado' ? 'bg-yellow-500 text-white border-yellow-500'
                    : 'bg-green-500 text-white border-green-500'
                  : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'
              )}
            >
              {STATUS_LABELS[s]}
            </button>
          ))}
        </div>
      </div>
    </>
  )

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-start justify-center p-4 sm:p-8 overflow-y-auto"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !reading && !saving) onClose() }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Lançamento em lote por imagem"
        className="w-full max-w-6xl bg-white dark:bg-gray-900 rounded-2xl shadow-2xl overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center gap-4 px-6 py-4 border-b border-gray-100 dark:border-gray-800">
          <div className="flex-1 min-w-[240px]">
            <h3 className="font-semibold text-gray-900 dark:text-white">Lançamento em lote por imagem</h3>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              Uma imagem → vários lançamentos com a mesma categoria, despesa e data
            </p>
          </div>
          <ol className="flex gap-3 text-xs font-medium">
            {['Imagem', 'Revisar', 'Concluído'].map((label, i) => {
              const n = i + 1
              const state = n === stepIndex ? 'current' : n < stepIndex ? 'done' : 'todo'
              return (
                <li
                  key={label}
                  className={cn(
                    'flex items-center gap-1.5',
                    state === 'current' ? 'text-blue-600 dark:text-blue-400'
                      : state === 'done' ? 'text-green-600 dark:text-green-400'
                      : 'text-gray-500 dark:text-gray-400'
                  )}
                >
                  <span
                    className={cn(
                      'w-5 h-5 rounded-full inline-flex items-center justify-center text-[11px]',
                      state === 'current' ? 'bg-blue-600 text-white'
                        : state === 'done' ? 'bg-green-600 text-white'
                        : 'bg-gray-100 dark:bg-gray-800 text-gray-500'
                    )}
                  >
                    {n}
                  </span>
                  {label}
                </li>
              )
            })}
          </ol>
          <button
            type="button"
            aria-label="Fechar"
            onClick={onClose}
            disabled={reading || saving}
            className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg transition-colors disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </div>

        {/* ===== PASSO 1: UPLOAD ===== */}
        {step === 'upload' && (
          <div className="flex flex-wrap gap-6 p-6">
            <div className="flex-[999_1_420px] min-w-0">
              {!file ? (
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => { e.preventDefault(); setDragOver(false); selectFile(e.dataTransfer.files?.[0]) }}
                  className={cn(
                    'border-2 border-dashed rounded-2xl px-6 py-14 flex flex-col items-center gap-3 text-center transition-colors',
                    dragOver
                      ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30'
                      : 'border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/10'
                  )}
                >
                  <div className="w-14 h-14 rounded-2xl bg-blue-100 dark:bg-blue-950 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                    <Upload size={26} />
                  </div>
                  <p className="font-semibold text-gray-900 dark:text-white">Arraste a foto da lista aqui</p>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    JPG, PNG ou WEBP · também dá para colar com Ctrl+V
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-1 px-4 py-2.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-xl transition-colors"
                  >
                    Selecionar imagem
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => { selectFile(e.target.files?.[0]); e.target.value = '' }}
                  />
                </div>
              ) : (
                <div className="border border-gray-200 dark:border-gray-700 rounded-2xl p-4 flex gap-4 items-start">
                  {previewUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={previewUrl}
                      alt="Imagem enviada"
                      className="w-40 h-64 object-cover object-top rounded-lg border border-gray-200 dark:border-gray-700"
                    />
                  )}
                  <div className="flex flex-col gap-2 min-w-0">
                    <p className="font-semibold text-sm text-gray-900 dark:text-white break-all">{file.name}</p>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      Imagem pronta. A leitura é feita aqui no navegador e identifica cada linha com <strong className="text-gray-900 dark:text-white">nome</strong> e{' '}
                      <strong className="text-gray-900 dark:text-white">valor</strong>.
                    </p>
                    <button
                      type="button"
                      onClick={() => { setFile(null); setPreviewUrl((old) => { if (old) URL.revokeObjectURL(old); return null }) }}
                      disabled={reading}
                      className="self-start text-sm text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-50"
                    >
                      Trocar imagem
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex-[1_1_300px] flex flex-col gap-3.5">
              <p className="text-sm font-semibold text-gray-900 dark:text-white">Dados aplicados a todos os lançamentos</p>
              {commonFields}
              {((tried && commonError) || error) && (
                <p className="text-xs text-red-600 dark:text-red-400">{error || commonError}</p>
              )}
              <button
                type="button"
                onClick={handleRead}
                disabled={reading}
                className="mt-1 w-full py-2.5 text-sm font-medium rounded-xl bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 flex items-center justify-center gap-2 transition-colors"
              >
                {reading && <Loader2 size={14} className="animate-spin" />}
                {!reading
                  ? 'Identificar lançamentos'
                  : progress?.stage === 'lendo'
                    ? `Lendo imagem… ${progress.percent}%`
                    : 'Preparando leitura…'}
              </button>
            </div>
          </div>
        )}

        {/* ===== PASSO 2: REVISÃO ===== */}
        {step === 'revisao' && (
          <div className="flex flex-wrap">
            {/* Esquerda: imagem + dados comuns */}
            <div className="flex-[1_1_280px] lg:max-w-[340px] p-5 border-r border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900 flex flex-col gap-3.5">
              <div className="flex gap-3 items-start">
                {previewUrl && (
                  <a href={previewUrl} target="_blank" rel="noreferrer" title="Abrir imagem em nova aba">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={previewUrl}
                      alt="Imagem enviada"
                      className="w-[72px] h-28 object-cover object-top rounded-lg border border-gray-200 dark:border-gray-700"
                    />
                  </a>
                )}
                <div className="text-xs text-gray-500 dark:text-gray-400 flex flex-col gap-1 min-w-0">
                  <span className="text-sm font-semibold text-gray-900 dark:text-white">Título identificado</span>
                  <span className="break-words">{title || '—'}</span>
                  <button
                    type="button"
                    onClick={() => { setStep('upload'); setFile(null); setPreviewUrl((old) => { if (old) URL.revokeObjectURL(old); return null }); setTried(false); setError('') }}
                    className="self-start text-blue-600 dark:text-blue-400 hover:underline mt-1"
                  >
                    Trocar imagem
                  </button>
                </div>
              </div>
              <div className="h-px bg-gray-100 dark:bg-gray-800" />
              <p className="text-sm font-semibold text-gray-900 dark:text-white">Aplicar a todos</p>
              {commonFields}
              <label className="flex items-start gap-2 cursor-pointer text-xs text-gray-600 dark:text-gray-400">
                <input
                  type="checkbox"
                  checked={includeExtra}
                  onChange={(e) => setIncludeExtra(e.target.checked)}
                  className="w-4 h-4 mt-0.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                <span>Incluir CPF / PIX na descrição quando aparecerem na imagem</span>
              </label>
            </div>

            {/* Direita: linhas */}
            <div className="flex-[999_1_520px] min-w-0 flex flex-col">
              <div className="px-6 py-3.5 flex flex-wrap gap-2 items-center justify-between border-b border-gray-100 dark:border-gray-800">
                <p className="text-sm text-gray-900 dark:text-white">
                  <strong>{rows.length} {rows.length === 1 ? 'lançamento identificado' : 'lançamentos identificados'}</strong>{' '}
                  <span className="text-gray-500 dark:text-gray-400">· confira e corrija antes de lançar</span>
                </p>
                {removed.length > 0 && (
                  <button
                    type="button"
                    onClick={undoRemove}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                  >
                    <Undo2 size={13} /> Desfazer exclusão ({removed.length})
                  </button>
                )}
              </div>

              <div className="overflow-auto max-h-[55vh]">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 z-10">
                    <tr className="bg-gray-50 dark:bg-gray-800/90 text-left text-xs text-gray-500 dark:text-gray-400">
                      <th className="pl-6 pr-2 py-2 font-medium w-8">#</th>
                      <th className="px-2 py-2 font-medium">Descrição (nome)</th>
                      <th className="px-2 py-2 font-medium w-36">Valor (R$)</th>
                      <th className="pl-2 pr-6 py-2 w-12" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                    {parsedRows.map((r, i) => {
                      const showErr = tried || r.isNew
                      return (
                        <tr key={r.id} className="align-top hover:bg-gray-50/60 dark:hover:bg-gray-800/30">
                          <td className="pl-6 pr-2 pt-4 text-xs text-gray-500 dark:text-gray-400">{i + 1}</td>
                          <td className="px-2 py-2">
                            <input
                              type="text"
                              aria-label={`Descrição da linha ${i + 1}`}
                              value={r.name}
                              onChange={(e) => updateRow(r.id, { name: e.target.value })}
                              placeholder="Nome"
                              className={cn(inputCls, 'font-medium', showErr && !r.validName && 'border-red-400 dark:border-red-500')}
                            />
                            {r.extra && (
                              <p
                                className={cn(
                                  'text-xs mt-1 mx-0.5',
                                  includeExtra ? 'text-blue-600 dark:text-blue-400' : 'text-gray-500 dark:text-gray-500 line-through'
                                )}
                              >
                                {r.extra}
                              </p>
                            )}
                          </td>
                          <td className="px-2 py-2">
                            <input
                              type="text"
                              inputMode="decimal"
                              aria-label={`Valor da linha ${i + 1}`}
                              value={r.amount}
                              onChange={(e) => updateRow(r.id, { amount: e.target.value.replace(/[^\d.,-]/g, '') })}
                              placeholder="0,00"
                              className={cn(inputCls, 'text-right', showErr && !r.validAmount && 'border-red-400 dark:border-red-500')}
                            />
                          </td>
                          <td className="pl-2 pr-6 py-2">
                            <button
                              type="button"
                              aria-label={`Excluir linha ${i + 1}`}
                              title="Excluir linha"
                              onClick={() => removeRow(r.id)}
                              className="p-2 text-gray-400 hover:text-red-500 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors"
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
                <button
                  type="button"
                  onClick={addRow}
                  className="mx-6 my-3 flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-blue-600 dark:text-blue-400 border border-dashed border-gray-300 dark:border-gray-700 rounded-xl hover:bg-blue-50 dark:hover:bg-blue-950/30 transition-colors"
                >
                  <Plus size={14} /> Adicionar linha que não foi lida
                </button>
              </div>

              <div className="mt-auto border-t border-gray-100 dark:border-gray-800 px-6 py-3.5 flex flex-wrap gap-3 items-center justify-between">
                <div className="text-sm text-gray-500 dark:text-gray-400">
                  {rows.length} {rows.length === 1 ? 'despesa' : 'despesas'} · Total{' '}
                  <strong className="text-base text-gray-900 dark:text-white">{formatCurrency(total)}</strong>
                  {((tried && reviewError) || error) && (
                    <p className="text-xs text-red-600 dark:text-red-400 mt-1">{error || reviewError}</p>
                  )}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={saving}
                    className="px-4 py-2.5 text-sm border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={saving}
                    className="px-5 py-2.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-xl flex items-center gap-2 transition-colors disabled:opacity-60"
                  >
                    {saving && <Loader2 size={14} className="animate-spin" />}
                    Lançar {rows.length} {rows.length === 1 ? 'despesa' : 'despesas'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ===== PASSO 3: CONCLUÍDO ===== */}
        {step === 'feito' && result && (
          <div className="px-6 py-14 flex flex-col items-center gap-3 text-center">
            <div className="w-14 h-14 rounded-full bg-green-100 dark:bg-green-900/30 text-green-600 dark:text-green-400 flex items-center justify-center">
              <CheckCircle2 size={30} />
            </div>
            <p className="text-lg font-semibold text-gray-900 dark:text-white">
              {result.count} {result.count === 1 ? 'despesa lançada' : 'despesas lançadas'}
            </p>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {expenseName} · {categoryName} · vencimento {formatDate(dueDate)} · {STATUS_LABELS[status]}
            </p>
            <p className="text-2xl font-bold text-gray-900 dark:text-white">{formatCurrency(result.total)}</p>
            <div className="flex gap-2 mt-2">
              <button
                type="button"
                onClick={reset}
                className="px-4 py-2.5 text-sm border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 rounded-xl hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
              >
                Lançar outra imagem
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-5 py-2.5 text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white rounded-xl transition-colors"
              >
                Ver lançamentos
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
