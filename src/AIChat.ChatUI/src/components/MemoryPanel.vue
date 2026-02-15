<template>
    <Transition name="panel-slide">
        <div v-if="visible" class="memory-overlay" @click.self="$emit('close')">
            <div class="memory-panel">
                <div class="panel-header">
                    <h2 class="panel-title">AI 记忆管理</h2>
                    <button class="panel-close" @click="$emit('close')">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            stroke-width="2">
                            <path d="M18 6L6 18M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div class="panel-toolbar">
                    <input v-model="searchQuery" type="text" class="search-input" placeholder="搜索偏好..." />
                </div>

                <div class="panel-body">
                    <div v-if="loading && filteredPreferences.length === 0" class="empty-state">
                        <p>加载中...</p>
                    </div>
                    <div v-else-if="filteredPreferences.length === 0" class="empty-state">
                        <p>{{ searchQuery ? '未找到匹配偏好' : '暂无记忆数据' }}</p>
                    </div>

                    <div v-for="pref in filteredPreferences" :key="pref.id" class="pref-card">
                        <div class="pref-header">
                            <span class="pref-icon">{{ sourceIcon(pref.source) }}</span>
                            <span class="pref-key">{{ pref.key }}</span>
                        </div>

                        <div class="pref-value-wrap">
                            <template v-if="editingId === pref.id">
                                <input v-model="editValue" type="text" class="pref-edit-input"
                                    @keydown.enter="saveEdit(pref.id)" @keydown.escape="cancelEdit" />
                                <div class="pref-edit-actions">
                                    <button class="pref-btn" @click="saveEdit(pref.id)">保存</button>
                                    <button class="pref-btn" @click="cancelEdit">取消</button>
                                </div>
                            </template>
                            <template v-else>
                                <span class="pref-value">{{ pref.value }}</span>
                            </template>
                        </div>

                        <div class="pref-meta">
                            <span class="pref-source">来源: {{ sourceLabel(pref.source) }}</span>
                            <span class="pref-divider">·</span>
                            <span class="pref-usage">使用 {{ pref.usageCount }} 次</span>
                            <template v-if="pref.source === 'learned'">
                                <span class="pref-divider">·</span>
                                <span class="pref-confidence">置信度 {{ pref.confidence.toFixed(1) }}</span>
                            </template>
                        </div>

                        <div v-if="editingId !== pref.id" class="pref-actions">
                            <button class="pref-btn" @click="startEdit(pref)" title="编辑">编辑</button>
                            <button class="pref-btn btn-danger" @click="$emit('delete', pref.id)" title="删除">删除</button>
                        </div>
                    </div>
                </div>

                <div class="panel-footer">
                    <button class="btn-clear" @click="$emit('clear-all')">清除全部记忆</button>
                </div>
            </div>
        </div>
    </Transition>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import type { UserPreference } from '@/types'

const props = defineProps<{
    visible: boolean
    preferences: UserPreference[]
    loading: boolean
}>()

const emit = defineEmits<{
    close: []
    edit: [id: number, value: string]
    delete: [id: number]
    'clear-all': []
}>()

const searchQuery = ref('')
const editingId = ref<number | null>(null)
const editValue = ref('')

const filteredPreferences = computed(() => {
    const q = searchQuery.value.trim().toLowerCase()
    const sorted = [...props.preferences].sort((a, b) =>
        new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    )
    if (!q) return sorted
    return sorted.filter(p =>
        p.key.toLowerCase().includes(q) ||
        p.value.toLowerCase().includes(q)
    )
})

function sourceIcon(source: UserPreference['source']): string {
    switch (source) {
        case 'learned': return '🧠'
        case 'explicit': return '✏️'
        default: return '📁'
    }
}

function sourceLabel(source: UserPreference['source']): string {
    switch (source) {
        case 'learned': return 'AI学习'
        case 'explicit': return '用户设置'
        default: return source
    }
}

function startEdit(pref: UserPreference) {
    editingId.value = pref.id
    editValue.value = pref.value
}

function saveEdit(id: number) {
    emit('edit', id, editValue.value)
    editingId.value = null
    editValue.value = ''
}

function cancelEdit() {
    editingId.value = null
    editValue.value = ''
}
</script>

<style scoped>
.memory-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    z-index: 100;
    display: flex;
    justify-content: flex-end;
}

.memory-panel {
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
    box-sizing: border-box;
    transition: border-color var(--duration-fast) var(--easing-default);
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

/* ─── Preference Card ──────────────────── */

.pref-card {
    background: var(--surface-secondary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-lg);
    padding: var(--space-3);
    margin-bottom: var(--space-3);
    transition: border-color var(--duration-fast) var(--easing-default);
}

.pref-card:hover {
    border-color: var(--border-secondary);
}

.pref-card:last-child {
    margin-bottom: 0;
}

.pref-header {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
    margin-bottom: var(--space-1);
}

.pref-icon {
    font-size: var(--font-size-sm);
    flex-shrink: 0;
}

.pref-key {
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
}

.pref-value-wrap {
    margin-bottom: var(--space-2);
}

.pref-value {
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
    word-break: break-all;
}

.pref-edit-input {
    width: 100%;
    padding: var(--space-1-5) var(--space-2);
    background: var(--input-bg);
    border: 1px solid var(--input-border-focus);
    border-radius: var(--input-radius);
    color: var(--text-primary);
    font-size: var(--font-size-sm);
    outline: none;
    box-sizing: border-box;
}

.pref-edit-actions {
    display: flex;
    gap: var(--space-1);
    margin-top: var(--space-1);
}

.pref-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--space-1);
    margin-bottom: var(--space-2);
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
}

.pref-divider {
    color: var(--text-muted);
}

.pref-actions {
    display: flex;
    gap: var(--space-1);
}

.pref-btn {
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-primary);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-xs);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
}

.pref-btn:hover {
    border-color: var(--accent-primary, var(--interactive-primary));
    color: var(--accent-primary, var(--interactive-primary));
}

.pref-btn.btn-danger:hover {
    border-color: var(--border-error);
    color: var(--error-text);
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

.panel-slide-enter-active .memory-panel,
.panel-slide-leave-active .memory-panel {
    transition: transform var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-from,
.panel-slide-leave-to {
    opacity: 0;
}

.panel-slide-enter-from .memory-panel,
.panel-slide-leave-to .memory-panel {
    transform: translateX(100%);
}
</style>
