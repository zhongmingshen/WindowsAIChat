<template>
    <Transition name="panel-slide">
        <div v-if="visible" class="mcp-overlay" @click.self="$emit('close')">
            <div class="mcp-panel">
                <div class="panel-header">
                    <h2 class="panel-title">MCP 服务管理</h2>
                    <button class="panel-close" @click="$emit('close')">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            stroke-width="2">
                            <path d="M18 6L6 18M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div class="panel-body">
                    <div v-if="servers.length === 0" class="empty-state">
                        <p>暂无 MCP 服务</p>
                    </div>

                    <div v-for="server in servers" :key="server.name" class="server-card">
                        <div class="server-header">
                            <div class="server-info">
                                <div class="server-name-row">
                                    <span class="status-dot" :class="statusClass(server.status)" />
                                    <span class="server-name">{{ server.name }}</span>
                                    <span class="status-label">{{ statusLabel(server.status) }}</span>
                                </div>
                                <p class="server-desc">{{ server.description || '无描述' }}</p>
                            </div>
                            <div class="server-actions">
                                <button class="action-btn" :class="{ 'btn-danger': server.enabled }"
                                    @click="toggleServer(server)" :title="server.enabled ? '禁用' : '启用'">
                                    {{ server.enabled ? '禁用' : '启用' }}
                                </button>
                                <button v-if="server.enabled && server.status !== 'Idle'" class="action-btn btn-ghost"
                                    @click="restartServer(server)" :disabled="server.status === 'Starting'" title="重启">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                                        stroke-width="2">
                                        <path
                                            d="M1 4v6h6M23 20v-6h-6M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15" />
                                    </svg>
                                </button>
                            </div>
                        </div>

                        <div v-if="server.toolNames && server.toolNames.length > 0" class="tool-list">
                            <span class="tool-count">{{ server.toolCount }} 工具</span>
                            <div class="tool-tags">
                                <span v-for="tool in server.toolNames" :key="tool" class="tool-tag">{{ tool }}</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="panel-footer">
                    <button class="btn-refresh" @click="refreshStatus">刷新状态</button>
                </div>
            </div>
        </div>
    </Transition>
</template>

<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted } from 'vue'
import { useBridge } from '@/composables/useBridge'
import type { McpServerSummary, McpServerStatus } from '@/types'

const props = defineProps<{
    visible: boolean
}>()

const emit = defineEmits<{
    close: []
}>()

const bridge = useBridge()
const servers = ref<McpServerSummary[]>([])
const cleanups: (() => void)[] = []

function statusClass(status: McpServerStatus) {
    switch (status) {
        case 'Running': return 'status-running'
        case 'Starting': return 'status-starting'
        case 'Idle': return 'status-idle'
        case 'Stopped': return 'status-stopped'
        case 'Error': return 'status-error'
        case 'Disabled': return 'status-disabled'
        default: return ''
    }
}

function statusLabel(status: McpServerStatus) {
    switch (status) {
        case 'Running': return '运行中'
        case 'Starting': return '启动中...'
        case 'Idle': return '待命'
        case 'Stopped': return '已停止'
        case 'Error': return '错误'
        case 'Disabled': return '已禁用'
        default: return status
    }
}

function refreshStatus() {
    bridge.send('get_mcp_status')
}

function toggleServer(server: McpServerSummary) {
    bridge.send('toggle_mcp_server', { name: server.name, enabled: !server.enabled })
}

function restartServer(server: McpServerSummary) {
    bridge.send('restart_mcp_server', { name: server.name })
}

watch(() => props.visible, (v) => {
    if (v) refreshStatus()
})

onMounted(() => {
    cleanups.push(
        bridge.onMessage('mcp_status', (payload: McpServerSummary[]) => {
            servers.value = payload
        })
    )
    cleanups.push(
        bridge.onMessage('mcp_server_restarting', (payload: { name: string }) => {
            const s = servers.value.find(s => s.name === payload.name)
            if (s) s.status = 'Starting'
        })
    )
    cleanups.push(
        bridge.onMessage('mcp_server_restarted', () => {
            refreshStatus()
        })
    )
})

onUnmounted(() => {
    cleanups.forEach(fn => fn())
})
</script>

<style scoped>
.mcp-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    z-index: 100;
    display: flex;
    justify-content: flex-end;
}

.mcp-panel {
    width: 100%;
    max-width: 380px;
    height: 100%;
    background: var(--surface-primary);
    border-left: 1px solid var(--border-primary);
    display: flex;
    flex-direction: column;
    overflow: hidden;
}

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

/* ─── Server Card ──────────────────────────── */

.server-card {
    background: var(--surface-secondary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-lg);
    padding: var(--space-3);
    margin-bottom: var(--space-3);
    transition: border-color var(--duration-fast) var(--easing-default);
}

.server-card:hover {
    border-color: var(--border-secondary);
}

.server-card:last-child {
    margin-bottom: 0;
}

.server-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: var(--space-2);
}

.server-info {
    flex: 1;
    min-width: 0;
}

.server-name-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-bottom: var(--space-1);
}

.status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
}

.status-running {
    background: var(--success-text);
}

.status-starting {
    background: var(--warning-text);
    animation: pulse 1.5s ease-in-out infinite;
}

.status-idle {
    background: #64748b;
}

.status-stopped {
    background: #94a3b8;
}

.status-error {
    background: var(--error-text);
}

.status-disabled {
    background: #475569;
    opacity: 0.5;
}

@keyframes pulse {

    0%,
    100% {
        opacity: 1;
    }

    50% {
        opacity: 0.4;
    }
}

.server-name {
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
    font-family: var(--font-mono);
}

.status-label {
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
}

.server-desc {
    font-size: var(--font-size-xs);
    color: var(--text-secondary);
    margin: 0;
    line-height: 1.4;
}

/* ─── Actions ──────────────────────────── */

.server-actions {
    display: flex;
    gap: var(--space-1);
    flex-shrink: 0;
}

.action-btn {
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-primary);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-xs);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
    white-space: nowrap;
}

.action-btn:hover {
    border-color: var(--accent-primary);
    color: var(--accent-primary);
}

.action-btn.btn-danger:hover {
    border-color: var(--border-error);
    color: var(--error-text);
}

.action-btn.btn-ghost {
    border: none;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-1);
}

.action-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
}

/* ─── Tool Tags ──────────────────────────── */

.tool-list {
    margin-top: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--border-primary);
}

.tool-count {
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
    margin-bottom: var(--space-1);
    display: block;
}

.tool-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
}

.tool-tag {
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--text-secondary);
    background: var(--surface-primary);
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-primary);
}

/* ─── Footer ──────────────────────────── */

.panel-footer {
    padding: var(--space-3) var(--space-4);
    border-top: 1px solid var(--border-primary);
    flex-shrink: 0;
}

.btn-refresh {
    width: 100%;
    padding: var(--space-2) var(--space-4);
    border-radius: var(--radius-md);
    border: 1px solid var(--border-primary);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
}

.btn-refresh:hover {
    border-color: var(--accent-primary);
    color: var(--accent-primary);
    background: var(--surface-secondary);
}

/* ─── Panel Transition ──────────────────── */

.panel-slide-enter-active,
.panel-slide-leave-active {
    transition: opacity var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-active .mcp-panel,
.panel-slide-leave-active .mcp-panel {
    transition: transform var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-from,
.panel-slide-leave-to {
    opacity: 0;
}

.panel-slide-enter-from .mcp-panel,
.panel-slide-leave-to .mcp-panel {
    transform: translateX(100%);
}
</style>
