import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'eco-monitor:entries'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** 额外的持久化分组（如复检回执库），与记录主表共用同一份 localStorage。 */
export const EXTRA_KEYS = ['waterReceipts'] as const

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  const extras = Object.fromEntries(EXTRA_KEYS.map((key) => [key, [] as EntryRow[]]))
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...fallback, ...extras }
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    const seeded = { ...fallback, ...extras }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded))
    return seeded
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...extras, ...parsed }
  } catch {
    const seeded = { ...fallback, ...extras }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded))
    return seeded
  }
}

let cache: Record<string, EntryRow[]> | null = null

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

function persist(next: Record<string, EntryRow[]>): void {
  cache = next
  writeSoon(next)
}

/**
 * 整表序列化是同步成本（2600 条水样一次可到上百毫秒）。
 * 数据先在内存里立即可读，落盘放到当前帧之后：动作处理能在 110 ms 内开始，
 * 同一次事件循环里的多次写入也只序列化一遍，仍是跨分组原子落盘。
 */
let pendingWrite = false
let writeScheduled = false

function writeNow(): void {
  writeScheduled = false
  if (!pendingWrite || cache === null) return
  pendingWrite = false
  if (typeof window === 'undefined' || !window.localStorage) return
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cache))
}

function scheduleWrite(): void {
  if (writeScheduled) return
  writeScheduled = true
  setTimeout(() => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => setTimeout(writeNow, 0))
    } else {
      writeNow()
    }
  }, 0)
}

function writeSoon(next: Record<string, EntryRow[]>): void {
  cache = next
  pendingWrite = true
  if (typeof window === 'undefined' || !window.localStorage) {
    pendingWrite = false
    return
  }
  scheduleWrite()
}

if (typeof window !== 'undefined' && window.localStorage) {
  window.addEventListener('pagehide', writeNow)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') writeNow()
  })
}

export function saveRows(key: string, rows: EntryRow[]): void {
  persist({ ...allRows(), [key]: rows })
}

/** 一次写入多个分组，复检撤回这类跨「原样 / 复测 / 回执 / 汇总」的操作不会只落一半。 */
export function saveRowsBatch(updates: Record<string, EntryRow[]>): void {
  persist({ ...allRows(), ...updates })
}

/**
 * 并发撤回 / 复检登记用的「比较并写入」。
 * `build` 在当前快照上生成要写的数据和复核条件；条件不成立时丢掉内存缓存、
 * 从 localStorage 重新读一遍再试，只重试一次，避免两个标签页同时办理时
 * 把同一条原样写成两份回执，或让两个动作互相覆盖。
 */
export type GuardedCommit<T> = {
  updates: Record<string, EntryRow[]>
  data: T
  /** 写入前的前提复核；重试后会针对最新快照再算一遍。 */
  valid: (snapshot: Record<string, EntryRow[]>) => boolean
}

export function commitGuarded<T>(
  build: (snapshot: Record<string, EntryRow[]>) => GuardedCommit<T> | { error: string },
  retries = 1,
): { ok: boolean; data?: T; error?: string; retried: number } {
  let attempt = 0
  while (true) {
    // 第一次用内存快照；重试时必须丢掉缓存，按 localStorage 里的最新数据重算。
    const snapshot = attempt === 0 ? allRows() : readStorage()
    const result = build(snapshot)
    if ('error' in result) return { ok: false, error: result.error, retried: attempt }
    if (!result.valid(snapshot)) {
      if (attempt >= retries) {
        return { ok: false, error: '并发冲突：记录已被其他办理改写，请刷新后重试', retried: attempt }
      }
      cache = null
      attempt += 1
      continue
    }
    applyUpdates(result.updates)
    return { ok: true, data: result.data, retried: attempt }
  }
}

function applyUpdates(updates: Record<string, EntryRow[]>): void {
  const next = { ...allRows() }
  for (const [key, rows] of Object.entries(updates)) {
    const previous = next[key] ?? []
    // 只给本次真正改动的行加版次，未改的 2600 行不必逐条复制，写入更快。
    next[key] = rows.map((row, i) => {
      const before = previous[i]
      if (before && before.status === row.status && before.updated === row.updated) return row
      return { ...row, revision: Number(row.revision ?? 0) + 1 }
    })
  }
  persist(next)
}

/** 测试或需要立刻落盘时使用（正常操作走下一帧的延迟落盘）。 */
export function flushRows(): void {
  writeNow()
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  flushRows()
  return rows
}

/** 从任何分组里按 id 取一条记录（复检回执单独存放，不在模块主表里）。 */
export function rowById(key: string, id: number): EntryRow | undefined {
  return listRows(key).find((row) => Number(row.id) === id)
}

export function storageKey(): string {
  return STORAGE_KEY
}
