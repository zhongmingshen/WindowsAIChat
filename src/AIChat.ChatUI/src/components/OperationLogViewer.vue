<template>
    <Transition name="panel-slide">
        <div v-if="visible" class="log-overlay" @click.self="$emit('close')">
            <div class="log-panel">
                <div class="panel-header">
                    <h2 class="panel-title">操作日志</h2>
                    <button class="panel-close" @click="$emit('close')">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            stroke-width="2">
                            <path d="M18 6L6 18M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <!-- 统计摘要 -->
                <div v-if="stats" class="stats-bar">
                    <div class="stat-item">
                        <span class="stat-value">{{ stats.todayCount }}</span>
                        <span class="stat-label">今日调用</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-value">{{ stats.weekCount }}</span>
                        <span class="stat-label">本周调用</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-value risk-safe-text">{{ stats.riskDistribution.safe }}</span>
                        <span class="stat-label">安全</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-value risk-system-text">{{ stats.riskDistribution.system }}</span>
                        <span class="stat-label">系统</span>
                    </div>
                    <div class="stat-item">
                        <span class="stat-value risk-destructive-text">{{ stats.riskDistribution.destructive }}</span>
                        <span class="stat-label">危险</span>
                    </div>
                </div>

                <div class="panel-toolbar">
                    <div class="filter-row">
                        <div class="filter-field">
                            <label class="filter-label">开始日期</label>
                            <input v-model="filterDateStart" type="date" class="filter-input"
                                @change="onFilterChange" />
                        </div>
                        <div class="filter-field">
                            <label class="filter-label">结束日期</label>
                            <input v-model="filterDateEnd" type="date" class="filter-input" @change="onFilterChange" />
                        </div>
                    </div>
                    <div class="filter-row">
                        <div class="filter-field">
                            <label class="filter-label">风险</label>
                            <select v-model="filterRisk" class="filter-input" @change="onFilterChange">
                                <option value="all">全部</option>
                                <option value="safe">安全</option>
                                <option value="system">系统</option>
                                <option value="destructive">危险</option>
                            </select>
                        </div>
                        <div class="filter-field">
                            <label class="filter-label">工具</label>
                            <input v-model="filterTool" type="text" class="filter-input" placeholder="搜索工具名..."
                                @input="onFilterChangeDebounced" />
                        </div>
                        <button class="export-csv-btn" @click="handleExportCsv" title="导出 CSV">导出CSV</button>
                    </div>
                </div>

                <div class="panel-body">
                    <div v-if="loading && logs.length === 0" class="empty-state">
                        <p>加载中...</p>
                    </div>
                    <div v-else-if="logs.length === 0" class="empty-state">
                        <p>暂无操作日志</p>
                    </div>

                    <div v-for="log in logs" :key="log.id" class="log-item">
                        <div class="log-header">
                            <span class="risk-dot" :class="riskClass(log.riskLevel)" />
                            <span class="log-time">{{ formatTime(log.createdAt) }}</span>
                            <span class="log-tool-name">{{ log.toolName }}</span>
                        </div>
                        <div class="log-details">
                            <span class="log-server">服务器: {{ log.mcpServer }}</span>
                            <span class="log-divider">·</span>
                            <span class="log-duration">耗时: {{ log.durationMs != null ? log.durationMs + 'ms' : '-'
                                }}</span>
                        </div>
                        <div v-if="log.parameters" class="log-params">
                            <span class="params-label">参数:</span>
                            <pre class="params-text">{{ truncateParams(log.parameters) }}</pre>
                        </div>
                        <div class="log-result">
                            <span class="result-label">结果:</span>
                            <span class="result-value" :class="statusClass(log.status)">
                                {{ statusLabel(log.status) }}
                            </span>
                            <span v-if="log.resultSummary" class="result-summary">— {{ log.resultSummary }}</span>
                        </div>
                    </div>
                </div>

                <div v-if="totalPages > 1" class="panel-pagination">
                    <span class="page-info">共 {{ total }} 条 · 第 {{ currentPage }}/{{ totalPages }}
                        页</span>
                    <div class="page-buttons">
                        <button class="page-btn" :disabled="currentPage <= 1" @click="goToPage(currentPage - 1)">‹
                        </button>
                        <button v-for="p in visiblePages" :key="p" class="page-btn"
                            :class="{ active: p === currentPage }" @click="goToPage(p)">
                            {{ p }}
                        </button>
                        <button class="page-btn" :disabled="currentPage >= totalPages"
                            @click="goToPage(currentPage + 1)">›</button>
                    </div>
                </div>
            </div>
        </div>
    </Transition>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import type { OperationLog, LogStats } from '@/types'

const props = defineProps<{
    visible: boolean
    logs: OperationLog[]
    loading: boolean
    total: number
    stats: LogStats | null
}>()

const emit = defineEmits<{
    close: []
    'export-csv': [params: {
        from?: string
        to?: string
        riskLevel?: string | null
        toolName?: string | null
        status?: string | null
    }]
    'query': [params: {
        from?: string
        to?: string
        riskLevel?: string | null
        toolName?: string | null
        status?: string | null
        page?: number
        pageSize?: number
    }]
}>()

const filterDateStart = ref('')
const filterDateEnd = ref('')
const filterRisk = ref<'all' | 'safe' | 'system' | 'destructive'>('all')
const filterStatus = ref<'all' | 'success' | 'failed' | 'rejected' | 'timeout'>('all')
const filterTool = ref('')
const currentPage = ref(1)
const pageSize = 50

let filterDebounceTimer: ReturnType<typeof setTimeout> | null = null

const totalPages = computed(() => Math.max(1, Math.ceil(props.total / pageSize)))

const visiblePages = computed(() => {
    const pages: number[] = []
    const total = totalPages.value
    const current = currentPage.value
    const maxVisible = 5

    let startPage = Math.max(1, current - Math.floor(maxVisible / 2))
    let endPage = Math.min(total, startPage + maxVisible - 1)

    if (endPage - startPage + 1 < maxVisible) {
        startPage = Math.max(1, endPage - maxVisible + 1)
    }

    for (let i = startPage; i <= endPage; i++) {
        pages.push(i)
    }
    return pages
})

function buildQueryParams() {
    return {
        from: filterDateStart.value || undefined,
        to: filterDateEnd.value || undefined,
        riskLevel: filterRisk.value !== 'all' ? filterRisk.value : null,
        toolName: filterTool.value.trim() || null,
        status: filterStatus.value !== 'all' ? filterStatus.value : null,
        page: currentPage.value,
        pageSize,
    }
}

function requestQuery() {
    emit('query', buildQueryParams())
}

function onFilterChange() {
    currentPage.value = 1
    requestQuery()
}

function onFilterChangeDebounced() {
    if (filterDebounceTimer) clearTimeout(filterDebounceTimer)
    filterDebounceTimer = setTimeout(() => {
        currentPage.value = 1
        requestQuery()
    }, 300)
}

function goToPage(page: number) {
    if (page < 1 || page > totalPages.value) return
    currentPage.value = page
    requestQuery()
}

function handleExportCsv() {
    emit('export-csv', {
        from: filterDateStart.value || undefined,
        to: filterDateEnd.value || undefined,
        riskLevel: filterRisk.value !== 'all' ? filterRisk.value : null,
        toolName: filterTool.value.trim() || null,
        status: filterStatus.value !== 'all' ? filterStatus.value : null,
    })
}

// 面板打开时自动加载
watch(() => props.visible, (visible) => {
    if (visible) {
        requestQuery()
    }
})

function formatTime(dateStr: string): string {
    const d = new Date(dateStr)
    const MM = String(d.getMonth() + 1).padStart(2, '0')
    const DD = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    const ss = String(d.getSeconds()).padStart(2, '0')
    return `${MM}-${DD} ${hh}:${mm}:${ss}`
}

function truncateParams(params: string): string {
    if (params.length > 120) return params.slice(0, 120) + '...'
    return params
}

function riskClass(riskLevel: string): string {
    switch (riskLevel) {
        case 'destructive': return 'risk-destructive'
        case 'system': return 'risk-system'
        default: return 'risk-safe'
    }
}

function statusClass(status: string): string {
    switch (status) {
        case 'success': return 'status-success'
        case 'failed':
        case 'error': return 'status-failed'
        case 'rejected': return 'status-rejected'
        case 'timeout': return 'status-timeout'
        default: return ''
    }
}

function statusLabel(status: string): string {
    switch (status) {
        case 'success': return '成功'
        case 'failed':
        case 'error': return '失败'
        case 'rejected': return '已拒绝'
        case 'timeout': return '超时'
        default: return status
    }
}
</script>

<style scoped>
.log-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    z-index: 100;
    display: flex;
    justify-content: flex-end;
}

.log-panel {
    width: 100%;
    max-width: 420px;
    height: 100%;
    background: var(--surface-primary);
    border-left: 1px solid var(--border-primary);
    display: flex;
    flex-direction: column;
    overflow: hidden;
}

/* ─── Header ──────────────────────────── */

.panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-3) var(--space-4);
    border-bottom: 1px solid var(--border-primary);
    flex-shrink: 0;
}

/* ─── Stats Bar (TASK-0203) ────────────── */

.stats-bar {
    display: flex;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border-bottom: 1px solid var(--border-primary);
    flex-shrink: 0;
    background: var(--surface-secondary);
}

.stat-item {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-0-5);
}

.stat-value {
    font-size: var(--font-size-lg, 18px);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
    font-variant-numeric: tabular-nums;
}

.stat-label {
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
}

.risk-safe-text {
    color: var(--success-text);
}

.risk-system-text {
    color: var(--warning-text);
}

.risk-destructive-text {
    color: var(--error-text);
}

.panel-title {
    font-size: var(--font-size-base);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
    margin: 0;
}

.panel-close {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: var(--radius-sm);
    border: none;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
}

.panel-close:hover {
    background: var(--surface-secondary);
    color: var(--text-primary);
}

/* ─── Toolbar / Filters ──────────────────── */

.panel-toolbar {
    padding: var(--space-3) var(--space-4);
    border-bottom: 1px solid var(--border-primary);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
}

.filter-row {
    display: flex;
    gap: var(--space-2);
    align-items: flex-end;
}

.filter-field {
    flex: 1;
    min-width: 0;
}

.filter-label {
    display: block;
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
    margin-bottom: var(--space-0-5);
}

.filter-input {
    width: 100%;
    height: 28px;
    padding: 0 var(--space-2);
    background: var(--input-bg);
    border: 1px solid var(--input-border);
    border-radius: var(--input-radius);
    color: var(--text-primary);
    font-size: var(--font-size-xs);
    outline: none;
    box-sizing: border-box;
    transition: border-color var(--duration-fast) var(--easing-default);
}

.filter-input:focus {
    border-color: var(--input-border-focus);
}

.export-csv-btn {
    height: 28px;
    padding: 0 var(--space-2);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-primary);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-xs);
    cursor: pointer;
    white-space: nowrap;
    transition: all var(--duration-fast) var(--easing-default);
}

.export-csv-btn:hover {
    border-color: var(--accent-primary, var(--interactive-primary));
    color: var(--accent-primary, var(--interactive-primary));
}

/* ─── Body ──────────────────────────── */

.panel-body {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-4);
}

.empty-state {
    text-align: center;
    padding: var(--space-8) 0;
    color: var(--text-tertiary);
    font-size: var(--font-size-sm);
}

/* ─── Log Item ──────────────────────────── */

.log-item {
    background: var(--surface-secondary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-lg);
    padding: var(--space-3);
    margin-bottom: var(--space-3);
    transition: border-color var(--duration-fast) var(--easing-default);
}

.log-item:hover {
    border-color: var(--border-secondary);
}

.log-item:last-child {
    margin-bottom: 0;
}

.log-header {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-bottom: var(--space-1);
}

.risk-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
}

.risk-safe {
    background: var(--success-text);
}

.risk-system {
    background: var(--warning-text);
}

.risk-destructive {
    background: var(--error-text);
}

.log-time {
    font-family: var(--font-family-mono, var(--font-mono));
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
}

.log-tool-name {
    font-family: var(--font-family-mono, var(--font-mono));
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
}

.log-details {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    margin-bottom: var(--space-2);
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
}

.log-divider {
    color: var(--text-muted);
}

.log-params {
    margin-bottom: var(--space-2);
}

.params-label {
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
}

.params-text {
    font-family: var(--font-family-mono, var(--font-mono));
    font-size: var(--font-size-xs);
    color: var(--text-secondary);
    background: var(--surface-tertiary);
    border-radius: var(--radius-md);
    padding: var(--space-2);
    margin: var(--space-1) 0 0;
    max-height: 60px;
    overflow: hidden;
    white-space: pre-wrap;
    word-break: break-all;
    line-height: 1.4;
}

.log-result {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--font-size-xs);
}

.result-label {
    color: var(--text-tertiary);
}

.result-value {
    font-weight: var(--font-weight-medium);
}

.result-value.status-success {
    color: var(--success-text);
}

.result-value.status-failed {
    color: var(--error-text);
}

.result-value.status-rejected {
    color: var(--warning-text);
}

.result-value.status-timeout {
    color: var(--error-text);
}

.result-summary {
    color: var(--text-secondary);
}

/* ─── Pagination ──────────────────────── */

.panel-pagination {
    padding: var(--space-3) var(--space-4);
    border-top: 1px solid var(--border-primary);
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
}

.page-info {
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
    white-space: nowrap;
}

.page-buttons {
    display: flex;
    gap: var(--space-0-5);
}

.page-btn {
    min-width: 28px;
    height: 28px;
    padding: 0 var(--space-1);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-xs);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
    display: flex;
    align-items: center;
    justify-content: center;
}

.page-btn:hover:not(:disabled) {
    border-color: var(--accent-primary, var(--interactive-primary));
    color: var(--accent-primary, var(--interactive-primary));
}

.page-btn.active {
    background: var(--accent-primary, var(--interactive-primary));
    border-color: var(--accent-primary, var(--interactive-primary));
    color: var(--text-inverse);
}

.page-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
}

/* ─── Panel Transition ──────────────────── */

.panel-slide-enter-active,
.panel-slide-leave-active {
    transition: opacity var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-active .log-panel,
.panel-slide-leave-active .log-panel {
    transition: transform var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-from,
.panel-slide-leave-to {
    opacity: 0;
}

.panel-slide-enter-from .log-panel,
.panel-slide-leave-to .log-panel {
    transform: translateX(100%);
}
</style>
