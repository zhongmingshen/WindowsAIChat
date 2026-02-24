<template>
    <div class="chat-view">
        <div class="chat-toolbar">
            <div class="privacy-indicator" v-if="privacyModeEnabled" title="隐私模式已开启 — 敏感操作需要确认">
                🔒 隐私
            </div>
            <div class="history-menu-wrap" :class="{ disabled: isGenerating }">
                <button class="history-menu-btn" :disabled="isGenerating" @click="toggleHistoryMenu">
                    历史对话
                    <span class="history-menu-arrow">{{ showHistoryMenu ? '▴' : '▾' }}</span>
                </button>
                <div v-if="showHistoryMenu" class="history-menu" @click.stop>
                    <div class="history-search-wrap">
                        <input v-model="historySearchQuery" type="text" class="history-search-input"
                            placeholder="搜索对话..." @click.stop />
                    </div>
                    <div v-for="conv in filteredConversations" :key="conv.id" class="history-item"
                        :class="{ active: conv.id === selectedConversationId }">
                        <button class="history-select-btn" :disabled="isGenerating"
                            @click="onSelectConversation(conv.id)">
                            <span class="history-title">{{ conv.title || '新对话' }}</span>
                        </button>
                        <span class="history-right">
                            <span class="history-count">{{ conv.messageCount }}</span>
                            <button class="history-delete" :disabled="isGenerating" aria-label="删除对话" title="删除对话"
                                @click.stop="onDeleteConversation(conv.id)">
                                🗑
                            </button>
                        </span>
                    </div>
                    <div v-if="filteredConversations.length === 0" class="history-empty">
                        {{ historySearchQuery ? '未找到匹配对话' : '暂无历史对话' }}
                    </div>
                </div>
            </div>
            <button class="new-chat-btn" :disabled="isGenerating" @click="newChat">新对话</button>
            <div class="export-menu-wrap" v-if="messages.length > 0">
                <button class="export-btn" @click.stop="showExportMenu = !showExportMenu" title="导出对话">
                    ⬇
                </button>
                <div v-if="showExportMenu" class="export-menu" @click.stop>
                    <button class="export-option" @click="onExport('markdown')">导出 Markdown</button>
                    <button class="export-option" @click="onExport('json')">导出 JSON</button>
                </div>
            </div>
        </div>

        <!-- Messages area -->
        <MessageList :messages="messages" :isGenerating="isGenerating" :streaming-assistant-id="streamingAssistantId"
            :loading-status-text="generationStatusText" @regenerate="handleRegenerate" />

        <!-- Input area -->
        <ChatInput :isGenerating="isGenerating" @send="sendMessage" @cancel="cancelGeneration" @new-chat="newChat" />

        <!-- Settings panel overlay -->
        <SettingsPanel :visible="showSettings" :config="config" @close="showSettings = false" @save="handleConfigSave"
            @theme-preview="handleThemePreview" />

        <!-- MCP management panel overlay -->
        <McpPanel :visible="showMcpPanel" @close="showMcpPanel = false" />

        <!-- Clipboard history panel overlay -->
        <ClipboardHistoryPanel :visible="showClipboardPanel" :entries="clipboardEntries" :loading="clipboardLoading"
            @close="showClipboardPanel = false" @copy="onClipboardCopy" @pin="onClipboardPin"
            @delete="onClipboardDelete" @clear-all="onClipboardClearAll" @search="onClipboardSearch"
            @load-more="onClipboardLoadMore" />

        <!-- Operation log viewer panel overlay -->
        <OperationLogViewer :visible="showLogPanel" :logs="operationLogs" :loading="logLoading" :total="logTotal"
            :stats="logStats" @close="showLogPanel = false" @export-csv="onExportCsv" @query="onLogQuery" />

        <!-- Memory panel overlay -->
        <MemoryPanel :visible="showMemoryPanel" :preferences="memoryPreferences" :loading="memoryLoading"
            @close="showMemoryPanel = false" @edit="onMemoryEdit" @delete="onMemoryDelete"
            @clear-all="onMemoryClearAll" />

        <!-- Workflow panel overlay (TASK-0401) -->
        <WorkflowPanel :visible="showWorkflowPanel" :workflows="workflowList" :loading="workflowLoading"
            :recording="workflowRecording" :recordingSteps="workflowRecordingSteps" :playing="workflowPlaying"
            :playProgress="workflowPlayProgress" :playTotal="workflowPlayTotal" :playError="workflowPlayError"
            :preview="workflowPreview" :previewLoading="workflowPreviewLoading" @close="showWorkflowPanel = false"
            @start-recording="onWorkflowStartRecording" @stop-recording="onWorkflowStopRecording"
            @request-preview="onWorkflowRequestPreview" @confirm-play="onWorkflowConfirmPlay"
            @cancel-preview="onWorkflowCancelPreview" @cancel-play="onWorkflowCancelPlay" @delete="onWorkflowDelete"
            @rename="onWorkflowRename" />

        <!-- Tool confirmation dialog -->
        <ToolConfirmDialog :request="pendingConfirmation" @respond="respondToolConfirm" />

        <div class="bottom-bar">
            <div class="panel-toggles">
                <button class="toggle-btn" @click="openClipboardPanel()" title="剪贴板历史">📋</button>
                <button class="toggle-btn" @click="showLogPanel = true" title="操作日志">📜</button>
                <button class="toggle-btn" @click="showMemoryPanel = true; loadMemoryPreferences()"
                    title="AI 记忆">🧠</button>
                <button class="toggle-btn" @click="openWorkflowPanel()" title="工作流">🔄</button>
            </div>
            <BackgroundTaskBadge :tasks="backgroundTasks" />
            <div class="token-indicator" :title="sessionTokenUsageText">
                {{ sessionTokenUsageText }}
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue'
import { useChat } from '@/composables/useChat'
import { useBridge } from '@/composables/useBridge'
import MessageList from './MessageList.vue'
import ChatInput from './ChatInput.vue'
import SettingsPanel from './SettingsPanel.vue'
import McpPanel from './McpPanel.vue'
import ToolConfirmDialog from './ToolConfirmDialog.vue'
import ClipboardHistoryPanel from './ClipboardHistoryPanel.vue'
import OperationLogViewer from './OperationLogViewer.vue'
import MemoryPanel from './MemoryPanel.vue'
import BackgroundTaskBadge from './BackgroundTaskBadge.vue'
import WorkflowPanel from './WorkflowPanel.vue'
import type { ClipboardEntry, OperationLog, UserPreference, BackgroundTask, LogStats, PrivacyModeStatus, WorkflowSummary, WorkflowRecordingStatus, WorkflowPlayStatus, WorkflowPreview } from '@/types'

const {
    messages,
    isGenerating,
    generationStatusText,
    streamingAssistantId,
    config,
    conversationSummaries,
    selectedConversationId,
    pendingConfirmation,
    sessionTokenUsageText,
    sendMessage,
    cancelGeneration,
    newChat,
    loadConversation,
    deleteConversation,
    respondToolConfirm,
    regenerateMessage,
    downloadExport,
    applyTheme,
} = useChat()
const bridge = useBridge()
const showSettings = ref(false)
const showMcpPanel = ref(false)
const showHistoryMenu = ref(false)
const historySearchQuery = ref('')
const showExportMenu = ref(false)
const showClipboardPanel = ref(false)
const showLogPanel = ref(false)
const showMemoryPanel = ref(false)
const cleanups: (() => void)[] = []

// ─── Mock Data (骨架阶段，后续由后端数据替换) ─────

// ─── Clipboard State (TASK-0201: real data from backend) ─────

const clipboardEntries = ref<ClipboardEntry[]>([])
const clipboardLoading = ref(false)
const clipboardPage = ref(1)
const clipboardPageSize = 20
const clipboardTotal = ref(0)
const clipboardSearchQuery = ref('')

// ─── Operation Log State (TASK-0203: real data from backend) ─────

const operationLogs = ref<OperationLog[]>([])
const logLoading = ref(false)
const logTotal = ref(0)
const logStats = ref<LogStats | null>(null)

// ─── Memory State (TASK-0202: real data from backend) ─────

const memoryPreferences = ref<UserPreference[]>([])
const memoryLoading = ref(false)

// ─── Privacy Mode State (TASK-0303) ─────

const privacyModeEnabled = ref(false)

// ─── Background Tasks State (TASK-0301: real data from backend) ─────

const backgroundTasks = ref<BackgroundTask[]>([])

// ─── Workflow State (TASK-0401: real data from backend) ─────

const showWorkflowPanel = ref(false)
const workflowList = ref<WorkflowSummary[]>([])
const workflowLoading = ref(false)
const workflowRecording = ref(false)
const workflowRecordingSteps = ref(0)
const workflowPlaying = ref(false)
const workflowPlayProgress = ref(0)
const workflowPlayTotal = ref(0)
const workflowPlayError = ref('')
const workflowPreviewLoading = ref(false)
const workflowPreview = ref<WorkflowPreview | null>(null)

// ─── Clipboard Event Handlers (TASK-0201: real Bridge comm) ─────

function loadClipboardHistory() {
    clipboardLoading.value = true
    bridge.getClipboardHistory(clipboardPage.value, clipboardPageSize, clipboardSearchQuery.value)
}

function openClipboardPanel() {
    showClipboardPanel.value = true
    clipboardPage.value = 1
    loadClipboardHistory()
}

function onClipboardCopy(entry: ClipboardEntry) {
    bridge.clipboardAction('copy', entry.id)
}

function onClipboardPin(id: number) {
    bridge.clipboardAction('pin', id)
}

function onClipboardDelete(id: number) {
    bridge.clipboardAction('delete', id)
}

function onClipboardClearAll() {
    bridge.clipboardAction('clear_all')
}

function onClipboardSearch(query: string) {
    clipboardSearchQuery.value = query
    clipboardPage.value = 1
    loadClipboardHistory()
}

function onClipboardLoadMore() {
    if (clipboardLoading.value) return
    if (clipboardEntries.value.length >= clipboardTotal.value) return
    clipboardPage.value++
    clipboardLoading.value = true
    bridge.getClipboardHistory(clipboardPage.value, clipboardPageSize, clipboardSearchQuery.value)
}

function onExportCsv(params: { from?: string; to?: string; riskLevel?: string | null; toolName?: string | null; status?: string | null }) {
    bridge.exportOperationLogsCsv(params)
}

function onLogQuery(params: { from?: string; to?: string; riskLevel?: string | null; toolName?: string | null; status?: string | null; page?: number; pageSize?: number }) {
    logLoading.value = true
    bridge.getOperationLogs(params)
}

// ─── Memory Event Handlers (TASK-0202: real Bridge comm) ─────

function loadMemoryPreferences() {
    memoryLoading.value = true
    bridge.getMemoryPreferences()
}

function onMemoryEdit(id: number, value: string) {
    bridge.memoryAction('edit', id, value)
}

function onMemoryDelete(id: number) {
    bridge.memoryAction('delete', id)
}

function onMemoryClearAll() {
    bridge.memoryAction('clear_all')
}

// ─── Workflow Event Handlers (TASK-0401: real Bridge comm) ─────

function openWorkflowPanel() {
    showWorkflowPanel.value = true
    workflowLoading.value = true
    workflowPreview.value = null
    workflowPreviewLoading.value = false
    bridge.queryWorkflows()
}

function onWorkflowStartRecording() {
    bridge.startWorkflowRecording()
}

function onWorkflowStopRecording(name: string, description: string) {
    bridge.stopWorkflowRecording(name, description)
}

function onWorkflowPlay(id: string) {
    bridge.playWorkflow(id)
}

function onWorkflowRequestPreview(id: string) {
    workflowPreviewLoading.value = true
    workflowPreview.value = null
    bridge.queryWorkflowPreview(id)
}

function onWorkflowConfirmPlay(id: string) {
    workflowPreview.value = null
    workflowPreviewLoading.value = false
    onWorkflowPlay(id)
}

function onWorkflowCancelPreview() {
    workflowPreview.value = null
    workflowPreviewLoading.value = false
}

function onWorkflowCancelPlay() {
    bridge.cancelWorkflowPlay()
}

function onWorkflowDelete(id: string) {
    bridge.deleteWorkflow(id)
}

function onWorkflowRename(id: string, name: string) {
    bridge.renameWorkflow(id, name)
}

const filteredConversations = computed(() => {
    const q = historySearchQuery.value.trim().toLowerCase()
    if (!q) return conversationSummaries.value
    return conversationSummaries.value.filter(c =>
        (c.title || '').toLowerCase().includes(q)
    )
})

function onSelectConversation(id: string) {
    if (!id) return
    loadConversation(id)
    showHistoryMenu.value = false
}

function onDeleteConversation(id: string) {
    if (!id || isGenerating.value) return
    deleteConversation(id)
}

function toggleHistoryMenu() {
    if (isGenerating.value) return
    showHistoryMenu.value = !showHistoryMenu.value
}

function onDocumentClick(event: MouseEvent) {
    const target = event.target as HTMLElement
    if (!target.closest('.history-menu-wrap')) {
        showHistoryMenu.value = false
    }
    if (!target.closest('.export-menu-wrap')) {
        showExportMenu.value = false
    }
}

function onExport(format: 'markdown' | 'json') {
    downloadExport(format)
    showExportMenu.value = false
}

function handleConfigSave(newConfig: any) {
    Object.assign(config, newConfig)
    bridge.updateConfig(newConfig)
}

function handleThemePreview(theme: 'light' | 'dark' | 'system') {
    applyTheme(theme)
}

function handleRegenerate(messageId: string) {
    regenerateMessage(messageId)
}

onMounted(() => {
    document.addEventListener('click', onDocumentClick)
    cleanups.push(bridge.onMessage('show_settings', () => {
        bridge.getConfig()
        showSettings.value = true
    }))
    cleanups.push(bridge.onMessage('show_mcp_panel', () => {
        showMcpPanel.value = true
    }))
    cleanups.push(bridge.onMessage('show_clipboard_panel', () => {
        openClipboardPanel()
    }))
    cleanups.push(bridge.onMessage('show_log_panel', () => {
        showLogPanel.value = true
        // OperationLogViewer's watch on visible handles initial load automatically
    }))
    cleanups.push(bridge.onMessage('show_memory_panel', () => {
        showMemoryPanel.value = true
        loadMemoryPreferences()
    }))

    // ─── Operation Log Bridge handlers (TASK-0203) ─────
    cleanups.push(bridge.onMessage('operation_log_result', (payload: any) => {
        logLoading.value = false
        operationLogs.value = payload.logs || []
        logTotal.value = payload.total || 0
        if (payload.stats) {
            logStats.value = payload.stats
        }
    }))

    cleanups.push(bridge.onMessage('operation_log_export_result', (payload: any) => {
        if (payload.csv) {
            const blob = new Blob([payload.csv], { type: 'text/csv;charset=utf-8;' })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = `operation_logs_${new Date().toISOString().slice(0, 10)}.csv`
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)
            URL.revokeObjectURL(url)
        }
    }))

    // ─── Memory Bridge handlers (TASK-0202) ─────
    cleanups.push(bridge.onMessage('memory_result', (payload: any) => {
        memoryLoading.value = false
        memoryPreferences.value = payload.preferences || []
    }))

    cleanups.push(bridge.onMessage('memory_action_result', (_payload: any) => {
        // Action complete; data refresh is triggered by the backend automatically
    }))

    // ─── Clipboard Bridge handlers (TASK-0201) ─────
    cleanups.push(bridge.onMessage('clipboard_history_result', (payload: any) => {
        clipboardLoading.value = false
        clipboardPage.value = payload.page || 1
        if (payload.page === 1) {
            clipboardEntries.value = payload.entries || []
        } else {
            // Append for load-more (deduplicate by id)
            const existingIds = new Set(clipboardEntries.value.map(e => e.id))
            const newEntries = (payload.entries || []).filter((e: ClipboardEntry) => !existingIds.has(e.id))
            clipboardEntries.value = [...clipboardEntries.value, ...newEntries]
        }
        clipboardTotal.value = payload.total || 0
    }))

    cleanups.push(bridge.onMessage('clipboard_new_entry', (payload: any) => {
        if (payload.entry) {
            const existed = clipboardEntries.value.some(e => e.id === payload.entry.id)
            // Prepend new entry to the list (avoid duplicate)
            clipboardEntries.value = clipboardEntries.value.filter(e => e.id !== payload.entry.id)
            clipboardEntries.value.unshift(payload.entry)
            if (!existed) {
                clipboardTotal.value++
            }
        }
    }))

    // ─── Privacy Mode Bridge handlers (TASK-0303) ─────
    cleanups.push(bridge.onMessage('privacy_mode_status', (payload: any) => {
        privacyModeEnabled.value = payload.enabled ?? false
    }))

    // ─── Background Tasks Bridge handlers (TASK-0301) ─────
    cleanups.push(bridge.onMessage('background_tasks_update', (payload: any) => {
        backgroundTasks.value = payload.tasks || []
    }))

    // Load initial background tasks from backend
    bridge.queryBackgroundTasks()

    // Navigate to conversation when Toast notification is clicked
    cleanups.push(bridge.onMessage('navigate_to_conversation', (payload: any) => {
        if (payload.conversationId) {
            loadConversation(payload.conversationId)
        }
    }))

    // Sync privacy mode from initial config
    if (config.privacyMode?.enabled) {
        privacyModeEnabled.value = true
    }

    // Also listen for config_update to sync privacy mode
    cleanups.push(bridge.onMessage('config_update', (payload: any) => {
        if (payload.privacyMode) {
            privacyModeEnabled.value = payload.privacyMode.enabled ?? false
        }
    }))

    // ─── Workflow Bridge handlers (TASK-0401) ─────
    cleanups.push(bridge.onMessage('workflow_list_result', (payload: any) => {
        workflowLoading.value = false
        workflowList.value = payload.workflows || []
    }))

    cleanups.push(bridge.onMessage('workflow_recording_status', (payload: any) => {
        workflowRecording.value = payload.recording ?? false
        workflowRecordingSteps.value = payload.steps ?? 0
    }))

    cleanups.push(bridge.onMessage('workflow_play_status', (payload: any) => {
        workflowPlaying.value = payload.playing ?? false
        workflowPlayProgress.value = payload.progress ?? 0
        workflowPlayTotal.value = payload.total ?? 0
        workflowPlayError.value = payload.error || ''
        if (payload.playing) {
            workflowPreview.value = null
            workflowPreviewLoading.value = false
        }
        // Refresh list after playback completes (runCount updated)
        if (!payload.playing && showWorkflowPanel.value) {
            bridge.queryWorkflows()
        }
    }))

    cleanups.push(bridge.onMessage('workflow_preview_result', (payload: any) => {
        workflowPreviewLoading.value = false
        workflowPreview.value = payload.preview || null
    }))

    cleanups.push(bridge.onMessage('show_workflow_panel', () => {
        openWorkflowPanel()
    }))
})

onUnmounted(() => {
    document.removeEventListener('click', onDocumentClick)
    cleanups.forEach((fn) => fn())
})
</script>

<style scoped>
.chat-view {
    height: 100%;
    display: flex;
    flex-direction: column;
    position: relative;
    overflow: hidden;
}

.chat-toolbar {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-bottom: 1px solid var(--border-primary);
    background: var(--surface-primary);
}

.privacy-indicator {
    margin-right: auto;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 4px;
    font-size: var(--font-size-xs);
    font-weight: 600;
    color: #fecaca;
    background: rgba(220, 38, 38, 0.2);
    border: 1px solid rgba(220, 38, 38, 0.4);
    user-select: none;
}

.history-menu-wrap {
    position: relative;
}

.history-menu-wrap.disabled {
    opacity: 0.6;
}

.history-menu-btn {
    min-width: 220px;
    height: 32px;
    border: 1px solid var(--input-border);
    border-radius: var(--radius-md);
    background: var(--input-bg);
    color: var(--text-primary);
    font-size: var(--font-size-xs);
    padding: 0 var(--space-2);
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    cursor: pointer;
}

.history-menu-btn:hover:not(:disabled) {
    border-color: var(--input-border-focus);
}

.history-menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    width: min(420px, 56vw);
    max-height: 320px;
    overflow-y: auto;
    overflow-x: auto;
    background: var(--surface-primary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg);
    z-index: 20;
    padding: var(--space-1);
}

.history-item {
    width: max-content;
    min-width: 100%;
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-1-5) var(--space-2);
}

.history-item:hover,
.history-item.active {
    background: var(--surface-secondary);
    border-color: var(--border-primary);
}

.history-select-btn {
    flex: 1;
    min-width: 220px;
    border: none;
    background: transparent;
    color: var(--text-primary);
    text-align: left;
    cursor: pointer;
    padding: 0;
}

.history-title {
    display: block;
    white-space: nowrap;
    text-align: left;
}

.history-right {
    position: sticky;
    right: 0;
    display: inline-flex;
    align-items: center;
    gap: var(--space-1-5);
    color: var(--text-secondary);
    font-size: 11px;
    padding: 0 0 0 var(--space-2);
    background: var(--surface-secondary);
    z-index: 1;
}

.history-delete {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border: none;
    background: transparent;
    cursor: pointer;
    border-radius: var(--radius-sm);
    font-size: 12px;
}

.history-delete:hover {
    background: var(--surface-tertiary);
    color: var(--text-primary);
}

.history-empty {
    color: var(--text-secondary);
    font-size: var(--font-size-xs);
    padding: var(--space-2);
    text-align: center;
}

.history-search-wrap {
    padding: var(--space-1) var(--space-1) var(--space-1-5);
    border-bottom: 1px solid var(--border-primary);
}

.history-search-input {
    width: 100%;
    height: 28px;
    border: 1px solid var(--input-border);
    border-radius: var(--radius-sm);
    background: var(--input-bg);
    color: var(--text-primary);
    font-size: var(--font-size-xs);
    padding: 0 var(--space-2);
    outline: none;
    box-sizing: border-box;
}

.history-search-input:focus {
    border-color: var(--input-border-focus);
}

.history-search-input::placeholder {
    color: var(--text-secondary);
}

.history-menu-arrow {
    color: var(--text-secondary);
}

.new-chat-btn {
    height: 32px;
    padding: 0 var(--space-3);
    border: 1px solid var(--btn-secondary-border, var(--border-primary));
    border-radius: var(--radius-md);
    background: var(--surface-secondary);
    color: var(--text-primary);
    cursor: pointer;
    font-size: var(--font-size-xs);
}

.new-chat-btn:disabled,
.history-menu-btn:disabled {
    opacity: 0.6;
    cursor: not-allowed;
}

.new-chat-btn:hover:not(:disabled) {
    background: var(--surface-tertiary);
}

.token-indicator {
    font-size: 11px;
    color: var(--text-secondary);
    background: color-mix(in srgb, var(--surface-primary) 92%, transparent);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-sm);
    padding: 2px 8px;
    max-width: min(62%, 420px);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
}

/* ─── Bottom Bar ──────────────────────────── */

.bottom-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-1-5) var(--space-3);
    border-top: 1px solid var(--border-primary);
    background: var(--surface-primary);
    flex-shrink: 0;
}

.panel-toggles {
    display: flex;
    gap: var(--space-1);
}

.toggle-btn {
    width: 28px;
    height: 28px;
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-sm);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: all var(--duration-fast) var(--easing-default);
}

.toggle-btn:hover {
    background: var(--surface-secondary);
    border-color: var(--accent-primary, var(--interactive-primary));
}

.export-menu-wrap {
    position: relative;
}

.export-btn {
    height: 32px;
    width: 32px;
    border: 1px solid var(--btn-secondary-border, var(--border-primary));
    border-radius: var(--radius-md);
    background: var(--surface-secondary);
    color: var(--text-primary);
    cursor: pointer;
    font-size: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
}

.export-btn:hover {
    background: var(--surface-tertiary);
}

.export-menu {
    position: absolute;
    top: calc(100% + 6px);
    right: 0;
    min-width: 140px;
    background: var(--surface-primary);
    border: 1px solid var(--border-primary);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg);
    z-index: 20;
    padding: var(--space-1);
}

.export-option {
    display: block;
    width: 100%;
    border: none;
    background: transparent;
    color: var(--text-primary);
    font-size: var(--font-size-xs);
    padding: var(--space-1-5) var(--space-2);
    text-align: left;
    cursor: pointer;
    border-radius: var(--radius-sm);
}

.export-option:hover {
    background: var(--surface-secondary);
}
</style>
