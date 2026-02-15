<template>
    <div class="task-badge-wrap">
        <button v-if="activeTasks.length > 0" class="task-badge" @click="expanded = !expanded"
            :title="`${activeTasks.length} 个任务运行中`">
            <span class="task-badge-icon">🔄</span>
            <span class="task-badge-text">{{ activeTasks.length }} 任务运行中</span>
        </button>

        <Transition name="task-popup">
            <div v-if="expanded && activeTasks.length > 0" class="task-popup">
                <div v-for="task in allTasks" :key="task.id" class="task-item">
                    <div class="task-header">
                        <span class="task-status-icon">{{ statusIcon(task.status) }}</span>
                        <span class="task-desc">{{ task.description }}</span>
                    </div>

                    <div class="task-progress-wrap">
                        <div class="task-progress-bar">
                            <div class="task-progress-fill" :class="progressClass(task.status)"
                                :style="{ width: task.progress + '%' }" />
                        </div>
                        <span class="task-progress-label">
                            <template v-if="task.status === 'running'">
                                {{ task.progress }}%
                                <template v-if="task.startedAt"> · 已运行 {{ elapsedTime(task.startedAt) }}</template>
                            </template>
                            <template v-else-if="task.status === 'pending'">排队中</template>
                            <template v-else-if="task.status === 'completed'">已完成</template>
                            <template v-else-if="task.status === 'failed'">失败</template>
                        </span>
                    </div>
                </div>

                <div v-if="allTasks.length === 0" class="task-empty">
                    暂无后台任务
                </div>
            </div>
        </Transition>
    </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import type { BackgroundTask } from '@/types'

const props = defineProps<{
    tasks: BackgroundTask[]
}>()

const expanded = ref(false)

const activeTasks = computed(() =>
    props.tasks.filter(t => t.status === 'running' || t.status === 'pending')
)

const allTasks = computed(() =>
    [...props.tasks].sort((a, b) => {
        const order: Record<string, number> = { running: 0, pending: 1, failed: 2, completed: 3 }
        return (order[a.status] ?? 4) - (order[b.status] ?? 4)
    })
)

function statusIcon(status: BackgroundTask['status']): string {
    switch (status) {
        case 'running': return '📊'
        case 'pending': return '📥'
        case 'completed': return '✅'
        case 'failed': return '❌'
        default: return '⏳'
    }
}

function progressClass(status: BackgroundTask['status']): string {
    switch (status) {
        case 'running': return 'progress-running'
        case 'completed': return 'progress-completed'
        case 'failed': return 'progress-failed'
        default: return 'progress-pending'
    }
}

function elapsedTime(startedAt: string): string {
    const start = new Date(startedAt)
    const now = new Date()
    const diffSec = Math.floor((now.getTime() - start.getTime()) / 1000)

    if (diffSec < 60) return `${diffSec}s`
    const min = Math.floor(diffSec / 60)
    const sec = diffSec % 60
    if (min < 60) return `${min}m${sec}s`
    const hour = Math.floor(min / 60)
    return `${hour}h${min % 60}m`
}
</script>

<style scoped>
.task-badge-wrap {
    position: relative;
}

.task-badge {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    height: 28px;
    padding: 0 var(--space-2);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-md);
    background: var(--surface-secondary);
    color: var(--text-secondary);
    font-size: var(--font-size-xs);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
    white-space: nowrap;
}

.task-badge:hover {
    border-color: var(--accent-primary, var(--interactive-primary));
    color: var(--accent-primary, var(--interactive-primary));
}

.task-badge-icon {
    font-size: var(--font-size-xs);
    animation: spin 2s linear infinite;
}

@keyframes spin {
    from {
        transform: rotate(0deg);
    }

    to {
        transform: rotate(360deg);
    }
}

/* ─── Task Popup ──────────────────────────── */

.task-popup {
    position: absolute;
    bottom: calc(100% + 8px);
    right: 0;
    width: min(320px, 90vw);
    max-height: 280px;
    overflow-y: auto;
    background: var(--surface-primary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    z-index: 50;
    padding: var(--space-3);
}

.task-item {
    padding: var(--space-2) 0;
    border-bottom: 1px solid var(--border-primary);
}

.task-item:last-child {
    border-bottom: none;
    padding-bottom: 0;
}

.task-item:first-child {
    padding-top: 0;
}

.task-header {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
    margin-bottom: var(--space-1);
}

.task-status-icon {
    font-size: var(--font-size-sm);
    flex-shrink: 0;
}

.task-desc {
    font-size: var(--font-size-sm);
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* ─── Progress Bar ──────────────────────── */

.task-progress-wrap {
    display: flex;
    align-items: center;
    gap: var(--space-2);
}

.task-progress-bar {
    flex: 1;
    height: 4px;
    background: var(--surface-tertiary);
    border-radius: var(--radius-full);
    overflow: hidden;
}

.task-progress-fill {
    height: 100%;
    border-radius: var(--radius-full);
    transition: width var(--duration-normal) var(--easing-default);
}

.progress-running {
    background: var(--accent-primary, var(--interactive-primary));
}

.progress-completed {
    background: var(--success-text);
}

.progress-failed {
    background: var(--error-text);
}

.progress-pending {
    background: var(--text-muted);
}

.task-progress-label {
    font-size: 11px;
    color: var(--text-tertiary);
    white-space: nowrap;
    min-width: 60px;
    text-align: right;
}

.task-empty {
    text-align: center;
    padding: var(--space-4) 0;
    color: var(--text-tertiary);
    font-size: var(--font-size-sm);
}

/* ─── Popup Transition ──────────────────── */

.task-popup-enter-active,
.task-popup-leave-active {
    transition: opacity var(--duration-fast) var(--easing-default),
        transform var(--duration-fast) var(--easing-default);
}

.task-popup-enter-from,
.task-popup-leave-to {
    opacity: 0;
    transform: translateY(4px);
}
</style>
