import type { EntryRow } from '@/data/types'
import { resultQualified, text } from './watersample'

export const MODULE = 'summary'
export const ENTITY = '年度汇总'
export const NAME = '年度汇总'
export const OPERATION_TERM = '确认记录'
export const FIELDS = [
  '汇总年份',
  '监测指标',
  '汇总人员',
  '登记编号',
  '负责人',
  '生效版本',
  '附注',
  '采用状态',
  '采用版本',
  '换版回执',
  '采用登记编号',
  '采用时间',
  '本轮结论',
  '已签历史',
]
export const REQUIRED_FIELDS = ['汇总年份', '监测指标', '汇总人员']
export const STATUS_ORDER = ['草稿', '待确认', '已确认', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  确认记录: '已确认',
  提交确认: '待确认',
  撤回记录: '已撤回',
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export const ADOPTION_ORDER = ['未采用', '采用中', '已采用', '已取消']
export const ADOPTION_KEY = '采用状态'
export const VERSION_KEY = '采用版本'
export const RECEIPT_KEY = '换版回执'

export type AdoptionDecision = {
  mode: 'normal' | 'merge' | 'replace' | 'locked' | 'invalid' | 'cancelled'
  canAdopt: boolean
  message: string
}

/**
 * 判断本年度的原申请能否把合格复测并入同一轮。
 * - 原检测在确认前撤回、复测合格：并入本轮（同一份回执，只生成一个有效结论）。
 * - 原检测已经采用：必须取消本轮用件并重发。
 * - 年报已经完成：按原回执保留先前实际采用的检测版本。
 * - 原结果无效或复测不合格：不能入新年报。
 */
export function evaluateAdoption(
  summary: EntryRow,
  receipt: EntryRow,
  original?: EntryRow,
  retest?: EntryRow,
): AdoptionDecision {
  const adoptionStatus = text(summary, ADOPTION_KEY) || '未采用'
  const receiptStatus = text(receipt, 'status')
  const qualified = resultQualified(text(receipt, '复测结果'))
  const originalInvalid =
    text(original, 'status') === '无效' ||
    text(original, '结果有效性') === '无效' ||
    text(original, 'status') === '已失效'
  const retestMissing = Boolean(original) && !retest && receiptStatus !== '结论生效'

  if (receiptStatus === '已失效' || originalInvalid || !qualified || retestMissing) {
    return {
      mode: 'invalid',
      canAdopt: false,
      message: '原水样无效结果不能入新年报；同采样编号另一日的记录可继续办理。',
    }
  }

  if (text(summary, 'status') === '已确认' && adoptionStatus === '已采用') {
    if (text(summary, RECEIPT_KEY) === text(receipt, '回执编号')) {
      return {
        mode: 'locked',
        canAdopt: false,
        message: '已经完成的年报按原回执保留先前实际采用的检测版本，本次回执已在该年报生效。',
      }
    }
    return {
      mode: 'locked',
      canAdopt: false,
      message: '已经完成的年报按原回执保留先前实际采用的检测版本，不随新的水质换版回执调整。',
    }
  }

  if (adoptionStatus === '已采用') {
    return {
      mode: 'replace',
      canAdopt: false,
      message: '原检测已在本轮采用；须取消本轮用件并重发，不能直接换成合格复测。',
    }
  }

  if (adoptionStatus === '已取消') {
    return {
      mode: 'cancelled',
      canAdopt: true,
      message: '本轮用件已取消，可按新回执重发并在本年度继续采用。',
    }
  }

  const originalWithdrawnBeforeConfirm =
    text(original, 'status') === '已撤回' ||
    text(original, 'status') === '已归档' ||
    text(original, '原样状态') === '原样归档'
  if (originalWithdrawnBeforeConfirm) {
    return {
      mode: 'merge',
      canAdopt: true,
      message: '原检测在确认前撤回，合格复测可并入本轮，只生成一个可供当次汇总的有效检测结论。',
    }
  }

  return {
    mode: 'normal',
    canAdopt: true,
    message: '可将合格复测纳入本轮年度采用。',
  }
}

export function appendHistory(history: string, entry: string): string {
  const lines = (history || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  lines.push(entry)
  return lines.join('\n')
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
    byAdoption: Object.fromEntries(
      ADOPTION_ORDER.map((status) => [
        status,
        rows.filter((row) => (text(row, ADOPTION_KEY) || '未采用') === status).length,
      ]),
    ),
  }
}
