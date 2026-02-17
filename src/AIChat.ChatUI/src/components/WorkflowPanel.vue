<template>
  <div v-if="visible" class="workflow-panel-overlay" @click.self="$emit('close')">
    <div class="workflow-panel">
      <div class="panel-header">
        <h3>🔄 工作流管理</h3>
        <button class="close-btn" @click="$emit('close')">&times;</button>
      </div>

      <!-- Recording Controls -->
      <div class="recording-section">
        <div v-if="!recording" class="record-start">
          <button class="record-btn" @click="startRecording">
            ⏺ 开始录制
          </button>
          <span class="hint">录制鼠标点击和键盘操作</span>
        </div>
        <div v-else class="record-active">
          <div class="recording-indicator">
            <span class="pulse-dot"></span>
            录制中... ({{ recordingSteps }} 步)
          </div>
          <div class="record-stop-controls">
            <input v-model="recordingName" type="text" class="name-input" placeholder="输入工作流名称..."
              @keydown.enter="stopRecording" />
            <button class="stop-btn" @click="stopRecording" :disabled="!recordingName.trim()">
              ⏹ 保存
            </button>
          </div>
        </div>
      </div>

      <!-- Playing Status -->
      <div v-if="playing" class="playing-section">
        <div class="playing-indicator">
          ▶ 回放中 ({{ playProgress }}/{{ playTotal }})
        </div>
        <button class="cancel-play-btn" @click="cancelPlay">取消回放</button>
        <div v-if="playError" class="play-error">{{ playError }}</div>
      </div>

      <div v-if="previewLoading" class="preview-section preview-loading">
        正在加载步骤预览...
      </div>

      <div v-else-if="preview" class="preview-section">
        <div class="preview-header">
          <div class="preview-title">预览并确认执行：{{ preview.name }}</div>
          <div class="preview-meta">共 {{ preview.stepCount }} 步<span v-if="preview.truncated">（当前显示前 {{
            preview.shownStepCount }} 步）</span></div>
          <div class="preview-warning">⚠ 执行时将最小化窗口并模拟鼠标/键盘输入，请先保存当前工作内容。</div>
        </div>
        <div class="preview-steps">
          <div v-for="step in preview.steps" :key="step.index" class="preview-step-row">
            <span class="preview-step-index">{{ step.index }}.</span>
            <span class="preview-step-summary">{{ step.summary }}</span>
            <span class="preview-step-delay">+{{ step.delayMs }}ms</span>
          </div>
        </div>
        <div class="preview-actions">
          <button class="action-btn" @click="cancelPreview">取消</button>
          <button class="action-btn play" :disabled="playing || recording" @click="confirmPlay">确认执行</button>
        </div>
      </div>

      <!-- Workflow List -->
      <div class="workflow-list">
        <div v-if="loading" class="loading">加载中...</div>
        <div v-else-if="workflows.length === 0" class="empty">
          暂无保存的工作流。点击"开始录制"创建第一个！
        </div>
        <div v-else>
          <div v-for="wf in workflows" :key="wf.id" class="workflow-item">
            <div class="wf-info">
              <div class="wf-name-row">
                <template v-if="editingId === wf.id">
                  <input v-model="editingName" type="text" class="rename-input" @keydown.enter="saveRename(wf.id)"
                    @keydown.escape="cancelRename" ref="renameInput" />
                  <button class="icon-btn" @click="saveRename(wf.id)" title="保存">✓</button>
                  <button class="icon-btn" @click="cancelRename" title="取消">✗</button>
                </template>
                <template v-else>
                  <span class="wf-name">{{ wf.name }}</span>
                  <button class="icon-btn" @click="startRename(wf)" title="重命名">✏️</button>
                </template>
              </div>
              <div class="wf-meta">
                {{ wf.stepCount }} 步 · 运行 {{ wf.runCount }} 次
                <span v-if="wf.lastRunAt"> · 最后运行: {{ formatDate(wf.lastRunAt) }}</span>
              </div>
            </div>
            <div class="wf-actions">
              <button class="action-btn play" @click="requestPreview(wf.id)" :disabled="playing || recording"
                title="运行">
                ▶
              </button>
              <button class="action-btn delete" @click="confirmDelete(wf)" title="删除">
                🗑
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import type { WorkflowSummary, WorkflowPreview } from '@/types'

const props = defineProps<{
  visible: boolean
  workflows: WorkflowSummary[]
  loading: boolean
  recording: boolean
  recordingSteps: number
  playing: boolean
  playProgress: number
  playTotal: number
  playError: string
  preview: WorkflowPreview | null
  previewLoading: boolean
}>()

const emit = defineEmits<{
  close: []
  startRecording: []
  stopRecording: [name: string, description: string]
  requestPreview: [id: string]
  confirmPlay: [id: string]
  cancelPreview: []
  cancelPlay: []
  delete: [id: string]
  rename: [id: string, name: string]
}>()

const recordingName = ref('')
const editingId = ref<string | null>(null)
const editingName = ref('')
const renameInput = ref<HTMLInputElement | null>(null)

function startRecording() {
  recordingName.value = ''
  emit('startRecording')
}

function stopRecording() {
  const name = recordingName.value.trim()
  if (!name) return
  emit('stopRecording', name, '')
  recordingName.value = ''
}

function cancelPlay() {
  emit('cancelPlay')
}

function requestPreview(id: string) {
  emit('requestPreview', id)
}

function confirmPlay() {
  if (!props.preview?.id) return
  emit('confirmPlay', props.preview.id)
}

function cancelPreview() {
  emit('cancelPreview')
}

function startRename(wf: WorkflowSummary) {
  editingId.value = wf.id
  editingName.value = wf.name
  nextTick(() => {
    (renameInput.value as any)?.focus?.()
  })
}

function saveRename(id: string) {
  const name = editingName.value.trim()
  if (!name) return
  emit('rename', id, name)
  editingId.value = null
}

function cancelRename() {
  editingId.value = null
}

function confirmDelete(wf: WorkflowSummary) {
  if (confirm(`确定删除工作流"${wf.name}"？此操作不可撤销。`)) {
    emit('delete', wf.id)
  }
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return ''
  const d = new Date(dateStr)
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

// Reset recording name when recording stops
watch(() => props.recording, (val) => {
  if (!val) recordingName.value = ''
})
</script>

<style scoped>
/* ─── Overlay ──────────────────────────── */
.workflow-panel-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  z-index: 100;
  display: flex;
  justify-content: flex-end;
}

/* ─── Panel ──────────────────────────── */
.workflow-panel {
  width: 100%;
  max-width: 400px;
  height: 100%;
  background: var(--surface-primary);
  border-left: 1px solid var(--border-primary);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

/* ─── Header ──────────────────────────── */
.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-primary);
  flex-shrink: 0;
}

.panel-header h3 {
  margin: 0;
  font-size: var(--font-size-base);
  font-weight: var(--font-weight-semibold);
  color: var(--text-primary);
}

.close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  background: transparent;
  border: none;
  color: var(--text-secondary);
  font-size: 20px;
  cursor: pointer;
  transition: all var(--duration-fast) var(--easing-default);
}

.close-btn:hover {
  background: var(--surface-secondary);
  color: var(--text-primary);
}

/* ─── Recording Section ──────────────────────────── */
.recording-section {
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-primary);
  flex-shrink: 0;
}

.record-start {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.record-btn {
  background: var(--color-red-500);
  color: var(--color-white);
  border: none;
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  transition: background var(--duration-fast) var(--easing-default);
}

.record-btn:hover {
  background: var(--color-red-700);
}

.hint {
  color: var(--text-tertiary);
  font-size: var(--font-size-xs);
}

.record-active {
  display: flex;
  flex-direction: column;
  gap: var(--space-2-5);
}

.recording-indicator {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-red-500);
  font-weight: var(--font-weight-medium);
  font-size: var(--font-size-sm);
}

.pulse-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-full);
  background: var(--color-red-500);
  animation: pulse 1.2s infinite;
}

@keyframes pulse {

  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }

  50% {
    opacity: 0.5;
    transform: scale(0.8);
  }
}

.record-stop-controls {
  display: flex;
  gap: var(--space-2);
}

.name-input,
.rename-input {
  flex: 1;
  padding: var(--space-2) var(--space-2-5);
  border: 1px solid var(--input-border);
  border-radius: var(--input-radius);
  background: var(--input-bg);
  color: var(--text-primary);
  font-size: var(--font-size-sm);
  font-family: var(--font-family-body);
  outline: none;
  transition: border-color var(--duration-fast) var(--easing-default);
  box-sizing: border-box;
}

.name-input:focus,
.rename-input:focus {
  border-color: var(--input-border-focus);
  box-shadow: var(--input-ring);
}

.name-input::placeholder,
.rename-input::placeholder {
  color: var(--text-muted);
}

.stop-btn {
  background: var(--color-amber-500);
  color: var(--text-inverse);
  border: none;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-lg);
  cursor: pointer;
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  transition: background var(--duration-fast) var(--easing-default);
}

.stop-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.stop-btn:not(:disabled):hover {
  background: var(--color-amber-700);
}

/* ─── Playing Section ──────────────────────────── */
.playing-section {
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-primary);
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-shrink: 0;
  flex-wrap: wrap;
}

.playing-indicator {
  color: var(--color-emerald-500);
  font-weight: var(--font-weight-medium);
  font-size: var(--font-size-sm);
  flex: 1;
}

.cancel-play-btn {
  padding: var(--space-1) var(--space-3);
  border-radius: var(--radius-md);
  border: 1px solid var(--border-primary);
  background: transparent;
  color: var(--text-secondary);
  font-size: var(--font-size-xs);
  cursor: pointer;
  transition: all var(--duration-fast) var(--easing-default);
}

.cancel-play-btn:hover {
  background: var(--surface-secondary);
  color: var(--text-primary);
}

.play-error {
  color: var(--error-text);
  font-size: var(--font-size-xs);
  width: 100%;
}

/* ─── Preview Section ──────────────────────────── */
.preview-section {
  border-bottom: 1px solid var(--border-primary);
  padding: var(--space-3) var(--space-4);
  flex-shrink: 0;
}

.preview-loading {
  color: var(--text-tertiary);
  font-size: var(--font-size-sm);
}

.preview-header {
  margin-bottom: var(--space-2);
}

.preview-title {
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--text-primary);
}

.preview-meta {
  margin-top: var(--space-0-5);
  font-size: var(--font-size-xs);
  color: var(--text-tertiary);
}

.preview-warning {
  margin-top: var(--space-1-5);
  font-size: var(--font-size-xs);
  color: var(--warning-text);
  background: var(--warning-bg);
  padding: var(--space-2);
  border-radius: var(--radius-md);
  line-height: var(--line-height-normal);
}

.preview-steps {
  max-height: 180px;
  overflow-y: auto;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-lg);
  padding: var(--space-1-5) var(--space-2);
  background: var(--surface-tertiary);
}

.preview-step-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--font-size-xs);
  padding: var(--space-1) 0;
}

.preview-step-index {
  color: var(--text-tertiary);
  min-width: 24px;
}

.preview-step-summary {
  flex: 1;
  color: var(--text-primary);
}

.preview-step-delay {
  color: var(--text-muted);
  white-space: nowrap;
  font-family: var(--font-family-mono);
}

.preview-actions {
  margin-top: var(--space-2-5);
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

/* ─── Workflow List ──────────────────────────── */
.workflow-list {
  flex: 1;
  overflow-y: auto;
  padding: var(--space-2) 0;
}

.loading,
.empty {
  padding: var(--space-8) var(--space-4);
  text-align: center;
  color: var(--text-tertiary);
  font-size: var(--font-size-sm);
}

.workflow-item {
  display: flex;
  align-items: center;
  padding: var(--space-2-5) var(--space-4);
  gap: var(--space-3);
  transition: background var(--duration-fast) var(--easing-default);
}

.workflow-item:hover {
  background: var(--surface-secondary);
}

.wf-info {
  flex: 1;
  min-width: 0;
}

.wf-name-row {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
}

.wf-name {
  font-size: var(--font-size-sm);
  color: var(--text-primary);
  font-weight: var(--font-weight-medium);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wf-meta {
  font-size: var(--font-size-xs);
  color: var(--text-tertiary);
  margin-top: var(--space-0-5);
}

.icon-btn {
  background: none;
  border: none;
  cursor: pointer;
  padding: var(--space-0-5) var(--space-1);
  font-size: var(--font-size-sm);
  color: var(--text-muted);
  line-height: 1;
  transition: color var(--duration-fast) var(--easing-default);
}

.icon-btn:hover {
  color: var(--text-primary);
}

.wf-actions {
  display: flex;
  gap: var(--space-1-5);
}

.action-btn {
  background: transparent;
  border: 1px solid var(--border-primary);
  border-radius: var(--radius-md);
  padding: var(--space-1) var(--space-2-5);
  cursor: pointer;
  font-size: var(--font-size-sm);
  color: var(--text-secondary);
  transition: all var(--duration-fast) var(--easing-default);
}

.action-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.action-btn.play:not(:disabled):hover {
  background: var(--success-bg);
  border-color: var(--color-emerald-500);
  color: var(--success-text);
}

.action-btn.delete:hover {
  background: var(--error-bg);
  border-color: var(--color-red-500);
  color: var(--error-text);
}
</style>
