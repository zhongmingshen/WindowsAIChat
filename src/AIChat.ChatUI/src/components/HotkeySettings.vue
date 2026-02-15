<template>
    <section class="settings-section">
        <h3 class="section-title">全局快捷键</h3>

        <div class="field checkbox-field">
            <label class="checkbox-label">
                <input v-model="localEnabled" type="checkbox" @change="onEnabledChange" />
                启用全局快捷键
            </label>
        </div>

        <div v-if="localEnabled" class="hotkey-list">
            <div v-for="(binding, index) in localBindings" :key="index" class="hotkey-row"
                :class="{ 'hotkey-conflict': hasConflict(index) }">
                <div class="hotkey-action">
                    <span class="action-icon">{{ actionIcons[binding.action] || '⌨' }}</span>
                    <span class="action-label">{{ actionLabels[binding.action] || binding.action }}</span>
                </div>
                <div class="hotkey-combo">
                    <select v-model="binding.modifiers" class="modifier-select" @change="emitUpdate">
                        <option value="Ctrl+Shift">Ctrl+Shift</option>
                        <option value="Ctrl+Alt">Ctrl+Alt</option>
                        <option value="Alt+Shift">Alt+Shift</option>
                        <option value="Ctrl+Alt+Shift">Ctrl+Alt+Shift</option>
                        <option value="Win+Shift">Win+Shift</option>
                        <option value="Win+Alt">Win+Alt</option>
                    </select>
                    <span class="key-separator">+</span>
                    <input v-model="binding.key" type="text" class="key-input"
                        :class="{ recording: recordingIndex === index }" maxlength="12" placeholder="按键"
                        @keydown.prevent="captureKey($event, index)" @focus="recordingIndex = index"
                        @blur="recordingIndex = -1" @change="emitUpdate" />
                    <button v-if="recordingIndex !== index" class="record-btn" @click="startRecording(index)"
                        title="录制按键">录制</button>
                    <span v-else class="recording-hint">按下按键...</span>
                </div>
            </div>
        </div>

        <div v-if="localEnabled && conflictMessages.length > 0" class="hotkey-conflicts">
            <p v-for="(msg, i) in conflictMessages" :key="i" class="conflict-msg">⚠ {{ msg }}</p>
        </div>

        <div v-if="localEnabled" class="hotkey-footer">
            <button class="reset-btn" @click="resetDefaults">恢复默认</button>
        </div>

        <p v-if="localEnabled" class="hotkey-hint">
            点击"录制"按钮或聚焦按键输入框后按下想要的按键来设置。修改后需保存设置生效。
        </p>
    </section>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import type { HotkeyBinding, HotkeySettings } from '@/types'

const props = defineProps<{
    settings: HotkeySettings
}>()

const emit = defineEmits<{
    update: [settings: HotkeySettings]
}>()

const defaultBindings: HotkeyBinding[] = [
    { action: 'activate', modifiers: 'Ctrl+Shift', key: 'Space' },
    { action: 'translate', modifiers: 'Ctrl+Shift', key: 'T' },
    { action: 'explain', modifiers: 'Ctrl+Shift', key: 'X' },
    { action: 'screenshot', modifiers: 'Ctrl+Shift', key: 'S' },
]

const actionLabels: Record<string, string> = {
    activate: '唤醒/聚焦窗口',
    translate: '翻译选中文本',
    explain: '解释选中代码',
    screenshot: '截图分析',
}

const actionIcons: Record<string, string> = {
    activate: '🔔',
    translate: '🌐',
    explain: '💡',
    screenshot: '📸',
}

const localEnabled = ref(props.settings.enabled)
const localBindings = ref<HotkeyBinding[]>(
    props.settings.bindings.map(b => ({ ...b }))
)
const recordingIndex = ref(-1)

watch(
    () => props.settings,
    (newSettings) => {
        localEnabled.value = newSettings.enabled
        localBindings.value = newSettings.bindings.map(b => ({ ...b }))
    },
    { deep: true }
)

/** Check if a binding at given index conflicts with another binding */
function hasConflict(index: number): boolean {
    const binding = localBindings.value[index]
    return localBindings.value.some((b, i) =>
        i !== index && b.modifiers === binding.modifiers && b.key === binding.key
    )
}

/** Compute all conflict messages */
const conflictMessages = computed(() => {
    const messages: string[] = []
    const seen = new Map<string, string[]>()

    for (const b of localBindings.value) {
        const combo = `${b.modifiers}+${b.key}`
        const label = actionLabels[b.action] || b.action
        if (!seen.has(combo)) {
            seen.set(combo, [])
        }
        seen.get(combo)!.push(label)
    }

    for (const [combo, actions] of seen) {
        if (actions.length > 1) {
            messages.push(`${combo} 被多个操作使用: ${actions.join('、')}`)
        }
    }

    return messages
})

function onEnabledChange() {
    emitUpdate()
}

function startRecording(index: number) {
    recordingIndex.value = index
    // Focus the corresponding key input
    const inputs = document.querySelectorAll('.key-input')
    if (inputs[index]) {
        (inputs[index] as HTMLInputElement).focus()
    }
}

function captureKey(event: KeyboardEvent, index: number) {
    const key = event.key
    // Ignore modifier-only key presses
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(key)) return

    // Map common key names
    let mappedKey = key
    if (key === ' ') mappedKey = 'Space'
    else if (key.length === 1) mappedKey = key.toUpperCase()
    else if (key.startsWith('Arrow')) mappedKey = key.replace('Arrow', '')

    localBindings.value[index].key = mappedKey
    recordingIndex.value = -1
    emitUpdate()
}

function resetDefaults() {
    localBindings.value = defaultBindings.map(b => ({ ...b }))
    emitUpdate()
}

function emitUpdate() {
    emit('update', {
        enabled: localEnabled.value,
        bindings: localBindings.value.map(b => ({ ...b })),
    })
}
</script>

<style scoped>
.hotkey-list {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin-top: var(--space-2);
}

.hotkey-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-2-5);
    background: var(--surface-secondary);
    border-radius: var(--radius-md);
    border: 1px solid var(--border-primary);
}

.hotkey-action {
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
    min-width: 120px;
}

.action-icon {
    font-size: var(--font-size-base);
}

.action-label {
    font-size: var(--font-size-sm);
    color: var(--text-primary);
    white-space: nowrap;
}

.hotkey-combo {
    display: flex;
    align-items: center;
    gap: var(--space-1);
}

.modifier-select {
    padding: var(--space-1) var(--space-2);
    background: var(--input-bg);
    border: 1px solid var(--input-border);
    border-radius: var(--input-radius);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--font-size-xs);
    outline: none;
    cursor: pointer;
}

.modifier-select:focus {
    border-color: var(--input-border-focus);
    box-shadow: var(--input-ring);
}

.key-separator {
    color: var(--text-tertiary);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
}

.key-input {
    width: 64px;
    padding: var(--space-1) var(--space-2);
    background: var(--input-bg);
    border: 1px solid var(--input-border);
    border-radius: var(--input-radius);
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--font-size-xs);
    text-align: center;
    outline: none;
    cursor: pointer;
}

.key-input:focus {
    border-color: var(--accent-primary);
    box-shadow: var(--input-ring);
}

.key-input::placeholder {
    color: var(--text-placeholder);
}

.hotkey-hint {
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
    margin: var(--space-2) 0 0;
    line-height: 1.4;
}

/* ─── Conflict Warning ──────────────────── */

.hotkey-row.hotkey-conflict {
    border-color: var(--border-error);
}

.hotkey-conflicts {
    margin-top: var(--space-2);
}

.conflict-msg {
    font-size: var(--font-size-xs);
    color: var(--warning-text);
    margin: var(--space-1) 0;
    line-height: 1.4;
}

/* ─── Recording ──────────────────────────── */

.key-input.recording {
    border-color: var(--accent-primary, var(--interactive-primary));
    box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.2);
    animation: pulse-border 1.5s ease-in-out infinite;
}

@keyframes pulse-border {

    0%,
    100% {
        box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.2);
    }

    50% {
        box-shadow: 0 0 0 4px rgba(14, 165, 233, 0.1);
    }
}

.record-btn {
    padding: var(--space-0-5) var(--space-1-5);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-primary);
    background: transparent;
    color: var(--text-tertiary);
    font-size: 11px;
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
    white-space: nowrap;
}

.record-btn:hover {
    border-color: var(--accent-primary, var(--interactive-primary));
    color: var(--accent-primary, var(--interactive-primary));
}

.recording-hint {
    font-size: 11px;
    color: var(--accent-primary, var(--interactive-primary));
    white-space: nowrap;
    animation: blink 1s step-end infinite;
}

@keyframes blink {

    0%,
    100% {
        opacity: 1;
    }

    50% {
        opacity: 0.4;
    }
}

/* ─── Footer ──────────────────────────── */

.hotkey-footer {
    margin-top: var(--space-2);
    display: flex;
    justify-content: flex-start;
}

.reset-btn {
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border-primary);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-xs);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
}

.reset-btn:hover {
    border-color: var(--accent-primary, var(--interactive-primary));
    color: var(--accent-primary, var(--interactive-primary));
}
</style>
