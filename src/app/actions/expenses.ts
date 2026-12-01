'use server'

import { createClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'
import { Expense, ExpenseStatus } from '@/lib/types'

export interface CreateExpenseInput {
  category_id?: string | null
  expense_name_id?: string | null
  amount: number
  due_date: string
  description?: string | null
  status?: ExpenseStatus
  is_recurring?: boolean
  recurring_expense_id?: string | null
}

export async function getExpenses(month: number, year: number): Promise<Expense[]> {
  const supabase = await createClient()
  const startDate = `${year}-${String(month).padStart(2, '0')}-01`
  const endDate = new Date(year, month, 0).toISOString().split('T')[0]

  const { data, error } = await supabase
    .from('expenses')
    .select(`
      *,
      categories(id, name),
      expense_names(id, name)
    `)
    .gte('due_date', startDate)
    .lte('due_date', endDate)
    .order('due_date', { ascending: true })

  if (error) throw error
  return data ?? []
}

export async function getAllExpenses(filters?: {
  month?: number
  year?: number
  status?: ExpenseStatus
  category_id?: string
}): Promise<Expense[]> {
  const supabase = await createClient()
  let query = supabase
    .from('expenses')
    .select(`
      *,
      categories(id, name),
      expense_names(id, name)
    `)
    .order('due_date', { ascending: false })

  if (filters?.month && filters?.year) {
    const startDate = `${filters.year}-${String(filters.month).padStart(2, '0')}-01`
    const endDate = new Date(filters.year, filters.month, 0).toISOString().split('T')[0]
    query = query.gte('due_date', startDate).lte('due_date', endDate)
  }

  if (filters?.status) {
    query = query.eq('status', filters.status)
  }

  if (filters?.category_id) {
    query = query.eq('category_id', filters.category_id)
  }

  const { data, error } = await query
  if (error) throw error
  return data ?? []
}

/**
 * Garante que os campos obrigatórios de um lançamento foram preenchidos
 * (categoria, despesa/fornecedor, valor e data de vencimento). A descrição
 * continua opcional. Validado no servidor para não depender só do formulário.
 */
function assertRequiredExpenseFields(input: {
  category_id?: string | null
  expense_name_id?: string | null
  amount?: number
  due_date?: string
}) {
  if (!input.category_id) throw new Error('Categoria é obrigatória.')
  if (!input.expense_name_id) throw new Error('Despesa/Fornecedor é obrigatória.')
  if (input.amount === undefined || input.amount === null || isNaN(input.amount) || input.amount <= 0) {
    throw new Error('Informe um valor válido.')
  }
  if (!input.due_date) throw new Error('Data de vencimento é obrigatória.')
}

export async function createExpense(input: CreateExpenseInput): Promise<Expense> {
  assertRequiredExpenseFields(input)

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Não autenticado')

  const { data, error } = await supabase
    .from('expenses')
    .insert({
      ...input,
      user_id: user.id,
      status: input.status ?? 'agendado',
    })
    .select(`
      *,
      categories(id, name),
      expense_names(id, name)
    `)
    .single()

  if (error) throw error
  revalidatePath('/')
  return data
}

export interface CreateExpensesBatchResult {
  ok: boolean
  error?: string
  count?: number
}

/**
 * Cria vários lançamentos de uma vez (ex.: lançamento em lote a partir de imagem).
 * Valida todos antes de gravar; se algum for inválido, nada é gravado.
 */
export async function createExpensesBatch(inputs: CreateExpenseInput[]): Promise<CreateExpensesBatchResult> {
  if (!inputs.length) return { ok: false, error: 'Nenhum lançamento para gravar.' }
  if (inputs.length > 200) return { ok: false, error: 'Máximo de 200 lançamentos por lote.' }

  try {
    inputs.forEach((input, i) => {
      try {
        assertRequiredExpenseFields(input)
      } catch (err) {
        throw new Error(`Linha ${i + 1}: ${err instanceof Error ? err.message : 'inválida'}`)
      }
    })
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Dados inválidos.' }
  }

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, error: 'Não autenticado' }

  const { error } = await supabase.from('expenses').insert(
    inputs.map((input) => ({
      ...input,
      user_id: user.id,
      status: input.status ?? 'agendado',
    }))
  )

  if (error) return { ok: false, error: error.message }
  revalidatePath('/')
  return { ok: true, count: inputs.length }
}

export async function updateExpense(id: string, input: Partial<CreateExpenseInput> & { paid_date?: string | null }): Promise<void> {
  assertRequiredExpenseFields(input)

  const supabase = await createClient()
  const { error } = await supabase
    .from('expenses')
    .update(input)
    .eq('id', id)

  if (error) throw error
  revalidatePath('/')
}

export async function updateExpenseStatus(id: string, status: ExpenseStatus): Promise<void> {
  const supabase = await createClient()
  const updates: { status: ExpenseStatus; paid_date?: string | null } = { status }

  if (status === 'pago') {
    updates.paid_date = new Date().toISOString().split('T')[0]
  } else {
    updates.paid_date = null
  }

  const { error } = await supabase
    .from('expenses')
    .update(updates)
    .eq('id', id)

  if (error) throw error
  revalidatePath('/')
}

export async function updateMultipleExpenseStatus(ids: string[], status: ExpenseStatus): Promise<void> {
  const supabase = await createClient()
  const updates: { status: ExpenseStatus; paid_date?: string | null } = { status }

  if (status === 'pago') {
    updates.paid_date = new Date().toISOString().split('T')[0]
  } else {
    updates.paid_date = null
  }

  const { error } = await supabase
    .from('expenses')
    .update(updates)
    .in('id', ids)

  if (error) throw error
  revalidatePath('/')
}

export async function deleteExpense(id: string): Promise<void> {
  const supabase = await createClient()
  const { error } = await supabase.from('expenses').delete().eq('id', id)
  if (error) throw error
  revalidatePath('/')
}

export async function getNotifications(): Promise<Expense[]> {
  const supabase = await createClient()
  const now = new Date()
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000)
  const todayStr = now.toISOString().split('T')[0]
  const tomorrowStr = tomorrow.toISOString().split('T')[0]

  const { data, error } = await supabase
    .from('expenses')
    .select(`
      *,
      categories(id, name),
      expense_names(id, name)
    `)
    .eq('status', 'aberto')
    .gte('due_date', todayStr)
    .lte('due_date', tomorrowStr)
    .order('due_date')

  if (error) throw error
  return data ?? []
}
