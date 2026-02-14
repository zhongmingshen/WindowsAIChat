<template>
  <div class="chat-input-wrapper">
    <div class="input-container">
      <textarea
        ref="textareaRef"
        v-model="inputText"
        :placeholder="isGenerating ? '等待回复中...' : '输入消息...'"
        :disabled="isGenerating"
        class="chat-textarea"
        rows="1"
        @keydown="handleKeydown"
        @input="autoResize"
      />
      <div class="input-actions">
        <button
          v-if="isGenerating"
          class="btn-cancel"
          title="取消"
          @click="$emit('cancel')"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="6" y="6" width="12" height="12" rx="2" />
          </svg>
        </button>
        <button
          v-else
          class="btn-send"
          :disabled="!inputText.trim()"
          title="发送 (Enter)"
          @click="send"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M22 2L11 13" />
            <path d="M22 2L15 22L11 13L2 9L22 2Z" />
          </svg>
        </button>
      </div>
    </div>
    <div class="input-hint">
      <span>Enter 发送 · Shift+Enter 换行</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, nextTick, onMounted } from 'vue'

defineProps<{
  isGenerating: boolean
}>()

const emit = defineEmits<{
  send: [text: string]
  cancel: []
}>()

const inputText = ref('')
const textareaRef = ref<HTMLTextAreaElement | null>(null)

const MAX_HEIGHT = 120

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
}

function send() {
  const text = inputText.value.trim()
  if (!text) return
  emit('send', text)
  inputText.value = ''
  nextTick(() => {
    autoResize()
  })
}

function autoResize() {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = Math.min(el.scrollHeight, MAX_HEIGHT) + 'px'
}

function focus() {
  textareaRef.value?.focus()
}

onMounted(() => {
  focus()
})

defineExpose({ focus })
</script>

<style scoped>
.chat-input-wrapper {
  padding: var(--space-3);
  border-top: 1px solid var(--border-primary);
  background: var(--surface-primary);
}

.input-container {
  display: flex;
  align-items: flex-end;
  gap: var(--space-2);
  background: var(--input-bg);
  border: 1px solid var(--input-border);
  border-radius: var(--input-radius);
  padding: var(--space-2) var(--space-2-5);
  transition: border-color var(--duration-fast) var(--ease-out),
              box-shadow var(--duration-fast) var(--ease-out);
}

.input-container:focus-within {
  border-color: var(--input-border-focus);
  box-shadow: var(--input-ring);
}

.chat-textarea {
  flex: 1;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-family: var(--font-family-body);
  font-size: var(--font-size-sm);
  line-height: var(--line-height-normal);
  resize: none;
  outline: none;
  padding: 0;
  max-height: 120px;
  min-height: 20px;
}

.chat-textarea::placeholder {
  color: var(--text-muted);
}

.chat-textarea:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.input-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.btn-send,
.btn-cancel {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: none;
  cursor: pointer;
  transition: all var(--duration-fast) var(--ease-out);
}

.btn-send {
  background: var(--btn-primary-bg);
  color: var(--btn-primary-text);
}

.btn-send:hover:not(:disabled) {
  background: var(--btn-primary-hover-bg);
}

.btn-send:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.btn-cancel {
  background: var(--color-red-500);
  color: var(--color-white);
}

.btn-cancel:hover {
  opacity: 0.85;
}

.input-hint {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--space-1);
  font-size: 11px;
  color: var(--text-tertiary);
}
</style>
