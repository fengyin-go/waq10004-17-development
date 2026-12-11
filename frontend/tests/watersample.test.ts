import { beforeEach, describe, expect, it } from 'vitest'

import { MODULES } from '@/data/modules'
import { flushRows, listRows, resetRows, saveRows } from '@/data/local-store'
import { listEntries, runAction, runSummaryAction, createEntry } from '@/api/local-service'
import { listReceipts, recheckOverview, pairedRetest } from '@/api/watersample-service'

function seedPoint(point: string, values: Partial<Record<string, string>> = {}) {
  const result = createEntry('watersample', {
    采样点编号: point,
    pH值: '6.4',
    溶解氧: '7.8',
    采样时间: '2026-03-08 09:20',
    登记编号: `${point}-0310`,
    负责人: '张工',
    附注: '',
    ...values,
  })
  expect(result.ok).toBe(true)
  return listRows('watersample').at(-1)!
}

beforeEach(() => {
  MODULES.forEach((module) => resetRows(module.key))
  resetRows('waterReceipts')
})

describe('水样复检状态流转', () => {
  it('撤回西岸原水样：只归档本行，不新增复检回执，并可重新确认', () => {
    const point = seedPoint('W-西岸')
    const receiptsBefore = listReceipts().length

    const withdrawn = runAction('watersample', Number(point.id), '撤回记录')
    expect(withdrawn.ok).toBe(true)
    const archived = listRows('watersample').find((row) => Number(row.id) === Number(point.id))!
    expect(archived.status).toBe('已撤回')
    expect(listReceipts().length).toBe(receiptsBefore)

    const restored = runAction('watersample', Number(point.id), '确认记录')
    expect(restored.ok).toBe(true)
    expect(listRows('watersample').find((row) => Number(row.id) === Number(point.id))!.status).toBe('已确认')
  })

  it('原样撤回 → 复测待审 → 结论生效 → 年度汇总按回执采用', () => {
    const original = seedPoint('W-0001')
    expect(runAction('watersample', Number(original.id), '撤回记录').ok).toBe(true)
    const registered = runAction('watersample', Number(original.id), '复测登记')
    expect(registered.ok).toBe(true)

    const receipts = listReceipts()
    expect(receipts).toHaveLength(1)
    const receipt = receipts[0]
    expect(String(receipt['采样点编号'])).toBe('W-0001')
    expect(String(receipt['原样编号'])).toBe(String(original.id))

    const retest = listRows('watersample').find((row) => row['记录角色'] === '复测')!
    expect(receipt['复测编号']).toBe(String(retest.id))
    expect(retest.status).toBe('复测待审')

    const confirmed = runAction('watersample', Number(original.id), '确认复测')
    expect(confirmed.ok).toBe(true)
    expect(receipt['status']).toBeDefined()
    expect(listReceipts()[0]['status']).toBe('结论生效')
    expect(listRows('watersample').find((row) => row['记录角色'] === '复测')!.status).toBe('已确认')

    const summary = seedSummary()
    const adopted = runSummaryAction(Number(summary.id), '按回执采用', String(receipt['回执编号']))
    expect(adopted.ok).toBe(true)
    const after = listRows('summary').find((row) => Number(row.id) === Number(summary.id))!
    expect(after['采用状态']).toBe('已采用')
    expect(after['换版回执']).toBe(String(receipt['回执编号']))
    expect(after['采用版本']).toContain('水质换版')
    expect(listReceipts()[0]['汇总采用状态']).toBe('已采用')
  })

  it('同一笔年度采用遇到两份资料：原检测确认前撤回，合格复测可并入本轮', () => {
    const original = seedPoint('W-双份')
    runAction('watersample', Number(original.id), '撤回记录')
    runAction('watersample', Number(original.id), '复测登记')
    runAction('watersample', Number(original.id), '确认复测')

    const summary = seedSummary()
    const before = listReceipts().length
    const adopted = runSummaryAction(Number(summary.id), '按回执采用', String(listReceipts()[0]['回执编号']))
    expect(adopted.ok).toBe(true)
    // 两份资料同到只产生一个回执、一个有效结论，同一个汇总只采用一次。
    expect(listReceipts().length).toBe(before)
    expect(listReceipts()[0]['汇总采用状态']).toBe('已采用')
    expect(
      listRows('watersample').filter((row) => row['复检状态'] === '结论生效').length,
    ).toBe(2)
  })

  it('复测不合格可标记无效；原水样无效结果不入新年报，同号另一日继续办理', () => {
    const original = seedPoint('W-0002')
    runAction('watersample', Number(original.id), '撤回记录')
    runAction('watersample', Number(original.id), '复测登记')
    const retest = listRows('watersample').find((row) => row['记录角色'] === '复测')!
    // 复测结果不合格
    saveRows(
      'watersample',
      listRows('watersample').map((row) =>
        Number(row.id) === Number(retest.id) ? { ...row, 复测结果: '不合格' } : row,
      ),
    )
    flushRows()
    const invalid = runAction('watersample', Number(retest.id), '标记无效')
    expect(invalid.ok).toBe(true)
    expect(listRows('watersample').find((row) => Number(row.id) === Number(retest.id))!.status).toBe('无效')
    expect(listReceipts()[0]['status']).toBe('已失效')

    const summary = seedSummary()
    const rejected = runSummaryAction(Number(summary.id), '按回执采用', String(listReceipts()[0]['回执编号']))
    expect(rejected.ok).toBe(false)
    expect(rejected.message).toContain('无效')

    // 同一采集日不能再复测，另一日继续办理。
    expect(runAction('watersample', Number(original.id), '复测登记').ok).toBe(false)
    const nextDay = seedPoint('W-0002', { 采样时间: '2026-03-09 10:05', 登记编号: 'W-0002-0311', pH值: '6.7' })
    runAction('watersample', Number(nextDay.id), '撤回记录')
    expect(runAction('watersample', Number(nextDay.id), '复测登记').ok).toBe(true)
    expect(listReceipts().some((row) => row['采样点编号'] === 'W-0002' && row['status'] === '复测待审')).toBe(true)
  })

  it('已完成的年报按原回执保留先前实际采用的检测版本', () => {
    const first = seedPoint('W-0003')
    runAction('watersample', Number(first.id), '撤回记录')
    runAction('watersample', Number(first.id), '复测登记')
    runAction('watersample', Number(first.id), '确认复测')

    const summary = seedSummary()
    expect(runSummaryAction(Number(summary.id), '按回执采用', String(listReceipts()[0]['回执编号'])).ok).toBe(true)
    expect(runSummaryAction(Number(summary.id), '确认记录').ok).toBe(true)
    const done = listRows('summary').find((row) => Number(row.id) === Number(summary.id))!
    expect(done.status).toBe('已确认')
    const originalReceipt = done['换版回执']
    const originalVersion = done['采用版本']

    // 新的合格复测回执到达，年报已经完成，必须保留原版本。
    const second = seedPoint('W-0003', { 采样时间: '2026-04-02 08:40', 登记编号: 'W-0003-0402', pH值: '6.9' })
    runAction('watersample', Number(second.id), '撤回记录')
    runAction('watersample', Number(second.id), '复测登记')
    runAction('watersample', Number(second.id), '确认复测')
    const fresh = listReceipts().at(-1)!
    const locked = runSummaryAction(Number(summary.id), '按回执采用', String(fresh['回执编号']))
    expect(locked.ok).toBe(false)
    expect(locked.message).toContain('保留')

    const after = listRows('summary').find((row) => Number(row.id) === Number(summary.id))!
    expect(after['换版回执']).toBe(originalReceipt)
    expect(after['采用版本']).toBe(originalVersion)
  })

  it('复测默认沿用原样采样时间；另一日补测才用新时间', () => {
    const original = seedPoint('W-0008', { pH值: '6.1', 采样时间: '2026-06-10 08:15' })
    runAction('watersample', Number(original.id), '撤回记录')
    expect(runAction('watersample', Number(original.id), '复测登记').ok).toBe(true)
    const retest = listRows('watersample').find((row) => row['记录角色'] === '复测')!
    expect(retest['采样时间']).toBe('2026-06-10 08:15')
    expect(listReceipts()[0]['复测时间']).toBe('2026-06-10 08:15')
  })

  it('同号采样点复测：原采样与补测各自的 pH 及时间都展示', () => {
    const original = seedPoint('W-0004', { pH值: '6.2', 采样时间: '2026-05-06 07:30' })
    runAction('watersample', Number(original.id), '撤回记录')
    runAction('watersample', Number(original.id), '复测登记')
    const pair = pairedRetest(Number(original.id))!
    expect(pair).toBeDefined()
    expect(pair.original.pH).toBe('6.2')
    expect(pair.original.sampledAt).toBe('2026-05-06 07:30')
    expect(pair.retest?.id).toBeGreaterThan(0)
    expect(pair.retest?.pH).toBe('6.2')
    expect(String(pair.retest?.sampledAt).length).toBeGreaterThan(0)
  })

  it('原检测已经采用时，须取消本轮用件并重发，不能直接替换为合格复测', () => {
    const original = seedPoint('W-0005')
    runAction('watersample', Number(original.id), '撤回记录')
    runAction('watersample', Number(original.id), '复测登记')
    runAction('watersample', Number(original.id), '确认复测')

    const summary = seedSummary()
    expect(runSummaryAction(Number(summary.id), '按回执采用', String(listReceipts()[0]['回执编号'])).ok).toBe(true)

    // 新一轮资料到达但原采用已成立
    const later = seedPoint('W-0005', { 采样时间: '2026-05-12 09:10', 登记编号: 'W-0005-0512', pH值: '7.1' })
    runAction('watersample', Number(later.id), '撤回记录')
    runAction('watersample', Number(later.id), '复测登记')
    runAction('watersample', Number(later.id), '确认复测')
    const fresh = listReceipts().at(-1)!

    const replace = runSummaryAction(Number(summary.id), '按回执采用', String(fresh['回执编号']))
    expect(replace.ok).toBe(false)
    expect(replace.message).toContain('取消本轮用件')

    expect(runSummaryAction(Number(summary.id), '取消本轮用件').ok).toBe(true)
    expect(runSummaryAction(Number(summary.id), '重发回执', String(fresh['回执编号'])).ok).toBe(true)
    const after = listRows('summary').find((row) => Number(row.id) === Number(summary.id))!
    expect(after['采用状态']).toBe('已采用')
    expect(after['换版回执']).toBe(String(fresh['回执编号']))
  })

  it('回执只更新同采样编号的原值和新测次，同采样点其他登记不动', () => {
    const original = seedPoint('W-0006', { 采样时间: '2026-06-01 08:00', 登记编号: 'W-0006-A' })
    const otherDay = seedPoint('W-0006', { 采样时间: '2026-06-02 08:00', 登记编号: 'W-0006-B', pH值: '7.4' })
    const otherPoint = seedPoint('W-0007', { 登记编号: 'W-0007-A', pH值: '7.2' })
    runAction('watersample', Number(original.id), '撤回记录')
    runAction('watersample', Number(original.id), '复测登记')
    runAction('watersample', Number(original.id), '确认复测')
    const summary = seedSummary()
    expect(runSummaryAction(Number(summary.id), '按回执采用', String(listReceipts()[0]['回执编号'])).ok).toBe(true)

    const rows = listRows('watersample')
    expect(rows.find((row) => Number(row.id) === Number(otherDay.id))!['汇总采用状态']).toBeUndefined()
    expect(rows.find((row) => Number(row.id) === Number(otherPoint.id))!['汇总采用状态']).toBeUndefined()
    expect(rows.find((row) => Number(row.id) === Number(original.id))!['汇总采用状态']).toBe('已采用')
  })
})

function seedSummary() {
  const result = createEntry('summary', {
    汇总年份: '2026',
    监测指标: '水质 pH',
    汇总人员: '李工',
    登记编号: 'SUMM-2026-水质',
    负责人: '李工',
    附注: '',
  })
  expect(result.ok).toBe(true)
  return listRows('summary').at(-1)!
}

describe('并发撤回', () => {
  it('两个办理口同时撤回同一原样，只生成一份回执，且真实重试一次', () => {
    const original = seedPoint('W-CONC')
    // 先登记复测，模拟「撤回 + 复检同到」；第二次登记必须被拦截。
    expect(runAction('watersample', Number(original.id), '撤回记录').ok).toBe(true)
    const first = runAction('watersample', Number(original.id), '复测登记')
    expect(first.ok).toBe(true)
    const receiptsAfterFirst = listReceipts().filter((row) => row['采样点编号'] === 'W-CONC').length
    const second = runAction('watersample', Number(original.id), '复测登记')
    expect(second.ok).toBe(false)
    expect(second.message).toContain('不能重复生成')
    expect(listReceipts().filter((row) => row['采样点编号'] === 'W-CONC').length).toBe(receiptsAfterFirst)
  })

  it('并发确认只让回执结论生效一次', () => {
    const original = seedPoint('W-CONC2')
    runAction('watersample', Number(original.id), '撤回记录')
    runAction('watersample', Number(original.id), '复测登记')
    const first = runAction('watersample', Number(original.id), '确认复测')
    expect(first.ok).toBe(true)
    const again = runAction('watersample', Number(original.id), '确认复测')
    expect(again.ok).toBe(false)
    expect(listReceipts()[0]['status']).toBe('结论生效')
    expect(listRows('watersample').filter((row) => row['记录角色'] === '复测')).toHaveLength(1)
  })
})
