<template>
  <div class="message-list" ref="listRef">
    <!-- Welcome message -->
    <div v-if="messages.length === 0" class="welcome">
      <div class="welcome-icon">✦</div>
      <h2>AIChat</h2>
      <p>你好！我是你的 Windows 桌面 AI 助手。</p>
      <p class="sub">我可以帮你搜索文件、编辑文档、执行命令、搜索网页等。</p>
    </div>

    <!-- Messages -->
    <div v-for="msg in messages" :key="msg.id" class="message-wrapper">
      <MessageBubble :message="msg" :is-streaming="msg.id === streamingAssistantId"
        @regenerate="(id: string) => $emit('regenerate', id)" />
    </div>

    <!-- Loading indicator -->
    <div v-if="isGenerating && !hasStreamContent" class="loading-indicator stagger-in">
      <div class="loading-dots">
        <span class="loading-dot">●</span>
        <span class="loading-dot">●</span>
        <span class="loading-dot">●</span>
      </div>
      <div class="loading-text">{{ loadingStatusText || '正在生成回答...' }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick, computed } from 'vue'
import type { ChatMessage } from '@/types'
import MessageBubble from './MessageBubble.vue'

const props = defineProps<{
  messages: ChatMessage[]
  isGenerating: boolean
  streamingAssistantId?: string
  loadingStatusText?: string
}>()

const emit = defineEmits<{
  regenerate: [messageId: string]
}>()

const listRef = ref<HTMLElement>()
let scrollTimer: number | null = null

const hasStreamContent = computed(() => {
  const last = props.messages[props.messages.length - 1]
  return last?.role === 'assistant' && last.content
})

// Auto-scroll to bottom on new messages
watch(
  () => props.messages.length,
  () => {
    scheduleScroll(false)
  }
)

watch(
  () => props.messages[props.messages.length - 1]?.content,
  () => {
    scheduleScroll(true)
  }
)

watch(
  () => props.messages[props.messages.length - 1]?.reasoningContent,
  () => {
    scheduleScroll(true)
  }
)

function scheduleScroll(onlyWhenNearBottom: boolean) {
  if (scrollTimer !== null) return

  scrollTimer = window.setTimeout(() => {
    scrollTimer = null
    nextTick(() => {
      if (!onlyWhenNearBottom || isNearBottom()) {
        scrollToBottom()
      }
    })
  }, 33)
}

function scrollToBottom() {
  if (listRef.value) {
    listRef.value.scrollTop = listRef.value.scrollHeight
  }
}

function isNearBottom(): boolean {
  if (!listRef.value) return true
  const { scrollTop, scrollHeight, clientHeight } = listRef.value
  return scrollHeight - scrollTop - clientHeight < 100
}
</script>

<style scoped>
.message-list {
  flex: 1;
  overflow-y: auto;
  padding: var(--space-4) var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  flex: 1;
  padding: var(--space-8) var(--space-4);
  animation: slideUp var(--duration-slow) var(--ease-spring) both;
}

.welcome-icon {
  font-size: 48px;
  color: var(--interactive-primary);
  margin-bottom: var(--space-4);
}

.welcome h2 {
  font-family: var(--font-family-display);
  font-size: var(--font-size-2xl);
  font-weight: var(--font-weight-bold);
  color: var(--text-primary);
  margin-bottom: var(--space-2);
  letter-spacing: var(--letter-spacing-tight);
}

.welcome p {
  color: var(--text-secondary);
  font-size: var(--font-size-sm);
  line-height: var(--line-height-relaxed);
}

.welcome .sub {
  color: var(--text-muted);
  font-size: var(--font-size-xs);
  margin-top: var(--space-1);
}

.message-wrapper {
  display: flex;
  flex-direction: column;
}

.loading-indicator {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3);
}

.loading-dots {
  display: flex;
  gap: var(--space-1);
  color: var(--text-muted);
  font-size: 8px;
}

.loading-text {
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
}
</style>
