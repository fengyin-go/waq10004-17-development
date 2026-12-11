import type { EntryRow } from '@/data/types'

export const MODULE = 'watersample'
export const ENTITY = '水样记录'
export const NAME = '水样记录'
export const OPERATION_TERM = '确认记录'
export const FIELDS = [
  '采样点编号',
  'pH值',
  '溶解氧',
  '采样时间',
  '登记编号',
  '负责人',
  '生效版本',
  '附注',
  '复检状态',
  '原样状态',
  '原样pH值',
  '原样采样时间',
  '复测pH值',
  '复测时间',
  '复测结果',
  '复检回执',
  '结果有效性',
  '撤回时间',
  '确认时间',
  '结论生效时间',
]
export const REQUIRED_FIELDS = ['采样点编号', 'pH值', '溶解氧']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '复测待审', '已归档', '无效', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  确认记录: '已确认',
  提交确认: '待确认',
  撤回记录: '已撤回',
  确认复测: '已确认',
  标记无效: '无效',
}

/** 复检状态值（与主状态相互独立，保留完整的复检轨迹）。 */
export const RECHECK_ORDER = ['未复检', '复测待审', '结论生效', '已取消', '已失效']
export const RETEST_STATUS = '复测待审'
export const ARCHIVED_STATUS = '已归档'
export const INVALID_STATUS = '无效'
export const CONCLUSION_STATUS = '结论生效'
export const RECEIPT_STORE = 'waterReceipts'

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function text(row: EntryRow | undefined, field: string): string {
  if (!row) return ''
  const value = row[field]
  return value === undefined || value === null ? '' : String(value)
}

export function revisionOf(row: EntryRow | undefined): number {
  return Number(row?.revision ?? 0) || 0
}

export function nowText(date = new Date()): string {
  const pad = (part: number) => String(part).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}

export function dateOnly(value: string): string {
  return (value || '').trim().slice(0, 10)
}

/** 合格判定：不合格、无效或明确标记无效的复测不能进入年度汇总。 */
export function resultQualified(result: string): boolean {
  const value = (result || '').trim()
  return value !== '不合格' && value !== '无效' && value !== '失效'
}

export function phValid(value: string): boolean {
  const number = Number((value || '').trim())
  return Number.isFinite(number) && number >= 0 && number <= 14
}

export function receiptNoFor(original: EntryRow, sequence = 1): string {
  const point = text(original, '采样点编号').replace(/[^\w-]+/g, '') || `W${String(original.id)}`
  const year = dateOnly(text(original, '采样时间')) .slice(0, 4) || String(new Date().getFullYear())
  return `HZ-${year}-${point}-R${sequence}`
}

export function makeReceiptId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

export function makeRetestRegistration(original: EntryRow, existing: EntryRow[]): string {
  const base = text(original, '登记编号') || text(original, '采样点编号') || `W${original.id}`
  let sequence = 1
  let candidate = `${base}-复测${sequence}`
  while (existing.some((row) => text(row, '登记编号') === candidate)) {
    sequence += 1
    candidate = `${base}-复测${sequence}`
  }
  return candidate
}

/** 跟踪面板上的三个可核结果：原样归档、复测实际确认、汇总采用状态。 */
export function reinspectionOutcome(
  original: EntryRow | undefined,
  retest: EntryRow | undefined,
  receipt: EntryRow | undefined,
  summary?: EntryRow | undefined,
) {
  return {
    originalArchived: Boolean(original && (text(original, '原样状态') === '原样归档' || text(original, 'status') === ARCHIVED_STATUS)),
    retestConfirmed: Boolean(retest && text(retest, 'status') === '已确认'),
    receiptEffective: Boolean(receipt && text(receipt, 'status') === CONCLUSION_STATUS),
    adoptionStatus: text(summary, '采用状态') || '未采用',
    adoptionVersion: text(summary, '采用版本'),
    completedReportLocked: Boolean(summary && text(summary, 'status') === '已确认' && text(summary, '采用状态') === '已采用'),
  }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
    byRecheck: Object.fromEntries(
      RECHECK_ORDER.map((status) => [status, rows.filter((row) => text(row, '复检状态') === status).length]),
    ),
  }
}
