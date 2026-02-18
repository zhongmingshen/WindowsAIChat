<template>
  <div :class="['message-bubble', `message-${message.role}`]">
    <!-- User message -->
    <div v-if="message.role === 'user'" class="bubble user-bubble">
      <div v-if="message.images?.length" class="message-images">
        <img v-for="(img, idx) in message.images" :key="idx" :src="`data:${img.mimeType};base64,${img.data}`"
          class="message-image" @click="openImageFullscreen($event)" />
      </div>
      <div class="bubble-content">{{ message.content }}</div>
      <div class="bubble-actions user-actions">
        <button class="copy-btn" :title="copied ? '已复制' : '复制'" :aria-label="copied ? '已复制' : '复制'"
          @click="copyMessage">
          <span class="copy-icon" aria-hidden="true">{{ copied ? '✓' : '⧉' }}</span>
        </button>
      </div>
    </div>

    <!-- Assistant message -->
    <div v-else-if="message.role === 'assistant'" class="bubble ai-bubble">
      <div v-if="message.reasoningContent" class="reasoning-wrap">
        <button class="reasoning-toggle" type="button" :aria-expanded="isReasoningExpanded"
          @click="showReasoning = !showReasoning">
          <span>思维链</span>
          <span class="reasoning-arrow">{{ isReasoningExpanded ? '▾' : '▸' }}</span>
        </button>
        <div v-if="isReasoningExpanded" class="reasoning-content">{{ displayedReasoning }}</div>
      </div>

      <!-- Tool calls -->
      <div v-if="message.toolCalls?.length" class="tool-calls">
        <ToolCallCard v-for="tc in message.toolCalls" :key="tc.id" :toolCall="tc" />
      </div>

      <!-- Text content -->
      <div v-if="message.content && !isStreaming" class="bubble-content markdown-content" ref="bubbleRef"
        v-html="renderedContent" />
      <div v-else-if="message.content" class="bubble-content stream-content">{{ message.content }}</div>
      <div class="bubble-actions ai-actions">
        <button class="copy-btn" :title="copied ? '已复制' : '复制'" :aria-label="copied ? '已复制' : '复制'"
          @click="copyMessage">
          <span class="copy-icon" aria-hidden="true">{{ copied ? '✓' : '⧉' }}</span>
        </button>
        <button v-if="!isStreaming" class="copy-btn" title="重新生成" aria-label="重新生成"
          @click="emit('regenerate', message.id)">
          <span class="copy-icon" aria-hidden="true">↻</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onUpdated, nextTick } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import hljs from 'highlight.js'
import type { ChatMessage } from '@/types'
import ToolCallCard from './ToolCallCard.vue'

const props = defineProps<{
  message: ChatMessage
  isStreaming?: boolean
}>()

const emit = defineEmits<{
  regenerate: [messageId: string]
}>()

const showReasoning = ref(false)
const copied = ref(false)
const bubbleRef = ref<HTMLElement | null>(null)
const MAX_REASONING_RENDER_LENGTH = 12000

// Configure marked
marked.setOptions({
  breaks: true,
  gfm: true
})

// Custom renderer for code blocks with copy button
const renderer = new marked.Renderer()
renderer.code = function ({ text, lang }: { text: string; lang?: string }) {
  const langLabel = lang || ''
  const copyBtnHtml = `<button class="code-copy-btn" data-code="${text.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}" title="复制代码">⧉</button>`
  if (lang && hljs.getLanguage(lang)) {
    const highlighted = hljs.highlight(text, { language: lang }).value
    return `<pre class="code-block"><div class="code-header"><span class="code-lang">${langLabel}</span>${copyBtnHtml}</div><code class="hljs language-${lang}">${highlighted}</code></pre>`
  }
  const escaped = text.replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<pre class="code-block"><div class="code-header"><span class="code-lang">${langLabel}</span>${copyBtnHtml}</div><code>${escaped}</code></pre>`
}

marked.use({ renderer })

const renderedContent = computed(() => {
  if (props.isStreaming) return ''
  if (!props.message.content) return ''
  const html = marked.parse(props.message.content) as string
  return DOMPurify.sanitize(html)
})

const isReasoningExpanded = computed(() => {
  if (props.isStreaming) return true
  return showReasoning.value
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

function openImageFullscreen(e: MouseEvent) {
  const img = e.target as HTMLImageElement
  if (!img?.src) return
  const overlay = document.createElement('div')
  overlay.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center;cursor:zoom-out;'
  const fullImg = document.createElement('img')
  fullImg.src = img.src
  fullImg.style.cssText = 'max-width:90vw;max-height:90vh;object-fit:contain;border-radius:4px;'
  overlay.appendChild(fullImg)
  overlay.addEventListener('click', () => overlay.remove())
  document.body.appendChild(overlay)
}

function setupCodeCopyButtons() {
  if (!bubbleRef.value) return
  const buttons = bubbleRef.value.querySelectorAll('.code-copy-btn')
  buttons.forEach((btn) => {
    const el = btn as HTMLButtonElement
    if (el.dataset.bound) return
    el.dataset.bound = '1'
    el.addEventListener('click', async () => {
      const code = el.dataset.code
        ?.replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
      if (!code) return
      try { await navigator.clipboard.writeText(code) } catch { /* fallback */ }
      el.textContent = '✓'
      setTimeout(() => { el.textContent = '⧉' }, 1200)
    })
  })
}

onMounted(() => nextTick(setupCodeCopyButtons))
onUpdated(() => nextTick(setupCodeCopyButtons))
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
  position: relative;
  overflow: visible;
  margin-bottom: 10px;
}

.user-bubble {
  background: var(--msg-user-bg);
  color: var(--msg-user-text);
  border-radius: var(--msg-user-radius);
  font-size: var(--font-size-sm);
  line-height: var(--line-height-normal);
}

.message-images {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.message-image {
  max-width: 200px;
  max-height: 150px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  cursor: zoom-in;
  border: 1px solid rgba(255, 255, 255, 0.15);
  transition: transform 0.15s ease;
}

.message-image:hover {
  transform: scale(1.03);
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
  position: absolute;
  bottom: -12px;
  display: flex;
  margin-top: 0;
}

.user-actions {
  left: -10px;
  justify-content: flex-start;
}

.ai-actions {
  right: -10px;
  justify-content: flex-end;
}

.copy-btn {
  border: none;
  background: transparent;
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
  opacity: 0.9;
}

.copy-icon {
  font-size: 13px;
  line-height: 1;
}
</style>

<!-- Code block copy button styles (unscoped for v-html) -->
<style>
.code-block {
  position: relative;
  margin: var(--space-2) 0;
}

.code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px;
  background: rgba(0, 0, 0, 0.15);
  border-radius: 6px 6px 0 0;
  font-size: 11px;
}

.code-lang {
  color: var(--text-secondary);
  font-family: var(--font-family-mono, 'Consolas', monospace);
}

.code-copy-btn {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 14px;
  padding: 2px 6px;
  border-radius: 4px;
  transition: all 0.15s ease;
}

.code-copy-btn:hover {
  color: var(--text-primary);
  background: rgba(255, 255, 255, 0.1);
}

.code-block code {
  display: block;
  border-radius: 0 0 6px 6px;
}
</style>
