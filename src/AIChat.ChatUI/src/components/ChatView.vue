<template>
    <div class="chat-view">
        <div class="chat-toolbar">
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
            @regenerate="handleRegenerate" />

        <!-- Input area -->
        <ChatInput :isGenerating="isGenerating" @send="sendMessage" @cancel="cancelGeneration" @new-chat="newChat" />

        <!-- Settings panel overlay -->
        <SettingsPanel :visible="showSettings" :config="config" @close="showSettings = false"
            @save="handleConfigSave" />

        <!-- MCP management panel overlay -->
        <McpPanel :visible="showMcpPanel" @close="showMcpPanel = false" />

        <!-- Tool confirmation dialog -->
        <ToolConfirmDialog :request="pendingConfirmation" @respond="respondToolConfirm" />

        <div class="token-indicator" :title="sessionTokenUsageText">
            {{ sessionTokenUsageText }}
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

const {
    messages,
    isGenerating,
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
} = useChat()
const bridge = useBridge()
const showSettings = ref(false)
const showMcpPanel = ref(false)
const showHistoryMenu = ref(false)
const historySearchQuery = ref('')
const showExportMenu = ref(false)
const cleanups: (() => void)[] = []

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
    position: absolute;
    right: var(--space-3);
    bottom: calc(var(--space-2) + 2px);
    z-index: 5;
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
