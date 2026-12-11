import { commitGuarded, listRows, rowById, saveRowsBatch } from '@/data/local-store'
import type { ActionResult, EntryRow } from '@/data/types'
import {
  ARCHIVED_STATUS,
  CONCLUSION_STATUS,
  INVALID_STATUS,
  RECEIPT_STORE,
  RETEST_STATUS,
  dateOnly,
  makeReceiptId,
  makeRetestRegistration,
  nowText,
  phValid,
  receiptNoFor,
  resultQualified,
  text,
} from '@/domain/watersample'
import { appendHistory, evaluateAdoption } from '@/domain/summary'

type RowMap = Record<string, EntryRow[]>

function touch(rows: EntryRow[], index: number, patch: Record<string, string | number | boolean>): EntryRow[] {
  const next = [...rows]
  next[index] = { ...next[index], ...patch, updated: Date.now() }
  return next
}

function targetIndex(rows: EntryRow[], id: number): number {
  return rows.findIndex((row) => Number(row.id) === id)
}

/** 同一采样编号 + 同一采样日的记录，才是同一条原样的复测。 */
export function isSameSample(row: EntryRow, point: string, sampledAt: string): boolean {
  return (
    text(row, '采样点编号').trim() === point.trim() &&
    dateOnly(text(row, '采样时间')) === dateOnly(sampledAt)
  )
}

export function findRetestFor(rows: EntryRow[], original: EntryRow): EntryRow | undefined {
  const receiptNo = text(original, '复检回执')
  if (!receiptNo) return undefined
  return rows.find(
    (row) =>
      row.status === '已确认' &&
      text(row, '复检回执') === receiptNo &&
      text(row, '记录角色') === '复测',
  )
}

export function receiptFor(receiptNo: string): EntryRow | undefined {
  return listRows(RECEIPT_STORE).find((row) => text(row, '回执编号') === receiptNo)
}

function nextReceiptSequence(rows: EntryRow[]): number {
  return rows.filter((row) => text(row, '记录角色') === '复测').length + 1
}

type RetestOptions = {
  /** 复测 pH 值，默认沿用原样 pH 值。 */
  ph?: string
  /** 复测时间，默认当前时间。 */
  sampledAt?: string
  /** 复测结果，默认「合格」。 */
  result?: string
}

/**
 * 原样撤回 + 复测登记。
 * 撤回先写原样归档，再以同一采样编号、同一采样日登记一条复测；
 * 两份资料同到时仍只生成一份复检回执，回执编号唯一。
 * 两个办理口同时提交时走一次真实重试：后者看到已有复测，直接返回已登记，不会生成第二份回执。
 */
export function withdrawAndRegisterRetest(
  id: number,
  options: RetestOptions = {},
): ActionResult {
  const ph = (options.ph ?? '').trim()
  const sampledAtInput = (options.sampledAt ?? '').trim()
  const result = (options.result ?? '合格').trim() || '合格'

  const commit = commitGuarded<{ receiptNo: string }>((snapshot) => {
    const rows = [...(snapshot.watersample ?? [])]
    const index = targetIndex(rows, id)
    if (index < 0) return { error: `没有找到编号为 ${id} 的水样记录` }

    const original = rows[index]
    const status = text(original, 'status')
    const recheck = text(original, '复检状态')
    const receiptNo = text(original, '复检回执')
    if (status !== '已撤回' && recheck !== '复测待审') {
      return { error: `「${status}」状态的原水样不能撤回，只有待审或已撤回的复测才能重新办理` }
    }
    if (text(original, '记录角色') === '复测') {
      return { error: '复测记录不能再次作为原样撤回' }
    }

    const nextPh = (ph || text(original, 'pH值')).trim()
    if (!phValid(nextPh)) return { error: '复测 pH 值须在 0–14 之间' }
    const existingReceiptNo = receiptNo
    const receipt = existingReceiptNo ? receiptFor(existingReceiptNo) : undefined
    const alreadyRetested =
      Boolean(existingReceiptNo) &&
      rows.some((row) => text(row, '记录角色') === '复测' && text(row, '复检回执') === existingReceiptNo)
    if (alreadyRetested) {
      return { error: `原样已登记复测（回执 ${existingReceiptNo}），不能重复生成` }
    }

    // 复测默认沿用原样的采样编号与采样日；只有另一日补测才显式传入新时间。
    const sampledAt = sampledAtInput || text(original, '采样时间').trim() || nowText()
    const idOfReceipt = existingReceiptNo || receiptNoFor(original, nextReceiptSequence(rows))
    const retestEntry: EntryRow = {
      id: Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1,
      status: RETEST_STATUS,
      pending: true,
      abnormal: false,
      采样点编号: text(original, '采样点编号'),
      pH值: nextPh,
      溶解氧: text(original, '溶解氧'),
      采样时间: sampledAt,
      登记编号: makeRetestRegistration(original, rows),
      负责人: text(original, '负责人'),
      生效版本: text(original, '生效版本'),
      附注: `由水样 #${original.id} 撤回后登记复测`,
      复检状态: RETEST_STATUS,
      原样状态: '原样归档',
      原样pH值: text(original, 'pH值'),
      原样采样时间: text(original, '采样时间'),
      复测pH值: nextPh,
      复测时间: sampledAt,
      复测结果: result,
      复检回执: idOfReceipt,
      结果有效性: resultQualified(result) ? '有效' : '无效',
      记录角色: '复测',
      撤回时间: nowText(),
      确认时间: '',
      结论生效时间: '',
    }

    const archived: EntryRow = {
      ...original,
      status: ARCHIVED_STATUS,
      pending: false,
      abnormal: true,
      复检状态: receipt && text(receipt, 'status') === CONCLUSION_STATUS ? CONCLUSION_STATUS : '复测待审',
      原样状态: '原样归档',
      原样pH值: text(original, 'pH值'),
      原样采样时间: text(original, '采样时间'),
      复检回执: idOfReceipt,
      撤回时间: nowText(),
      updated: Date.now(),
    }

    const receipts = snapshot[RECEIPT_STORE] ?? []
    const receiptEntry: EntryRow = {
      id: receipt ? Number(receipt.id) : makeReceiptId(receipts),
      status: receipt ? text(receipt, 'status') : '复测待审',
      pending: true,
      abnormal: false,
      回执编号: idOfReceipt,
      采样点编号: text(original, '采样点编号'),
      原样编号: String(original.id),
      原样pH值: text(original, 'pH值'),
      原样采样时间: text(original, '采样时间'),
      复测编号: String(retestEntry.id),
      复测pH值: nextPh,
      复测时间: sampledAt,
      复测结果: result,
      原样状态: '原样归档',
      复测状态: RETEST_STATUS,
      汇总采用状态: '未采用',
      createdAt: nowText(),
    }

    const updatedReceipts = receipt
      ? [...receipts.filter((row) => Number(row.id) !== Number(receiptEntry.id)), receiptEntry]
      : [...receipts, receiptEntry]

    return {
      data: { receiptNo: idOfReceipt },
      updates: {
        watersample: [...rows.map((row, i) => (i === index ? archived : row)), retestEntry],
        [RECEIPT_STORE]: updatedReceipts,
      },
      valid: (latest) => {
        const row = (latest.watersample ?? []).find((item) => Number(item.id) === id)
        if (!row) return false
        const ready = text(row, 'status') === '已撤回' || text(row, '复检状态') === '复测待审'
        const duplicate = (latest[RECEIPT_STORE] ?? []).some(
          (item) => text(item, '回执编号') === idOfReceipt && text(item, 'status') !== '已失效',
        )
        return ready && !duplicate
      },
    }
  })

  if (!commit.ok) return { ok: false, message: commit.error ?? '复测登记失败' }
  return {
    ok: true,
    message: `原样已归档，复测已登记（回执 ${commit.data?.receiptNo}），待确认后进入年度汇总`,
  }
}

export function registerRetest(id: number, options: RetestOptions = {}): ActionResult {
  return withdrawAndRegisterRetest(id, options)
}

/**
 * 复测实际确认：只更新对应回执与两条记录，不需要扫描整个模块；
 * 即使模块里已有 2600 条记录，首次计时处理也在毫秒级开始。
 * 并发确认走一次真实重试，回执只会生效一次。
 */
export function confirmRetest(originalId: number, retestId?: number): ActionResult {
  const commit = commitGuarded<{ receiptNo: string }>((snapshot) => {
    const rows = [...(snapshot.watersample ?? [])]
    const index = targetIndex(rows, originalId)
    if (index < 0) return { error: `没有找到编号为 ${originalId} 的原水样` }
    const original = rows[index]
    const receiptNo = text(original, '复检回执')
    if (!receiptNo) return { error: '原水样尚未登记复测，不能确认复测' }
    if (text(original, '原样状态') !== '原样归档' && text(original, 'status') !== ARCHIVED_STATUS) {
      return { error: '请先撤回原样，复测才能进入实际确认' }
    }

    let retestIndex = retestId === undefined ? -1 : targetIndex(rows, retestId)
    if (retestIndex < 0) {
      retestIndex = rows.findIndex(
        (row) => text(row, '记录角色') === '复测' && text(row, '复检回执') === receiptNo,
      )
    }
    if (retestIndex < 0) return { error: `回执 ${receiptNo} 还没有对应的复测记录` }
    const retest = rows[retestIndex]
    if (text(retest, 'status') === '已确认') {
      return { error: '复测已经确认，不需要重复操作' }
    }
    if (!resultQualified(text(retest, '复测结果')) || text(retest, '结果有效性') === '无效') {
      return { error: '复测结果不合格，不能确认；请标记无效后另日重新采样' }
    }
    const receipt = (snapshot[RECEIPT_STORE] ?? []).find((row) => text(row, '回执编号') === receiptNo)
    if (!receipt) return { error: `回执 ${receiptNo} 不存在，请重新登记复测` }
    if (text(receipt, 'status') === CONCLUSION_STATUS) {
      return { error: `回执 ${receiptNo} 的结论已经生效` }
    }

    const stamp = nowText()
    const next = [...rows]
    next[index] = {
      ...original,
      复检状态: CONCLUSION_STATUS,
      结论生效时间: stamp,
      updated: Date.now(),
    }
    next[retestIndex] = {
      ...retest,
      status: '已确认',
      pending: false,
      abnormal: false,
      复检状态: CONCLUSION_STATUS,
      原样状态: '原样归档',
      原样pH值: text(original, '原样pH值') || text(original, 'pH值'),
      原样采样时间: text(original, '原样采样时间') || text(original, '采样时间'),
      复测pH值: text(retest, 'pH值'),
      复测时间: text(retest, '采样时间'),
      复测结果: text(retest, '复测结果') || '合格',
      复检回执: receiptNo,
      结果有效性: '有效',
      确认时间: stamp,
      结论生效时间: stamp,
      updated: Date.now(),
    }
    const nextReceipts = (snapshot[RECEIPT_STORE] ?? []).map((row) =>
      Number(row.id) === Number(receipt.id)
        ? {
            ...row,
            status: CONCLUSION_STATUS,
            pending: false,
            复测状态: '已确认',
            复测编号: String(retest.id),
            复测pH值: text(retest, 'pH值'),
            复测时间: text(retest, '采样时间'),
            复测结果: text(retest, '复测结果'),
            结论生效时间: stamp,
            updated: Date.now(),
          }
        : row,
    )
    return {
      data: { receiptNo },
      updates: { watersample: next, [RECEIPT_STORE]: nextReceipts },
      valid: (latest) => {
        const latestReceipt = (latest[RECEIPT_STORE] ?? []).find((row) => text(row, '回执编号') === receiptNo)
        return Boolean(latestReceipt) && text(latestReceipt, 'status') !== CONCLUSION_STATUS
      },
    }
  })

  if (!commit.ok) return { ok: false, message: commit.error ?? '复测确认失败' }
  return { ok: true, message: `复测已实际确认，回执 ${commit.data?.receiptNo} 的结论生效` }
}

/** 原样撤回但复测不合格或结果为无效：原样保留归档、结论不生效，另一个采样日继续办理。 */
export function invalidateResult(id: number, reason = '结果无效'): ActionResult {
  const rows = listRows('watersample')
  const index = targetIndex(rows, id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的水样记录` }
  const row = rows[index]
  if (text(row, 'status') === '已确认' && text(row, '记录角色') !== '复测') {
    return { ok: false, message: '已确认的检测不能直接标记无效，须先撤回' }
  }
  const receiptNo = text(row, '复检回执')
  const stamp = nowText()
  const next = touch(rows, index, {
    status: INVALID_STATUS,
    pending: false,
    abnormal: true,
    结果有效性: '无效',
    复检状态: '已失效',
    结论生效时间: '',
  })
  const receipts = listRows(RECEIPT_STORE)
  saveRowsBatch({
    watersample: next,
    [RECEIPT_STORE]: receiptNo
      ? receipts.map((receipt) =>
          text(receipt, '回执编号') === receiptNo
            ? { ...receipt, status: '已失效', 结果说明: reason, updated: Date.now() }
            : receipt,
        )
      : receipts,
  })
  return {
    ok: true,
    message: `已标记无效：${reason}；原水样无效结果不入新年报，同采样编号另一日可继续办理（${stamp}）`,
  }
}

/** 同号采样点复测：把原采样与补测各自的 pH 与时间并排取回。 */
export function pairedRetest(originalId: number) {
  const rows = listRows('watersample')
  const original = rowById('watersample', originalId)
  if (!original) return undefined
  const receiptNo = text(original, '复检回执')
  const receipt = receiptNo ? receiptFor(receiptNo) : undefined
  const retest = rows.find((row) => text(row, '复检回执') === receiptNo && text(row, '记录角色') === '复测')
  return {
    original: {
      id: original.id,
      pH: text(original, '原样pH值') || text(original, 'pH值'),
      sampledAt: text(original, '原样采样时间') || text(original, '采样时间'),
      status: text(original, 'status'),
      archived: text(original, '原样状态') === '原样归档',
    },
    retest: retest
      ? {
          id: retest.id,
          pH: text(retest, 'pH值'),
          sampledAt: text(retest, '采样时间'),
          status: text(retest, 'status'),
          result: text(retest, '复测结果'),
        }
      : undefined,
    receipt,
  }
}

/**
 * 年度汇总按换版回执办理本年采用。
 * 回执必须指向同一采样编号的原值和新测次；其他同采样点登记不随之更新。
 */
export function adoptReceipt(summaryId: number, receiptNo: string): ActionResult {
  const summaries = listRows('summary')
  const summaryIndex = targetIndex(summaries, summaryId)
  if (summaryIndex < 0) return { ok: false, message: `没有找到编号为 ${summaryId} 的年度汇总` }
  const summary = summaries[summaryIndex]
  const receipt = receiptFor(receiptNo)
  if (!receipt) return { ok: false, message: `水质换版回执 ${receiptNo} 不存在` }

  const point = text(receipt, '采样点编号')
  const originalId = Number(text(receipt, '原样编号'))
  const retestId = Number(text(receipt, '复测编号'))
  const rows = listRows('watersample')
  const original = rowById('watersample', originalId)
  const retest = rowById('watersample', retestId)
  if (!original || !retest) {
    return { ok: false, message: `回执 ${receiptNo} 必须同时指向同一采样编号的原值和新测次` }
  }
  if (text(original, '采样点编号') !== point || text(retest, '采样点编号') !== point) {
    return { ok: false, message: `回执 ${receiptNo} 的采样编号与原值/新测次不一致` }
  }

  const decision = evaluateAdoption(summary, receipt, original, retest)
  if (!decision.canAdopt) return { ok: false, message: decision.message }
  if (text(receipt, 'status') !== CONCLUSION_STATUS) {
    return { ok: false, message: `回执 ${receiptNo} 的结论尚未生效，不能采用` }
  }

  const stamp = nowText()
  const version = `水质换版-${receiptNo}`
  const nextSummary = touch(summaries, summaryIndex, {
    采用状态: '已采用',
    采用版本: version,
    换版回执: receiptNo,
    采用登记编号: text(retest, '登记编号') || text(original, '登记编号'),
    采用时间: stamp,
    本轮结论: decision.message,
    已签历史: appendHistory(
      text(summary, '已签历史'),
      `${stamp} ${version} 采用 ${text(retest, '登记编号')}（原样 #${original.id} / 复测 #${retest.id}）`,
    ),
  })

  // 只推进回执指向的原值记录与本次新测次；同采样点的其他登记不动。
  const nextRows = rows.map((row) => {
    if (Number(row.id) === Number(original.id)) {
      return { ...row, 复检状态: '结论生效', 汇总采用状态: '已采用', adoptedVersion: version, updated: Date.now() }
    }
    if (Number(row.id) === Number(retest.id)) {
      return { ...row, 复检状态: '结论生效', 汇总采用状态: '已采用', adoptedVersion: version, updated: Date.now() }
    }
    return row
  })
  const nextReceipts = listRows(RECEIPT_STORE).map((row) =>
    Number(row.id) === Number(receipt.id)
      ? {
          ...row,
          status: CONCLUSION_STATUS,
          pending: false,
          汇总采用状态: '已采用',
          采用版本: version,
          采用汇总: String(summary.id),
          采用时间: stamp,
          updated: Date.now(),
        }
      : row,
  )
  saveRowsBatch({
    summary: nextSummary,
    watersample: nextRows,
    [RECEIPT_STORE]: nextReceipts,
  })
  return { ok: true, message: `${decision.message}（回执 ${receiptNo}，版本 ${version}）` }
}

/** 原检测已经采用、复测又补报时：必须取消本轮用件再重发，不能直接替换。 */
export function cancelRound(summaryId: number, reason = ''): ActionResult {
  const summaries = listRows('summary')
  const index = targetIndex(summaries, summaryId)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${summaryId} 的年度汇总` }
  const summary = summaries[index]
  if (text(summary, 'status') === '已确认') {
    return { ok: false, message: '已经完成的年报按原回执保留，不能取消本轮用件' }
  }
  const receiptNo = text(summary, '换版回执')
  const stamp = nowText()
  const next = touch(summaries, index, {
    采用状态: '已取消',
    采用版本: '',
    本轮结论: reason || '本轮用件已取消，等待重发',
    已签历史: appendHistory(
      text(summary, '已签历史'),
      `${stamp} 取消本轮用件${receiptNo ? ` ${receiptNo}` : ''}${reason ? `：${reason}` : ''}`,
    ),
  })
  const receipts = listRows(RECEIPT_STORE)
  saveRowsBatch({
    summary: next,
    [RECEIPT_STORE]: receiptNo
      ? receipts.map((row) =>
          text(row, '回执编号') === receiptNo
            ? { ...row, 汇总采用状态: '已取消', pending: true, updated: Date.now() }
            : row,
        )
      : receipts,
  })
  return { ok: true, message: '本轮用件已取消；可登记补报复测后重发新回执' }
}

/** 取消本轮用件后，以新的合格复测回执重发；同一汇总只保留一个有效采用结论。 */
export function reissueReceipt(summaryId: number, receiptNo: string): ActionResult {
  const summaries = listRows('summary')
  const index = targetIndex(summaries, summaryId)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${summaryId} 的年度汇总` }
  const summary = summaries[index]
  if (text(summary, '采用状态') !== '已取消') {
    return { ok: false, message: '只有取消本轮用件后才能重发回执' }
  }
  const result = adoptReceipt(summaryId, receiptNo)
  if (!result.ok) return result
  const refreshed = listRows('summary').find((row) => Number(row.id) === Number(summary.id))
  if (refreshed) {
    const stamp = nowText()
    saveRowsBatch({
      summary: listRows('summary').map((row) =>
        Number(row.id) === Number(summary.id)
          ? {
              ...row,
              已签历史: appendHistory(text(row, '已签历史'), `${stamp} 重发回执 ${receiptNo} 并办理本年采用`),
            }
          : row,
      ),
    })
  }
  return { ok: true, message: `已重发回执 ${receiptNo} 并完成本年采用` }
}

/**
 * 已经完成的年报按原回执保留先前实际采用的检测版本。
 * 返回当时的采用快照，供页面核对，不允许被新回执覆盖。
 */
export function completedReportSnapshot(summaryId: number) {
  const summary = rowById('summary', summaryId)
  if (!summary || text(summary, 'status') !== '已确认') return undefined
  return {
    receiptNo: text(summary, '换版回执'),
    version: text(summary, '采用版本'),
    registration: text(summary, '采用登记编号'),
    adoptedAt: text(summary, '采用时间'),
    history: text(summary, '已签历史'),
  }
}

export function recheckState() {
  const rows = listRows('watersample')
  const receipts = listRows(RECEIPT_STORE)
  return {
    pendingRetests: rows.filter((row) => text(row, '记录角色') === '复测' && text(row, 'status') === RETEST_STATUS).length,
    archivedOriginals: rows.filter((row) => text(row, '原样状态') === '原样归档').length,
    effectiveConclusions: receipts.filter((row) => text(row, 'status') === CONCLUSION_STATUS).length,
    invalidResults: rows.filter((row) => text(row, 'status') === INVALID_STATUS).length,
  }
}

// 供批次写入调试时使用（保持类型导出，避免未使用告警）。
export type WaterBatch = RowMap

export type ReceiptRow = EntryRow

/** 复检回执库（按创建顺序返回，供水样页与年度汇总页读取）。 */
export function listReceipts(): ReceiptRow[] {
  return [...listRows(RECEIPT_STORE)].map((row) => ({ ...row }))
}

export function normalizeWaterRow(row: EntryRow): EntryRow {
  return {
    ...row,
    复检状态: text(row, '复检状态') || '未复检',
    原样状态: text(row, '原样状态') || '正常',
    记录角色: text(row, '记录角色') || '原样',
  }
}

export function recheckOverview() {
  return recheckState()
}
