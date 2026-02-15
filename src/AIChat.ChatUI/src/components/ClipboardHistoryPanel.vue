<template>
    <Transition name="panel-slide">
        <div v-if="visible" class="clipboard-overlay" @click.self="$emit('close')">
            <div class="clipboard-panel">
                <div class="panel-header">
                    <h2 class="panel-title">剪贴板历史</h2>
                    <button class="panel-close" @click="$emit('close')">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            stroke-width="2">
                            <path d="M18 6L6 18M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div class="panel-toolbar">
                    <div class="search-wrap">
                        <input v-model="searchQuery" type="text" class="search-input" placeholder="搜索剪贴板历史..."
                            @input="onSearch" />
                    </div>
                </div>

                <div class="panel-body" @scroll="onScroll">
                    <div v-if="loading && filteredEntries.length === 0" class="empty-state">
                        <p>加载中...</p>
                    </div>
                    <div v-else-if="filteredEntries.length === 0" class="empty-state">
                        <p>{{ searchQuery ? '未找到匹配记录' : '暂无剪贴板历史' }}</p>
                    </div>

                    <div v-for="entry in filteredEntries" :key="entry.id" class="clip-card"
                        :class="{ pinned: entry.pinned }">
                        <div class="clip-header">
                            <span class="clip-icon">{{ contentTypeIcon(entry.contentType) }}</span>
                            <span class="clip-preview-title">{{ previewTitle(entry) }}</span>
                            <span v-if="entry.pinned" class="pin-badge">📌</span>
                        </div>

                        <div class="clip-meta">
                            <span class="clip-time">{{ formatTime(entry.createdAt) }}</span>
                            <span v-if="entry.sourceApp" class="clip-source">· {{ entry.sourceApp }}</span>
                        </div>

                        <div class="clip-content">
                            <template v-if="entry.contentType === 'image'">
                                <div class="clip-image-placeholder">🖼️ 图片内容</div>
                            </template>
                            <template v-else>
                                <pre class="clip-text">{{ truncateContent(entry.content) }}</pre>
                            </template>
                        </div>

                        <div class="clip-actions">
                            <button class="clip-btn" @click="$emit('copy', entry)" title="复制">复制</button>
                            <button class="clip-btn" @click="$emit('pin', entry.id)"
                                :title="entry.pinned ? '取消置顶' : '置顶'">
                                {{ entry.pinned ? '取消置顶' : '置顶' }}
                            </button>
                            <button class="clip-btn btn-danger" @click="$emit('delete', entry.id)"
                                title="删除">删除</button>
                        </div>
                    </div>

                    <div v-if="loading && filteredEntries.length > 0" class="loading-more">
                        <p>加载更多...</p>
                    </div>
                </div>

                <div class="panel-footer">
                    <button class="btn-clear" @click="$emit('clear-all')">清除全部历史</button>
                </div>
            </div>
        </div>
    </Transition>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import type { ClipboardEntry } from '@/types'

const props = defineProps<{
    visible: boolean
    entries: ClipboardEntry[]
    loading: boolean
}>()

const emit = defineEmits<{
    close: []
    copy: [entry: ClipboardEntry]
    pin: [id: number]
    delete: [id: number]
    'clear-all': []
    search: [query: string]
    'load-more': []
}>()

const searchQuery = ref('')

const filteredEntries = computed(() => {
    const q = searchQuery.value.trim().toLowerCase()
    const sorted = [...props.entries].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    })
    if (!q) return sorted
    return sorted.filter(e =>
        e.content.toLowerCase().includes(q) ||
        (e.sourceApp || '').toLowerCase().includes(q)
    )
})

function contentTypeIcon(type: ClipboardEntry['contentType']): string {
    switch (type) {
        case 'text': return '📋'
        case 'image': return '🖼️'
        case 'file': return '📁'
        case 'html': return '🌐'
        default: return '📋'
    }
}

function previewTitle(entry: ClipboardEntry): string {
    if (entry.preview) return entry.preview
    if (entry.contentType === 'image') return '图片'
    if (entry.contentType === 'file') return '文件路径'
    const firstLine = entry.content.split('\n')[0]
    return firstLine.length > 40 ? firstLine.slice(0, 40) + '...' : firstLine
}

function truncateContent(content: string): string {
    if (content.length > 200) return content.slice(0, 200) + '...'
    return content
}

function formatTime(dateStr: string): string {
    const date = new Date(dateStr)
    const now = new Date()
    const diffMs = now.getTime() - date.getTime()
    const diffMin = Math.floor(diffMs / 60000)

    if (diffMin < 1) return '刚刚'
    if (diffMin < 60) return `${diffMin} 分钟前`
    const diffHour = Math.floor(diffMin / 60)
    if (diffHour < 24) return `${diffHour} 小时前`
    const diffDay = Math.floor(diffHour / 24)
    if (diffDay < 7) return `${diffDay} 天前`
    return date.toLocaleDateString('zh-CN')
}

function onSearch() {
    emit('search', searchQuery.value)
}

function onScroll(event: Event) {
    const el = event.target as HTMLElement
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 50) {
        emit('load-more')
    }
}
</script>

<style scoped>
.clipboard-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    z-index: 100;
    display: flex;
    justify-content: flex-end;
}

.clipboard-panel {
    width: 100%;
    max-width: 380px;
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

/* ─── Toolbar ──────────────────────────── */

.panel-toolbar {
    padding: var(--space-3) var(--space-4);
    border-bottom: 1px solid var(--border-primary);
    flex-shrink: 0;
}

.search-wrap {
    width: 100%;
}

.search-input {
    width: 100%;
    height: 32px;
    padding: 0 var(--space-2-5);
    background: var(--input-bg);
    border: 1px solid var(--input-border);
    border-radius: var(--input-radius);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    outline: none;
    transition: border-color var(--duration-fast) var(--easing-default);
    box-sizing: border-box;
}

.search-input:focus {
    border-color: var(--input-border-focus);
    box-shadow: var(--input-ring);
}

.search-input::placeholder {
    color: var(--text-placeholder, var(--text-muted));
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

/* ─── Clip Card ──────────────────────────── */

.clip-card {
    background: var(--surface-secondary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-lg);
    padding: var(--space-3);
    margin-bottom: var(--space-3);
    transition: border-color var(--duration-fast) var(--easing-default);
}

.clip-card:hover {
    border-color: var(--border-secondary);
}

.clip-card.pinned {
    border-color: var(--accent-primary, var(--interactive-primary));
    border-left-width: 3px;
}

.clip-card:last-child {
    margin-bottom: 0;
}

.clip-header {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
    margin-bottom: var(--space-1);
}

.clip-icon {
    font-size: var(--font-size-sm);
    flex-shrink: 0;
}

.clip-preview-title {
    flex: 1;
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.pin-badge {
    font-size: var(--font-size-xs);
    flex-shrink: 0;
}

.clip-meta {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    margin-bottom: var(--space-2);
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
}

.clip-content {
    margin-bottom: var(--space-2);
}

.clip-text {
    font-family: var(--font-family-mono, var(--font-mono));
    font-size: var(--font-size-xs);
    color: var(--text-secondary);
    background: var(--surface-tertiary);
    border-radius: var(--radius-md);
    padding: var(--space-2);
    margin: 0;
    max-height: 80px;
    overflow: hidden;
    white-space: pre-wrap;
    word-break: break-all;
    line-height: 1.4;
}

.clip-image-placeholder {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 60px;
    background: var(--surface-tertiary);
    border-radius: var(--radius-md);
    font-size: var(--font-size-sm);
    color: var(--text-tertiary);
}

.clip-actions {
    display: flex;
    gap: var(--space-1);
}

.clip-btn {
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-primary);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-xs);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
}

.clip-btn:hover {
    border-color: var(--accent-primary, var(--interactive-primary));
    color: var(--accent-primary, var(--interactive-primary));
}

.clip-btn.btn-danger:hover {
    border-color: var(--border-error);
    color: var(--error-text);
}

/* ─── Loading ──────────────────────────── */

.loading-more {
    text-align: center;
    padding: var(--space-3) 0;
    color: var(--text-tertiary);
    font-size: var(--font-size-xs);
}

/* ─── Footer ──────────────────────────── */

.panel-footer {
    padding: var(--space-3) var(--space-4);
    border-top: 1px solid var(--border-primary);
    flex-shrink: 0;
}

.btn-clear {
    width: 100%;
    padding: var(--space-2) var(--space-4);
    border-radius: var(--radius-md);
    border: 1px solid var(--border-error);
    background: transparent;
    color: var(--error-text);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
}

.btn-clear:hover {
    background: var(--error-bg);
}

/* ─── Panel Transition ──────────────────── */

.panel-slide-enter-active,
.panel-slide-leave-active {
    transition: opacity var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-active .clipboard-panel,
.panel-slide-leave-active .clipboard-panel {
    transition: transform var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-from,
.panel-slide-leave-to {
    opacity: 0;
}

.panel-slide-enter-from .clipboard-panel,
.panel-slide-leave-to .clipboard-panel {
    transform: translateX(100%);
}
</style>
