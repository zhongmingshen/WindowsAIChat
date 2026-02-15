<template>
  <div class="chat-input-wrapper">
    <!-- Image preview strip -->
    <div v-if="pendingImages.length" class="image-preview-strip">
      <div v-for="(img, idx) in pendingImages" :key="idx" class="image-preview-item">
        <img :src="`data:${img.mimeType};base64,${img.data}`" class="preview-thumb" />
        <button class="preview-remove" @click="removeImage(idx)" title="移除">×</button>
      </div>
    </div>
    <div class="input-container">
      <button class="btn-attach" title="上传图片" :disabled="isGenerating" @click="triggerFileInput">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <polyline points="21 15 16 10 5 21" />
        </svg>
      </button>
      <input ref="fileInputRef" type="file" accept="image/*" multiple class="hidden-file-input"
        @change="handleFileSelect" />
      <textarea ref="textareaRef" v-model="inputText" :placeholder="isGenerating ? '等待回复中...' : '输入消息... (可粘贴图片)'"
        :disabled="isGenerating" class="chat-textarea" rows="1" @keydown="handleKeydown" @input="autoResize"
        @paste="handlePaste" />
      <div class="input-actions">
        <button v-if="isGenerating" class="btn-cancel" title="取消" @click="$emit('cancel')">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <rect x="6" y="6" width="12" height="12" rx="2" />
          </svg>
        </button>
        <button v-else class="btn-send" :disabled="!inputText.trim() && !pendingImages.length" title="发送 (Enter)"
          @click="send">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M22 2L11 13" />
            <path d="M22 2L15 22L11 13L2 9L22 2Z" />
          </svg>
        </button>
      </div>
    </div>
    <div class="input-hint">
      <span>Enter 发送 · Shift+Enter 换行 · Ctrl+V 粘贴图片</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, nextTick, onMounted } from 'vue'
import type { ImageAttachment } from '@/types'

defineProps<{
  isGenerating: boolean
}>()

const emit = defineEmits<{
  send: [text: string, images?: ImageAttachment[]]
  cancel: []
}>()

const inputText = ref('')
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const pendingImages = ref<ImageAttachment[]>([])

const MAX_HEIGHT = 120
const MAX_IMAGE_SIZE = 4 * 1024 * 1024 // 4MB

function handleKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
}

function send() {
  const text = inputText.value.trim()
  if (!text && !pendingImages.value.length) return
  const images = pendingImages.value.length > 0 ? [...pendingImages.value] : undefined
  emit('send', text || '请描述这张图片', images)
  inputText.value = ''
  pendingImages.value = []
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

function handlePaste(e: ClipboardEvent) {
  const items = e.clipboardData?.items
  if (!items) return

  for (const item of items) {
    if (item.type.startsWith('image/')) {
      e.preventDefault()
      const file = item.getAsFile()
      if (file) addImageFile(file)
      return
    }
  }
}

function triggerFileInput() {
  fileInputRef.value?.click()
}

function handleFileSelect(e: Event) {
  const input = e.target as HTMLInputElement
  const files = input.files
  if (!files) return
  for (const file of files) {
    if (file.type.startsWith('image/')) {
      addImageFile(file)
    }
  }
  input.value = '' // reset so same file can be selected again
}

function addImageFile(file: File) {
  if (file.size > MAX_IMAGE_SIZE) {
    console.warn(`Image too large: ${(file.size / 1024 / 1024).toFixed(1)}MB, max ${MAX_IMAGE_SIZE / 1024 / 1024}MB`)
    return
  }
  const reader = new FileReader()
  reader.onload = () => {
    const result = reader.result as string
    // result is "data:image/png;base64,XXXXXX"
    const match = result.match(/^data:(image\/[^;]+);base64,(.+)$/)
    if (match) {
      pendingImages.value.push({
        data: match[2],
        mimeType: match[1],
      })
    }
  }
  reader.readAsDataURL(file)
}

function removeImage(index: number) {
  pendingImages.value.splice(index, 1)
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

.image-preview-strip {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2);
  margin-bottom: var(--space-2);
  overflow-x: auto;
  background: var(--surface-secondary);
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md);
}

.image-preview-item {
  position: relative;
  flex-shrink: 0;
}

.preview-thumb {
  width: 64px;
  height: 64px;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-primary);
}

.preview-remove {
  position: absolute;
  top: -6px;
  right: -6px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1px solid var(--border-primary);
  background: var(--surface-primary);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}

.preview-remove:hover {
  background: var(--color-red-500, #e74c3c);
  color: white;
  border-color: transparent;
}

.hidden-file-input {
  display: none;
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

.btn-attach {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  border: none;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  flex-shrink: 0;
  transition: all var(--duration-fast) var(--ease-out);
}

.btn-attach:hover:not(:disabled) {
  color: var(--text-primary);
  background: var(--surface-secondary);
}

.btn-attach:disabled {
  opacity: 0.3;
  cursor: not-allowed;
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
