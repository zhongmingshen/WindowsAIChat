<template>
    <Teleport to="body">
        <div v-if="request" class="confirm-overlay" @click.self="onDeny">
            <div class="confirm-dialog" :class="riskClass">
                <div class="confirm-header">
                    <span class="confirm-icon">{{ riskIcon }}</span>
                    <span class="confirm-title">{{ riskTitle }}</span>
                </div>
                <div class="confirm-body">
                    <div class="confirm-tool-name">
                        <span class="label">工具</span>
                        <code>{{ request.name }}</code>
                    </div>
                    <div v-if="request.impactPreview" class="confirm-preview">
                        <span class="label">影响预览</span>
                        <div class="preview-content">
                            <div v-if="request.impactPreview.description" class="preview-desc">{{
                                request.impactPreview.description }}</div>
                            <ul v-if="request.impactPreview.items?.length" class="preview-list">
                                <li v-for="(item, idx) in request.impactPreview.items" :key="idx" class="preview-item">
                                    <span class="preview-name">{{ item.name || '-' }}</span>
                                    <span v-if="item.path" class="preview-path">{{ item.path }}</span>
                                    <span v-if="item.size || item.modified" class="preview-meta">
                                        {{ item.size || '-' }}
                                        <template v-if="item.modified"> · {{ item.modified }}</template>
                                    </span>
                                </li>
                            </ul>
                        </div>
                    </div>
                    <div class="confirm-args">
                        <span class="label">参数</span>
                        <pre class="args-pre">{{ formattedArgs }}</pre>
                    </div>
                </div>
                <div class="confirm-actions">
                    <button class="btn btn-deny" @click="onDeny">拒绝</button>
                    <button class="btn btn-approve" @click="onApprove">允许执行</button>
                </div>
            </div>
        </div>
    </Teleport>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ToolConfirmRequest } from '@/types'

const props = defineProps<{
    request: ToolConfirmRequest | null
}>()

const emit = defineEmits<{
    respond: [id: string, approved: boolean]
}>()

const riskClass = computed(() => {
    if (!props.request) return ''
    return `risk-${props.request.riskLevel}`
})

const riskIcon = computed(() => {
    if (!props.request) return ''
    switch (props.request.riskLevel) {
        case 'destructive': return '⚠️'
        case 'system': return '🔧'
        default: return 'ℹ️'
    }
})

const riskTitle = computed(() => {
    if (!props.request) return ''
    switch (props.request.riskLevel) {
        case 'destructive': return '高风险操作确认'
        case 'system': return '系统操作确认'
        default: return '操作确认'
    }
})

const formattedArgs = computed(() => {
    if (!props.request?.args) return ''
    try {
        return JSON.stringify(JSON.parse(props.request.args), null, 2)
    } catch {
        return props.request.args
    }
})

function onApprove() {
    if (props.request) {
        emit('respond', props.request.id, true)
    }
}

function onDeny() {
    if (props.request) {
        emit('respond', props.request.id, false)
    }
}
</script>

<style scoped>
.confirm-overlay {
    position: fixed;
    inset: 0;
    z-index: 9999;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.5);
    backdrop-filter: blur(2px);
    animation: fadeIn 0.15s ease-out;
}

@keyframes fadeIn {
    from {
        opacity: 0;
    }

    to {
        opacity: 1;
    }
}

.confirm-dialog {
    width: min(420px, 90vw);
    max-height: 80vh;
    display: flex;
    flex-direction: column;
    background: var(--surface-primary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-lg, 12px);
    box-shadow: var(--shadow-lg, 0 8px 32px rgba(0, 0, 0, 0.24));
    overflow: hidden;
    animation: slideUp 0.2s ease-out;
}

@keyframes slideUp {
    from {
        transform: translateY(12px);
        opacity: 0;
    }

    to {
        transform: translateY(0);
        opacity: 1;
    }
}

.confirm-dialog.risk-destructive {
    border-color: #e74c3c;
}

.confirm-dialog.risk-system {
    border-color: #f39c12;
}

.confirm-header {
    display: flex;
    align-items: center;
    gap: var(--space-2, 8px);
    padding: var(--space-3, 12px) var(--space-4, 16px);
    border-bottom: 1px solid var(--border-primary);
}

.risk-destructive .confirm-header {
    background: rgba(231, 76, 60, 0.08);
}

.risk-system .confirm-header {
    background: rgba(243, 156, 18, 0.08);
}

.confirm-icon {
    font-size: 20px;
    line-height: 1;
}

.confirm-title {
    font-size: var(--font-size-sm, 14px);
    font-weight: 600;
    color: var(--text-primary);
}

.confirm-body {
    padding: var(--space-3, 12px) var(--space-4, 16px);
    overflow-y: auto;
    flex: 1;
}

.confirm-tool-name {
    display: flex;
    align-items: center;
    gap: var(--space-2, 8px);
    margin-bottom: var(--space-2, 8px);
}

.confirm-tool-name code {
    font-family: var(--font-mono, 'Consolas', monospace);
    font-size: var(--font-size-sm, 14px);
    color: var(--text-primary);
    background: var(--surface-secondary);
    padding: 2px 6px;
    border-radius: var(--radius-sm, 4px);
}

.label {
    font-size: var(--font-size-xs, 12px);
    color: var(--text-secondary);
    white-space: nowrap;
    min-width: 28px;
}

.confirm-args {
    display: flex;
    gap: var(--space-2, 8px);
}

.confirm-preview {
    display: flex;
    gap: var(--space-2, 8px);
    margin-bottom: var(--space-2, 8px);
}

.preview-content {
    flex: 1;
    background: var(--surface-secondary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-sm, 4px);
    padding: var(--space-2, 8px);
}

.preview-desc {
    font-size: var(--font-size-xs, 12px);
    color: var(--text-primary);
    margin-bottom: var(--space-1, 4px);
}

.preview-list {
    margin: 0;
    padding-left: 16px;
}

.preview-item {
    font-size: var(--font-size-xs, 12px);
    color: var(--text-secondary);
    margin: 2px 0;
}

.preview-name {
    color: var(--text-primary);
    font-weight: 500;
}

.preview-path,
.preview-meta {
    display: block;
    word-break: break-all;
}

.args-pre {
    flex: 1;
    font-family: var(--font-mono, 'Consolas', monospace);
    font-size: 12px;
    color: var(--text-primary);
    background: var(--surface-secondary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-sm, 4px);
    padding: var(--space-2, 8px);
    margin: 0;
    max-height: 200px;
    overflow-y: auto;
    white-space: pre-wrap;
    word-break: break-all;
}

.confirm-actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2, 8px);
    padding: var(--space-3, 12px) var(--space-4, 16px);
    border-top: 1px solid var(--border-primary);
}

.btn {
    height: 32px;
    padding: 0 var(--space-4, 16px);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-md, 8px);
    font-size: var(--font-size-xs, 12px);
    cursor: pointer;
    transition: all 0.15s ease;
}

.btn-deny {
    background: var(--surface-secondary);
    color: var(--text-primary);
}

.btn-deny:hover {
    background: var(--surface-tertiary);
}

.btn-approve {
    background: var(--accent-primary, #3498db);
    color: #fff;
    border-color: var(--accent-primary, #3498db);
}

.btn-approve:hover {
    filter: brightness(1.1);
}

.risk-destructive .btn-approve {
    background: #e74c3c;
    border-color: #e74c3c;
}

.risk-system .btn-approve {
    background: #f39c12;
    border-color: #f39c12;
}
</style>
