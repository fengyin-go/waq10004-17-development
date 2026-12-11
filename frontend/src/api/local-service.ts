import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, rowById, saveRows, saveRowsBatch } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import { normalizeWaterRow } from './watersample-service'
import { RECEIPT_STORE, CONCLUSION_STATUS, nowText, text } from '@/domain/watersample'
import { adoptReceipt, cancelRound, confirmRetest, invalidateResult, reissueReceipt, withdrawAndRegisterRetest } from './watersample-service'
import { appendHistory } from '@/domain/summary'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}, page = 1, size = 0): PageResult {
  const all = listRows(key)
  const matched = filterRows(all, filters)
  const total = matched.length
  const pageSize = size > 0 ? size : total
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const current = Math.min(Math.max(1, page), pageCount)
  const start = (current - 1) * pageSize
  return {
    items: pageSize > 0 ? matched.slice(start, start + pageSize) : matched,
    total,
    page: current,
    size: pageSize,
  }
}

/** 水样记录 / 年度汇总在列表里补上复检态与采用态的默认值，旧数据也能直接读。 */
export function listEntriesNormalized(
  key: string,
  filters: Record<string, string> = {},
  page = 1,
  size = 0,
): PageResult {
  const result = listEntries(key, filters, page, size)
  if (key === 'watersample') {
    return { ...result, items: result.items.map(normalizeWaterRow) }
  }
  return result
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  const seeds: Record<string, Record<string, string>> = {
    watersample: {
      复检状态: '未复检',
      原样状态: '正常',
      记录角色: '原样',
      结果有效性: '待定',
      原样pH值: values['pH值']?.trim() ?? '',
      原样采样时间: values['采样时间']?.trim() ?? '',
      复测pH值: '',
      复测时间: '',
      复检回执: '',
    },
    summary: { 采用状态: '未采用', 采用版本: '', 换版回执: '', 已签历史: '' },
  }
  Object.assign(entry, seeds[key] ?? {})
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  if (key === 'watersample') {
    return runWaterAction(id, action)
  }
  if (key === 'summary') {
    return runSummaryAction(id, action)
  }
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

/** 水样记录的复检流转：原样撤回 / 复测登记 / 复测确认 / 结果无效。 */
export function runWaterAction(id: number, action: string): ActionResult {
  if (action === '复测登记') {
    return withdrawAndRegisterRetest(id)
  }
  if (action === '确认复测') {
    const row = rowById('watersample', id)
    if (!row) return { ok: false, message: `没有找到编号为 ${id} 的水样记录` }
    if (text(row, '记录角色') === '复测') {
      const receiptNo = text(row, '复检回执')
      const original = listRows('watersample').find(
        (item) => text(item, '记录角色') !== '复测' && text(item, '复检回执') === receiptNo,
      )
      if (!original) return { ok: false, message: `复测 ${receiptNo} 没有对应的原水样` }
      return confirmRetest(Number(original.id), id)
    }
    return confirmRetest(id)
  }
  if (action === '标记无效') {
    return invalidateResult(id)
  }

  // 撤销西岸的原水样：仅本行归档，不新增水质复检回执；再次确认可从已撤回恢复已确认。
  const rows = listRows('watersample')
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的水样记录` }
  const row = rows[index]
  const status = text(row, 'status')
  const receiptNo = text(row, '复检回执')

  if (action === '撤回记录') {
    if (text(row, '记录角色') === '复测') {
      return { ok: false, message: '复测记录须保留实际确认痕迹，不能直接撤回；请标记无效或取消回执' }
    }
    // 原样已经进入复检流程（归档 / 待审 / 结论生效）时，不能再被普通撤回复活或覆盖。
    const lifecycle = text(row, '复检状态')
    if (text(row, '原样状态') === '原样归档' || lifecycle === '复测待审' || lifecycle === '结论生效') {
      return { ok: false, message: '原样已进入复检流程，不能按普通撤回覆盖；请走复测登记或年度汇总回执' }
    }
    if (status === '已撤回') {
      return { ok: false, message: '原样已经撤回归档，不能重复撤回；如需恢复请执行确认记录' }
    }
    const receipts = listRows(RECEIPT_STORE)
    saveRowsBatch({
      watersample: rows.map((item, i) =>
        i === index
          ? {
              ...item,
              status: '已撤回',
              pending: false,
              abnormal: true,
              原样状态: '已撤回',
              复检状态: text(item, '复检状态') || '未复检',
              撤回时间: nowText(),
              updated: Date.now(),
            }
          : item,
      ),
      // 原样撤回不产生新的复检回执；若已有待审回执，回执一并作废。
      [RECEIPT_STORE]: receiptNo
        ? receipts.map((receipt) =>
            text(receipt, '回执编号') === receiptNo && text(receipt, 'status') !== CONCLUSION_STATUS
              ? { ...receipt, status: '已取消', pending: true, updated: Date.now() }
              : receipt,
          )
        : receipts,
    })
    return { ok: true, message: '原水样已撤回归档，未新增水质复检回执' }
  }

  if (action === '确认记录') {
    if (status === '已确认') {
      return { ok: false, message: '记录已是「已确认」，不需要重复确认' }
    }
    if (status === '已撤回') {
      // 已有生效结论（年度汇总已采用 / 结论生效）时只能由回执流程推进，不重新打开原确认。
      if (text(row, '复检状态') === CONCLUSION_STATUS || text(row, '汇总采用状态') === '已采用') {
        return { ok: false, message: '该原样已有生效的复检结论，不能重新打开原确认；请按换版回执办理' }
      }
      // 从原确认重新取得已确认：撤销复测待审的中间态，保证只有一个有效结论。
      const retests = rows.filter(
        (item) => text(item, '记录角色') === '复测' && text(item, '复检回执') === receiptNo,
      )
      const receipts = listRows(RECEIPT_STORE)
      saveRowsBatch({
        watersample: rows.map((item, i) => {
          if (i === index) {
            return {
              ...item,
              status: '已确认',
              pending: false,
              abnormal: false,
              原样状态: '正常',
              复检状态: '未复检',
              结论生效时间: '',
              updated: Date.now(),
            }
          }
          if (retests.some((retest) => Number(retest.id) === Number(item.id))) {
            return { ...item, status: '已撤回', pending: false, 复检状态: '已取消', updated: Date.now() }
          }
          return item
        }),
        [RECEIPT_STORE]: receiptNo
          ? receipts.map((receipt) =>
              text(receipt, '回执编号') === receiptNo && text(receipt, 'status') !== CONCLUSION_STATUS
                ? { ...receipt, status: '已取消', pending: false, updated: Date.now() }
                : receipt,
            )
          : receipts,
      })
      return { ok: true, message: '已从原确认重新取得「已确认」' }
    }
    if (status === '复测待审') {
      if (text(row, '记录角色') === '复测') {
        return confirmRetest(id)
      }
      return { ok: false, message: '复测待审的原样请执行「确认复测」' }
    }
    if (status === '无效') {
      return { ok: false, message: '无效结果不能直接确认，须先撤回或另日重新采样' }
    }
  }

  const target = domainFor('watersample').actionTarget(action)
  if (!target) return { ok: false, message: `水样记录没有登记「${action}」这个动作` }
  const lastStatus = '已撤回'
  saveRowsBatch({
    watersample: rows.map((item, i) =>
      i === index
        ? {
            ...item,
            status: target,
            pending: target !== lastStatus && target !== '已确认',
            abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
            updated: Date.now(),
          }
        : item,
    ),
  })
  return { ok: true, message: `水样记录已${action}，当前状态「${target}」` }
}

/** 年度汇总：按水质换版回执办理本年采用 / 取消本轮用件 / 重发回执。 */
export function runSummaryAction(id: number, action: string, receiptNo?: string): ActionResult {
  if (action === '按回执采用' || action === '按交换回执采用') {
    const row = rowById('summary', id)
    const chosen = (receiptNo || text(row, '换版回执')).trim()
    if (!chosen) return { ok: false, message: '请指定要采用的水质换版回执' }
    return adoptReceipt(id, chosen)
  }
  if (action === '取消本轮用件') {
    return cancelRound(id)
  }
  if (action === '重发回执') {
    const chosen = (receiptNo || '').trim()
    if (!chosen) return { ok: false, message: '请指定重发的水质换版回执' }
    return reissueReceipt(id, chosen)
  }

  const rows = listRows('summary')
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的年度汇总` }
  if (action === '确认记录') {
    const row = rows[index]
    if (text(row, '采用状态') === '已采用') {
      const stamp = nowText()
      const next = [...rows]
      next[index] = {
        ...row,
        status: '已确认',
        pending: false,
        abnormal: false,
        已签历史: appendHistory(
          text(row, '已签历史'),
          `${stamp} 年报确认，按原回执 ${text(row, '换版回执')} 保留检测版本 ${text(row, '采用版本')}`,
        ),
        updated: Date.now(),
      }
      saveRows('summary', next)
      return { ok: true, message: '年报已完成，按原回执保留先前实际采用的检测版本' }
    }
  }
  const target = domainFor('summary').actionTarget(action)
  if (!target) return { ok: false, message: `年度汇总没有登记「${action}」这个动作` }
  const lastStatus = '已撤回'
  const next = [...rows]
  next[index] = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
    updated: Date.now(),
  }
  saveRows('summary', next)
  return { ok: true, message: `年度汇总已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}


export function getOverview() {
  const all = allRows()
  const plots = all['plot'] || []
  const quadrats = all['quadrat'] || []
  const wildlifes = all['wildlife'] || []
  const summaries = all['summary'] || []
  const species = [...new Set(wildlifes.map(w => w['物种名称']).filter(Boolean))]
  return {
    totalPlots: plots.length,
    confirmedPlots: plots.filter(p => p.status === '已确认').length,
    pendingQuadrats: quadrats.filter(q => q.pending).length,
    speciesCount: species.length,
    summariesCompleted: summaries.filter(s => s.status === '已确认').length,
  }
}
