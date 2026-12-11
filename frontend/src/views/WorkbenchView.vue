<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="query">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in tableFields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in tableFields" :key="column">
            {{ cellText(row, column) }}
            <span v-if="column === '换版回执' && row['采用状态'] === '已采用'" class="receipt-badge" :data-testid="`adopted-version-${row.id}`">{{ row['采用版本'] }}</span>
          </td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
            <span v-if="row['记录角色'] === '复测'" class="tag" :data-testid="`tag-retest-${row.id}`">复测</span>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="tableFields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="isWater" class="retest-options" data-testid="retest-options">
      <label>复测 pH 值
        <input v-model="retestForm.ph" data-testid="retest-ph" placeholder="留空沿用原样 pH" />
      </label>
      <label>复测采样时间
        <input v-model="retestForm.sampledAt" data-testid="retest-sampledAt" placeholder="留空沿用原样采样时间" />
      </label>
      <label>复测结果
        <select v-model="retestForm.result" data-testid="retest-result">
          <option value="合格">合格</option>
          <option value="不合格">不合格</option>
        </select>
      </label>
    </div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in createFields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <section v-if="isWater" class="recheck-panel" data-testid="water-recheck-panel">
      <header class="recheck-head">
        <h3>水样复检状态流转</h3>
        <p>原样撤回 → 复测待审 → 结论生效 → 年度汇总按换版回执采用。</p>
      </header>
      <div class="recheck-track">
        <article class="track-item" data-testid="track-archived">
          <span>原样归档</span>
          <strong>{{ waterStats.archivedOriginals }}</strong>
        </article>
        <article class="track-item" data-testid="track-pending">
          <span>复测待审</span>
          <strong>{{ waterStats.pendingRetests }}</strong>
        </article>
        <article class="track-item" data-testid="track-effective">
          <span>结论生效</span>
          <strong>{{ waterStats.effectiveConclusions }}</strong>
        </article>
        <article class="track-item" data-testid="track-invalid">
          <span>无效结果</span>
          <strong>{{ waterStats.invalidResults }}</strong>
        </article>
      </div>
      <table class="receipt-table" data-testid="receipt-table">
        <thead>
          <tr><th>回执编号</th><th>采样点编号</th><th>原样（pH / 时间）</th><th>复测（pH / 时间）</th><th>回执状态</th><th>汇总采用</th><th>结论生效时间</th></tr>
        </thead>
        <tbody>
          <tr v-for="receipt in receipts" :key="String(receipt['回执编号'])" :data-testid="`receipt-${String(receipt['回执编号'])}`">
            <td>{{ receipt['回执编号'] }}</td>
            <td>{{ receipt['采样点编号'] }}</td>
            <td>{{ receipt['原样pH值'] }} / {{ receipt['原样采样时间'] }}</td>
            <td>{{ receipt['复测pH值'] }} / {{ receipt['复测时间'] }}</td>
            <td>{{ receipt['status'] }}</td>
            <td>{{ receipt['汇总采用状态'] }}</td>
            <td>{{ receipt['结论生效时间'] || '—' }}</td>
          </tr>
          <tr v-if="!receipts.length"><td colspan="7" class="empty-state">暂无复检回执</td></tr>
        </tbody>
      </table>
    </section>

    <section v-if="isSummary" class="recheck-panel" data-testid="summary-receipt-panel">
      <header class="recheck-head">
        <h3>水质换版回执</h3>
        <p>回执必须指向同一采样编号的原值和新测次，其他同采样点登记不随之更新。</p>
      </header>
      <div class="receipt-picker">
        <label>换版回执
          <input v-model="receiptInput" data-testid="receipt-input" placeholder="选择或输入回执编号" />
        </label>
        <button class="btn" type="button" data-testid="receipt-refresh" @click="refreshMeta">刷新回执</button>
      </div>
      <table class="receipt-table" data-testid="summary-receipts">
        <thead><tr><th>回执编号</th><th>采样点编号</th><th>原样 pH</th><th>复测 pH</th><th>复测结果</th><th>回执状态</th><th>汇总采用</th></tr></thead>
        <tbody>
          <tr v-for="receipt in receipts" :key="String(receipt['回执编号'])" :data-testid="`choose-receipt-${String(receipt['回执编号'])}`">
            <td>{{ receipt['回执编号'] }}</td>
            <td>{{ receipt['采样点编号'] }}</td>
            <td>{{ receipt['原样pH值'] }}（{{ receipt['原样采样时间'] }}）</td>
            <td>{{ receipt['复测pH值'] }}（{{ receipt['复测时间'] }}）</td>
            <td>{{ receipt['复测结果'] }}</td>
            <td>{{ receipt['status'] }}</td>
            <td>{{ receipt['汇总采用状态'] }}</td>
          </tr>
          <tr v-if="!receipts.length"><td colspan="7" class="empty-state">暂无换版回执</td></tr>
        </tbody>
      </table>
    </section>

    <nav v-if="pageCount > 1" class="pager" data-testid="pager" aria-label="分页">
      <button class="btn ghost" type="button" :disabled="page <= 1" data-testid="page-prev" @click="goPage(page - 1)">上一页</button>
      <span data-testid="page-info">第 {{ page }} / {{ pageCount }} 页</span>
      <button class="btn ghost" type="button" :disabled="page >= pageCount" data-testid="page-next" @click="goPage(page + 1)">下一页</button>
      <label class="page-size">每页
        <select v-model.number="pageSize" data-testid="page-size" @change="goPage(1)">
          <option v-for="size in PAGE_SIZES" :key="size" :value="size">{{ size }}</option>
        </select>
      </label>
    </nav>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="actionMessage" class="action-message" data-testid="action-message">{{ actionMessage }}</span>
      <span v-if="errorMessage" class="error-text" data-testid="error-message">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntriesNormalized as listEntries,
  moduleMeta,
  runAction as applyAction,
  runSummaryAction,
} from '@/api/local-service'
import { listReceipts, recheckOverview, registerRetest, type ReceiptRow } from '@/api/watersample-service'
import type { EntryRow } from '@/data/types'
import { text } from '@/domain/watersample'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(50)
const pageCount = ref(1)
const PAGE_SIZES = [20, 50, 100, 200]
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const tableFields = meta.tableFields ?? meta.fields
const createFields = meta.createFields ?? meta.fields
const isWater = meta.key === 'watersample'
const isSummary = meta.key === 'summary'
const summaryActions = meta.actions.filter((action) => ['按回执采用', '取消本轮用件', '重发回执'].includes(action))
const receipts = ref<ReceiptRow[]>([])
const waterStats = ref({ pendingRetests: 0, archivedOriginals: 0, effectiveConclusions: 0, invalidResults: 0 })
const receiptInput = ref('')
const retestForm = ref({ ph: '', sampledAt: '', result: '合格' })
// 非响应式的点击闸门：避免 2600 行表格在动作处理前整体重绘，拖慢首次计时。
let busyRow = 0
const actionMessage = ref('')
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  page.value = 1
  void reload()
}

function query() {
  page.value = 1
  void reload()
}

function goPage(next: number) {
  page.value = next
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(createFields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    page.value = 1
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

function cellText(row: EntryRow, column: string): string {
  if (column === '复检状态' && !text(row, column)) return '未复检'
  if (column === '原样状态' && !text(row, column)) return '正常'
  if (column === '采用状态' && !text(row, column)) return '未采用'
  if (column === '采用版本' && !text(row, column)) return '—'
  const value = row[column]
  return value === undefined || value === null || value === '' ? '—' : String(value)
}

async function refreshMeta() {
  if (isWater || isSummary) {
    receipts.value = listReceipts()
  }
  if (isWater) {
    waterStats.value = recheckOverview()
  }
}

// 水样 / 年度汇总在本地数据层是同步写入的；耗时只量一次业务落盘，
// 批量记录下首次处理也能立即开始，不等待整表重绘。
async function runAction(action: string, row: EntryRow) {
  if (busyRow === Number(row.id)) return
  errorMessage.value = ''
  actionMessage.value = ''
  busyRow = Number(row.id)
  try {
    const id = Number(row.id)
    const startedAt = performance.now()
    let result
    if (isSummary && summaryActions.includes(action)) {
      result = runSummaryAction(id, action, receiptInput.value)
    } else if (isWater && action === '复测登记') {
      result = registerRetest(id, { ...retestForm.value })
    } else {
      result = applyAction(meta.key, id, action)
    }
    const elapsed = performance.now() - startedAt
    if (!result.ok) throw new Error(result.message)
    actionMessage.value = `${result.message}（首次计时处理 ${elapsed.toFixed(1)} ms）`
    if (!receiptInput.value && text(row, '换版回执')) receiptInput.value = text(row, '换版回执')
    reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  } finally {
    busyRow = 0
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const activeFilters = filters.value
    const payload = listEntries(meta.key, activeFilters, page.value, pageSize.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    pageCount.value = Math.max(1, Math.ceil(payload.total / (payload.size || 1)))
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
  await refreshMeta()
}

onMounted(reload)
</script>
