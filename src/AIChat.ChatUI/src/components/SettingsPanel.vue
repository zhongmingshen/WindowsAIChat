<template>
    <Transition name="panel-slide">
        <div v-if="visible" class="settings-overlay" @click.self="$emit('close')">
            <div class="settings-panel">
                <div class="panel-header">
                    <h2 class="panel-title">设置</h2>
                    <button class="panel-close" @click="$emit('close')">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            stroke-width="2">
                            <path d="M18 6L6 18M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div class="panel-body">
                    <!-- AI Provider -->
                    <section class="settings-section">
                        <h3 class="section-title">AI 模型</h3>

                        <div class="field">
                            <label class="field-label">模型提供商</label>
                            <select v-model="localConfig.providerName" class="field-input" @change="onProviderChange">
                                <option v-for="name in providerOptions" :key="name" :value="name">{{ name }}</option>
                            </select>
                        </div>

                        <div class="field">
                            <label class="field-label">API 地址</label>
                            <input v-model="localConfig.apiBase" type="text" class="field-input"
                                placeholder="https://api.deepseek.com" />
                        </div>

                        <div class="field">
                            <label class="field-label">API Key</label>
                            <input v-model="localConfig.apiKey" type="password" class="field-input"
                                placeholder="sk-..." />
                        </div>

                        <div class="field">
                            <label class="field-label">模型名称</label>
                            <select v-if="modelOptions.length > 0" v-model="localConfig.model" class="field-input">
                                <option v-for="m in modelOptions" :key="m" :value="m">{{ m }}</option>
                            </select>
                            <input v-else v-model="localConfig.model" type="text" class="field-input"
                                placeholder="请输入模型名" />
                        </div>

                        <div class="field">
                            <label class="field-label">Temperature</label>
                            <div class="field-row">
                                <input v-model.number="localConfig.temperature" type="range" min="0" max="2" step="0.1"
                                    class="field-range" />
                                <span class="field-value">{{ localConfig.temperature?.toFixed(1) ?? '0.7' }}</span>
                            </div>
                        </div>

                        <div class="field">
                            <label class="field-label">最大工具调用轮数</label>
                            <input v-model.number="localConfig.maxToolCallRounds" type="number" min="1" max="100"
                                class="field-input" />
                        </div>

                        <div class="field">
                            <label class="field-label">系统提示词覆盖（可选）</label>
                            <textarea v-model="localConfig.systemPromptOverride" class="field-textarea"
                                placeholder="留空则使用默认系统提示词"></textarea>
                        </div>
                    </section>

                    <!-- Vision Provider -->
                    <section class="settings-section">
                        <h3 class="section-title">视觉模型</h3>

                        <div class="field">
                            <label class="field-label">视觉提供商</label>
                            <select v-model="localConfig.visionProviderName" class="field-input"
                                @change="onVisionProviderChange">
                                <option v-for="name in visionProviderOptions" :key="name" :value="name">{{ name }}
                                </option>
                            </select>
                        </div>

                        <div class="field">
                            <label class="field-label">视觉 API 地址</label>
                            <input v-model="localConfig.visionApiBase" type="text" class="field-input"
                                placeholder="https://open.bigmodel.cn/api/paas/v4" />
                        </div>

                        <div class="field">
                            <label class="field-label">视觉 API Path</label>
                            <input v-model="localConfig.visionApiPath" type="text" class="field-input"
                                placeholder="/chat/completions 或 /v1/chat/completions" />
                        </div>

                        <div class="field">
                            <label class="field-label">视觉 API Key</label>
                            <input v-model="localConfig.visionApiKey" type="password" class="field-input"
                                placeholder="sk-..." />
                        </div>

                        <div class="field">
                            <label class="field-label">视觉模型名称</label>
                            <select v-if="visionModelOptions.length > 0" v-model="localConfig.visionModel"
                                class="field-input">
                                <option v-for="m in visionModelOptions" :key="m" :value="m">{{ m }}</option>
                            </select>
                            <input v-else v-model="localConfig.visionModel" type="text" class="field-input"
                                placeholder="请输入视觉模型名" />
                        </div>
                    </section>

                    <!-- Appearance -->
                    <section class="settings-section">
                        <h3 class="section-title">外观</h3>

                        <div class="field">
                            <label class="field-label">主题</label>
                            <div class="theme-toggle">
                                <button :class="['theme-btn', { active: localConfig.theme === 'system' }]"
                                    @click="setTheme('system')">
                                    ◐ 跟随系统
                                </button>
                                <button :class="['theme-btn', { active: localConfig.theme === 'light' }]"
                                    @click="setTheme('light')">
                                    ☀ 浅色
                                </button>
                                <button :class="['theme-btn', { active: localConfig.theme === 'dark' }]"
                                    @click="setTheme('dark')">
                                    ☾ 深色
                                </button>
                            </div>
                        </div>

                        <div class="field">
                            <label class="field-label">侧边栏宽度</label>
                            <input v-model.number="localConfig.sidebarWidth" type="number" min="280" max="800"
                                class="field-input" />
                        </div>

                        <div class="field checkbox-field">
                            <label class="checkbox-label">
                                <input v-model="localConfig.startWithWindows" type="checkbox" />
                                开机启动（配置项）
                            </label>
                        </div>

                        <div class="field checkbox-field">
                            <label class="checkbox-label">
                                <input v-model="localConfig.startMinimized" type="checkbox" />
                                启动时最小化（配置项）
                            </label>
                        </div>
                    </section>

                    <section class="settings-section">
                        <h3 class="section-title">搜索</h3>
                        <div class="field">
                            <label class="field-label">SearXNG 地址</label>
                            <input v-model="localConfig.searxngUrl" type="text" class="field-input"
                                placeholder="http://localhost:10280" />
                        </div>
                        <div class="field checkbox-field">
                            <label class="checkbox-label">
                                <input v-model="localConfig.searxngAutoStartDocker" type="checkbox" />
                                自动启动 Docker（配置项）
                            </label>
                        </div>
                    </section>

                    <!-- Hotkeys -->
                    <HotkeySettingsPanel :settings="hotkeySettingsLocal" @update="onHotkeySettingsUpdate" />

                    <!-- Privacy Mode (TASK-0303) -->
                    <section class="settings-section">
                        <h3 class="section-title">🔒 隐私模式</h3>
                        <div class="field checkbox-field">
                            <label class="checkbox-label">
                                <input v-model="privacyEnabled" type="checkbox" />
                                启用隐私模式
                            </label>
                            <p class="field-hint">开启后，截图、剪贴板、文件读写等敏感操作将强制确认</p>
                        </div>
                    </section>

                    <!-- About -->
                    <section class="settings-section">
                        <h3 class="section-title">关于</h3>
                        <p class="about-text">
                            AIChat — 带 MCP 工具调用的 AI 聊天侧边栏
                        </p>
                        <p class="about-version">v1.0.0</p>
                    </section>
                </div>

                <div class="panel-footer">
                    <button class="btn-save" @click="save">保存</button>
                </div>
            </div>
        </div>
    </Transition>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import type { AppConfig } from '@/types'
import type { HotkeySettings } from '@/types'
import HotkeySettingsPanel from './HotkeySettings.vue'
import modelPresets from '@/config/model-presets.json'

type ProviderPreset = {
    name: string
    baseUrl: string
    models: string[]
}

type VisionPreset = {
    name: string
    baseUrl: string
    apiPath: string
    models: string[]
}

const providerPresets: ProviderPreset[] = modelPresets.providerPresets
const visionPresets: VisionPreset[] = modelPresets.visionPresets

const props = defineProps<{
    visible: boolean
    config: AppConfig
}>()

const emit = defineEmits<{
    close: []
    save: [config: AppConfig]
    'theme-preview': [theme: AppConfig['theme']]
}>()

const localConfig = reactive<AppConfig>({
    apiBase: '',
    apiKey: '',
    model: '',
    temperature: 0.7,
    maxToolCallRounds: 40,
    systemPromptOverride: null,
    theme: 'dark',
    mode: 'appbar',
    providerName: '',
    visionProviderName: 'GLM Vision',
    visionApiBase: 'https://open.bigmodel.cn/api/paas/v4',
    visionApiKey: '',
    visionModel: 'glm-4.5v',
    visionApiPath: '/chat/completions',
    sidebarWidth: 400,
    startWithWindows: false,
    startMinimized: false,
    searxngUrl: 'http://localhost:10280',
    searxngAutoStartDocker: true
})

const hotkeySettingsLocal = ref<HotkeySettings>({
    enabled: true,
    bindings: [
        { action: 'activate', modifiers: 'Ctrl+Shift', key: 'Space' },
        { action: 'translate', modifiers: 'Ctrl+Shift', key: 'T' },
        { action: 'explain', modifiers: 'Ctrl+Shift', key: 'X' },
        { action: 'screenshot', modifiers: 'Ctrl+Shift', key: 'S' },
    ]
})

// Privacy mode state (TASK-0303)
const privacyEnabled = ref(false)

function onHotkeySettingsUpdate(settings: HotkeySettings) {
    hotkeySettingsLocal.value = settings
    localConfig.hotkeySettings = settings
}

const selectedProviderPreset = computed(() =>
    providerPresets.find((p) => p.name === (localConfig.providerName || '').trim())
)

const providerOptions = computed(() => {
    const names = providerPresets.map((p) => p.name)
    const current = (localConfig.providerName || '').trim()
    if (current && !names.includes(current)) {
        names.unshift(current)
    }
    return names
})

const modelOptions = computed(() => selectedProviderPreset.value?.models ?? [])

const selectedVisionPreset = computed(() =>
    visionPresets.find((p) => p.name === (localConfig.visionProviderName || '').trim())
)

const visionProviderOptions = computed(() => {
    const names = visionPresets.map((p) => p.name)
    const current = (localConfig.visionProviderName || '').trim()
    if (current && !names.includes(current)) {
        names.unshift(current)
    }
    return names
})

const visionModelOptions = computed(() => selectedVisionPreset.value?.models ?? [])

function setTheme(theme: AppConfig['theme']) {
    localConfig.theme = theme
    emit('theme-preview', theme)
}

function onProviderChange() {
    const preset = selectedProviderPreset.value
    if (!preset) return
    localConfig.apiBase = preset.baseUrl
    if (!localConfig.model || !preset.models.includes(localConfig.model)) {
        localConfig.model = preset.models[0] ?? ''
    }
}

function onVisionProviderChange() {
    const preset = selectedVisionPreset.value
    if (!preset) return
    localConfig.visionApiBase = preset.baseUrl
    localConfig.visionApiPath = preset.apiPath
    if (!localConfig.visionModel || !preset.models.includes(localConfig.visionModel)) {
        localConfig.visionModel = preset.models[0] ?? ''
    }
}

watch(
    () => props.visible,
    (v) => {
        if (v) {
            Object.assign(localConfig, props.config)
            if (props.config.hotkeySettings) {
                hotkeySettingsLocal.value = {
                    enabled: props.config.hotkeySettings.enabled,
                    bindings: props.config.hotkeySettings.bindings.map(b => ({ ...b })),
                }
            }
            privacyEnabled.value = props.config.privacyMode?.enabled ?? false
        }
    }
)

watch(
    () => props.config,
    (v) => {
        if (!props.visible) return
        Object.assign(localConfig, v)
        if (v.hotkeySettings) {
            hotkeySettingsLocal.value = {
                enabled: v.hotkeySettings.enabled,
                bindings: v.hotkeySettings.bindings.map(b => ({ ...b })),
            }
        }
        privacyEnabled.value = v.privacyMode?.enabled ?? false
    },
    { deep: true }
)

function save() {
    emit('save', {
        ...localConfig,
        privacyMode: { enabled: privacyEnabled.value },
    })
    emit('close')
}
</script>

<style scoped>
.settings-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.4);
    z-index: 100;
    display: flex;
    justify-content: flex-end;
}

.settings-panel {
    width: 100%;
    max-width: 360px;
    height: 100%;
    background: var(--surface-primary);
    border-left: 1px solid var(--border-primary);
    display: flex;
    flex-direction: column;
    overflow: hidden;
}

.panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-3) var(--space-4);
    border-bottom: 1px solid var(--border-primary);
    flex-shrink: 0;
}

.panel-title {
    font-size: var(--font-size-base);
    font-weight: var(--font-weight-semibold);
    color: var(--text-primary);
    margin: 0;
}

.panel-close {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    border-radius: var(--radius-sm);
    border: none;
    background: transparent;
    color: var(--text-secondary);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
}

.panel-close:hover {
    background: var(--surface-secondary);
    color: var(--text-primary);
}

.panel-body {
    flex: 1;
    overflow-y: auto;
    padding: var(--space-4);
}

.settings-section {
    margin-bottom: var(--space-6);
}

.settings-section:last-child {
    margin-bottom: 0;
}

.section-title {
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    color: var(--text-tertiary);
    text-transform: uppercase;
    letter-spacing: 0.08em;
    margin: 0 0 var(--space-3) 0;
}

.field {
    margin-bottom: var(--space-3);
}

.field:last-child {
    margin-bottom: 0;
}

.field-label {
    display: block;
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
    margin-bottom: var(--space-1);
}

.field-input {
    width: 100%;
    padding: var(--space-2) var(--space-2-5);
    background: var(--input-bg);
    border: 1px solid var(--input-border);
    border-radius: var(--input-radius);
    color: var(--text-primary);
    font-family: var(--font-sans);
    font-size: var(--font-size-sm);
    outline: none;
    transition: border-color var(--duration-fast) var(--easing-default);
    box-sizing: border-box;
}

.field-input:focus {
    border-color: var(--input-border-focus);
    box-shadow: var(--input-ring);
}

.field-input::placeholder {
    color: var(--text-placeholder);
}

.field-textarea {
    width: 100%;
    min-height: 84px;
    resize: vertical;
    padding: var(--space-2) var(--space-2-5);
    background: var(--input-bg);
    border: 1px solid var(--input-border);
    border-radius: var(--input-radius);
    color: var(--text-primary);
    font-family: var(--font-family-body);
    font-size: var(--font-size-sm);
    outline: none;
    transition: border-color var(--duration-fast) var(--easing-default);
    box-sizing: border-box;
}

.field-textarea:focus {
    border-color: var(--input-border-focus);
    box-shadow: var(--input-ring);
}

.checkbox-field {
    margin-bottom: var(--space-2);
}

.checkbox-label {
    display: flex;
    gap: var(--space-2);
    align-items: center;
    color: var(--text-secondary);
    font-size: var(--font-size-sm);
}

.field-hint {
    margin-top: 4px;
    font-size: var(--font-size-xs);
    color: var(--text-muted, #6b7280);
    line-height: 1.4;
}

.field-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
}

.field-range {
    flex: 1;
    accent-color: var(--accent-primary);
}

.field-value {
    font-family: var(--font-mono);
    font-size: var(--font-size-xs);
    color: var(--text-secondary);
    min-width: 28px;
    text-align: right;
}

.theme-toggle {
    display: flex;
    gap: var(--space-2);
}

.theme-btn {
    flex: 1;
    padding: var(--space-2);
    border-radius: var(--radius-md);
    border: 1px solid var(--border-primary);
    background: transparent;
    color: var(--text-secondary);
    font-size: var(--font-size-sm);
    cursor: pointer;
    transition: all var(--duration-fast) var(--easing-default);
}

.theme-btn.active {
    border-color: var(--accent-primary);
    background: var(--surface-secondary);
    color: var(--text-primary);
}

.theme-btn:hover:not(.active) {
    border-color: var(--border-secondary);
}

.about-text {
    font-size: var(--font-size-sm);
    color: var(--text-secondary);
    margin: 0 0 var(--space-1) 0;
}

.about-version {
    font-size: var(--font-size-xs);
    color: var(--text-tertiary);
    font-family: var(--font-mono);
    margin: 0;
}

.panel-footer {
    padding: var(--space-3) var(--space-4);
    border-top: 1px solid var(--border-primary);
    flex-shrink: 0;
}

.btn-save {
    width: 100%;
    padding: var(--space-2) var(--space-4);
    border-radius: var(--radius-md);
    border: none;
    background: var(--btn-primary-bg);
    color: var(--btn-primary-text);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    cursor: pointer;
    transition: background var(--duration-fast) var(--easing-default);
}

.btn-save:hover {
    background: var(--btn-primary-hover-bg);
}

/* Panel slide transition */
.panel-slide-enter-active,
.panel-slide-leave-active {
    transition: opacity var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-active .settings-panel,
.panel-slide-leave-active .settings-panel {
    transition: transform var(--duration-normal) var(--easing-default);
}

.panel-slide-enter-from,
.panel-slide-leave-to {
    opacity: 0;
}

.panel-slide-enter-from .settings-panel,
.panel-slide-leave-to .settings-panel {
    transform: translateX(100%);
}
</style>
