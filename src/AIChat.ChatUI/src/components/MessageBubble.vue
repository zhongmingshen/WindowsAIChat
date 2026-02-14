<template>
  <div :class="['message-bubble', `message-${message.role}`]">
    <!-- User message -->
    <div v-if="message.role === 'user'" class="bubble user-bubble">
      <div class="bubble-content">{{ message.content }}</div>
      <div class="bubble-actions">
        <button class="copy-btn" :title="copied ? '已复制' : '复制'" :aria-label="copied ? '已复制' : '复制'" @click="copyMessage">
          <span class="copy-icon" aria-hidden="true">{{ copied ? '✓' : '⧉' }}</span>
        </button>
      </div>
    </div>

    <!-- Assistant message -->
    <div v-else-if="message.role === 'assistant'" class="bubble ai-bubble">
      <div v-if="message.reasoningContent" class="reasoning-wrap">
        <button class="reasoning-toggle" @click="showReasoning = !showReasoning">
          <span>思维链</span>
          <span class="reasoning-arrow">{{ showReasoning ? '▾' : '▸' }}</span>
        </button>
        <div v-if="showReasoning" class="reasoning-content">{{ displayedReasoning }}</div>
      </div>

      <!-- Tool calls -->
      <div v-if="message.toolCalls?.length" class="tool-calls">
        <ToolCallCard v-for="tc in message.toolCalls" :key="tc.id" :toolCall="tc" />
      </div>

      <!-- Text content -->
      <div v-if="message.content && !isStreaming" class="bubble-content markdown-content" v-html="renderedContent" />
      <div v-else-if="message.content" class="bubble-content stream-content">{{ message.content }}</div>
      <div class="bubble-actions">
        <button class="copy-btn" :title="copied ? '已复制' : '复制'" :aria-label="copied ? '已复制' : '复制'" @click="copyMessage">
          <span class="copy-icon" aria-hidden="true">{{ copied ? '✓' : '⧉' }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js'
import type { ChatMessage } from '@/types'
import ToolCallCard from './ToolCallCard.vue'

const props = defineProps<{
  message: ChatMessage
  isStreaming?: boolean
}>()

const showReasoning = ref(false)
const copied = ref(false)
const MAX_REASONING_RENDER_LENGTH = 12000

// Configure marked
marked.setOptions({
  breaks: true,
  gfm: true
})

// Custom renderer for code blocks
const renderer = new marked.Renderer()
renderer.code = function ({ text, lang }: { text: string; lang?: string }) {
  if (lang && hljs.getLanguage(lang)) {
    const highlighted = hljs.highlight(text, { language: lang }).value
    return `<pre><code class="hljs language-${lang}">${highlighted}</code></pre>`
  }
  const escaped = text.replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<pre><code>${escaped}</code></pre>`
}

marked.use({ renderer })

const renderedContent = computed(() => {
  if (props.isStreaming) return ''
  if (!props.message.content) return ''
  const html = marked.parse(props.message.content) as string
  return DOMPurify.sanitize(html)
})

const displayedReasoning = computed(() => {
  const reasoning = props.message.reasoningContent ?? ''
  if (!reasoning) return ''
  if (reasoning.length <= MAX_REASONING_RENDER_LENGTH) return reasoning
  return `${reasoning.slice(0, MAX_REASONING_RENDER_LENGTH)}\n\n...（内容较长，已截断显示）`
})

const copyText = computed(() => {
  const parts: string[] = []
  if (props.message.reasoningContent) {
    parts.push(`思维链:\n${props.message.reasoningContent}`)
  }
  if (props.message.content) {
    parts.push(props.message.content)
  }
  if (props.message.toolCalls?.length) {
    for (const tc of props.message.toolCalls) {
      const item = [
        `工具: ${tc.name}`,
        `参数: ${tc.arguments || ''}`,
        `结果: ${tc.result || ''}`
      ].join('\n')
      parts.push(item)
    }
  }
  return parts.join('\n\n').trim()
})

async function copyMessage() {
  const text = copyText.value
  if (!text) return

  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    try {
      document.execCommand('copy')
    } finally {
      document.body.removeChild(textarea)
    }
  }

  copied.value = true
  window.setTimeout(() => {
    copied.value = false
  }, 1200)
}
</script>

<style scoped>
.message-bubble {
  display: flex;
  width: 100%;
}

.message-user {
  justify-content: flex-end;
}

.message-assistant {
  justify-content: flex-start;
}

.bubble {
  max-width: 90%;
  padding: var(--space-2-5) var(--space-3);
  word-break: break-word;
}

.user-bubble {
  background: var(--msg-user-bg);
  color: var(--msg-user-text);
  border-radius: var(--msg-user-radius);
  font-size: var(--font-size-sm);
  line-height: var(--line-height-normal);
}

.ai-bubble {
  background: var(--msg-ai-bg);
  color: var(--msg-ai-text);
  border-radius: var(--msg-ai-radius);
  border: 1px solid var(--msg-ai-border);
  max-width: 100%;
}

.tool-calls {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.reasoning-wrap {
  margin-bottom: var(--space-2);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md);
  background: var(--surface-tertiary);
}

.reasoning-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-1-5) var(--space-2);
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  cursor: pointer;
}

.reasoning-toggle:hover {
  color: var(--text-primary);
}

.reasoning-arrow {
  font-family: var(--font-family-mono);
}

.reasoning-content {
  border-top: 1px solid var(--border-primary);
  padding: var(--space-2);
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  white-space: pre-wrap;
  line-height: var(--line-height-relaxed);
  max-height: 260px;
  overflow-y: auto;
}

.tool-calls:last-child {
  margin-bottom: 0;
}

.bubble-content {
  overflow-wrap: break-word;
}

.stream-content {
  white-space: pre-wrap;
}

.bubble-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--space-1);
}

.copy-btn {
  border: 1px solid var(--border-primary);
  background: var(--surface-secondary);
  color: var(--text-secondary);
  border-radius: var(--radius-sm);
  width: 26px;
  height: 22px;
  padding: 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.copy-btn:hover {
  color: var(--text-primary);
  border-color: var(--border-secondary);
}

.copy-icon {
  font-size: 13px;
  line-height: 1;
}
</style>
