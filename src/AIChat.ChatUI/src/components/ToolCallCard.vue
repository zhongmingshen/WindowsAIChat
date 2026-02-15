<template>
    <div :class="['tool-card', `tool-${status}`]">
        <div class="tool-header" role="button" tabindex="0" :aria-expanded="expanded" @click="toggleExpand"
            @keydown.enter.prevent="toggleExpand" @keydown.space.prevent="toggleExpand">
            <span class="tool-icon">{{ statusIcon }}</span>
            <div class="tool-main">
                <div class="tool-main-top">
                    <span class="tool-name">{{ toolCall.name }}</span>
                    <span class="tool-status-text">{{ statusText }}</span>
                </div>
                <div v-if="toolCall.stageConclusion" class="tool-stage-conclusion">{{ toolCall.stageConclusion }}</div>
            </div>
            <button class="tool-expand" type="button" aria-label="展开或收起" @click.stop="toggleExpand">{{ expanded ? '▾' :
                '▸' }}</button>
        </div>

        <div v-if="expanded" class="tool-body">
            <!-- Arguments -->
            <div v-if="toolCall.arguments" class="tool-section">
                <div class="tool-section-label">参数</div>
                <pre class="tool-json"><code>{{ formattedArgs }}</code></pre>
            </div>

            <!-- Result -->
            <div v-if="toolCall.result" class="tool-section">
                <div class="tool-section-label">结果</div>
                <pre class="tool-json"><code>{{ truncatedResult }}</code></pre>
            </div>

            <div v-if="toolCall.stageConclusion" class="tool-section">
                <div class="tool-section-label">阶段结论</div>
                <pre class="tool-json"><code>{{ toolCall.stageConclusion }}</code></pre>
            </div>

            <!-- Error -->
            <div v-if="toolCall.isError && toolCall.result" class="tool-section tool-error-section">
                <div class="tool-section-label">错误</div>
                <pre class="tool-json tool-error-text"><code>{{ toolCall.result }}</code></pre>
            </div>
        </div>
    </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import type { ToolCallInfo } from '@/types'

const props = defineProps<{
    toolCall: ToolCallInfo
}>()

const expanded = ref(false)

const MAX_RESULT_LENGTH = 4000
const MAX_ARGUMENTS_LENGTH = 4000
const MAX_ARGUMENT_PARSE_LENGTH = 20000
const formattedArgsCache = ref('')
const truncatedResultCache = ref('')

const status = computed(() => {
    if (props.toolCall.isError) return 'error'
    if (props.toolCall.result !== undefined) return 'done'
    return 'running'
})

const statusIcon = computed(() => {
    switch (status.value) {
        case 'running': return '⏳'
        case 'done': return '✓'
        case 'error': return '✕'
        default: return '•'
    }
})

const statusText = computed(() => {
    switch (status.value) {
        case 'running': return '执行中...'
        case 'done': return '完成'
        case 'error': return '失败'
        default: return ''
    }
})

const formattedArgs = computed(() => {
    return formattedArgsCache.value
})

const truncatedResult = computed(() => {
    return truncatedResultCache.value
})

function buildFormattedArgs() {
    if (!props.toolCall.arguments) {
        formattedArgsCache.value = ''
        return
    }

    const raw = String(props.toolCall.arguments)
    if (raw.length > MAX_ARGUMENT_PARSE_LENGTH) {
        formattedArgsCache.value = raw.slice(0, MAX_ARGUMENTS_LENGTH) + '\n... (参数过长，已截断)'
        return
    }

    let text: string
    try {
        const obj = typeof props.toolCall.arguments === 'string'
            ? JSON.parse(raw)
            : props.toolCall.arguments
        text = JSON.stringify(obj, null, 2)
    } catch {
        text = raw
    }

    formattedArgsCache.value = text.length > MAX_ARGUMENTS_LENGTH
        ? text.slice(0, MAX_ARGUMENTS_LENGTH) + '\n... (参数过长，已截断)'
        : text
}

function buildTruncatedResult() {
    if (!props.toolCall.result) {
        truncatedResultCache.value = ''
        return
    }

    const str = String(props.toolCall.result)
    truncatedResultCache.value = str.length > MAX_RESULT_LENGTH
        ? str.slice(0, MAX_RESULT_LENGTH) + '\n... (已截断)'
        : str
}

watch(() => expanded.value, (isExpanded) => {
    if (!isExpanded) return
    buildFormattedArgs()
    buildTruncatedResult()
})

watch(() => props.toolCall.arguments, () => {
    if (!expanded.value) return
    buildFormattedArgs()
})

watch(() => props.toolCall.result, () => {
    if (!expanded.value) return
    buildTruncatedResult()
})

function toggleExpand() {
    expanded.value = !expanded.value
}
</script>

<style scoped>
.tool-card {
    background: var(--tool-card-bg);
    border: 1px solid var(--tool-card-border);
    border-radius: var(--tool-card-radius);
    cursor: pointer;
    transition: border-color var(--duration-fast) var(--easing-default);
    overflow: hidden;
}

.tool-card:hover {
    border-color: var(--border-secondary);
}

.tool-running {
    border-left: 3px solid var(--accent-primary);
}

.tool-done {
    border-left: 3px solid var(--feedback-success);
}

.tool-error {
    border-left: 3px solid var(--feedback-error);
}

.tool-header {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-2-5);
    font-size: var(--font-size-xs);
}

.tool-icon {
    flex-shrink: 0;
    font-size: var(--font-size-sm);
}

.tool-name {
    font-family: var(--font-mono);
    font-weight: var(--font-weight-medium);
    color: var(--text-primary);
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.tool-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.tool-main-top {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
}

.tool-status-text {
    color: var(--text-tertiary);
    font-size: var(--font-size-xs);
    flex-shrink: 0;
}

.tool-stage-conclusion {
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.tool-expand {
    border: 0;
    background: transparent;
    color: var(--text-tertiary);
    font-size: 10px;
    flex-shrink: 0;
    cursor: pointer;
}

.tool-body {
    border-top: 1px solid var(--border-primary);
    padding: var(--space-2) var(--space-2-5);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
}

.tool-section-label {
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    margin-bottom: var(--space-1);
}

.tool-json {
    margin: 0;
    padding: var(--space-2);
    background: var(--surface-primary);
    border-radius: var(--radius-sm);
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.5;
    color: var(--text-secondary);
    overflow-x: auto;
    max-height: 200px;
    overflow-y: auto;
    white-space: pre-wrap;
    word-break: break-all;
}

.tool-error-text {
    color: var(--feedback-error);
}
</style>
