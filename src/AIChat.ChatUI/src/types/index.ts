export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  content?: string;
  reasoningContent?: string;
  toolCalls?: ToolCallInfo[];
  toolCallId?: string;
  images?: ImageAttachment[];
  timestamp: string;
}

export interface ImageAttachment {
  data: string; // base64 data (without data: prefix)
  mimeType: string; // e.g. "image/png", "image/jpeg"
}

export interface ToolCallInfo {
  id: string;
  name: string;
  arguments: string;
  result?: string;
  stageConclusion?: string;
  isError: boolean;
  status: "pending" | "running" | "success" | "error";
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}

export interface BridgeMessage {
  type: string;
  payload?: any;
}

export interface AppConfig {
  theme: "light" | "dark" | "system";
  mode: "appbar" | "floating";
  providerName: string;
  apiBase?: string;
  apiKey?: string;
  model?: string;
  visionProviderName?: string;
  visionApiBase?: string;
  visionApiKey?: string;
  visionModel?: string;
  visionApiPath?: string;
  temperature?: number;
  maxToolCallRounds?: number;
  systemPromptOverride?: string | null;
  sidebarWidth?: number;
  startWithWindows?: boolean;
  startMinimized?: boolean;
  searxngUrl?: string;
  searxngAutoStartDocker?: boolean;
  hotkeySettings?: HotkeySettings;
  privacyMode?: Partial<PrivacyModeStatus>;
  settingsJson?: string;
  mcpServersJson?: string;
}

export type McpServerStatus =
  | "Idle"
  | "Starting"
  | "Running"
  | "Stopped"
  | "Error"
  | "Disabled";

export interface McpServerSummary {
  name: string;
  description: string;
  status: McpServerStatus;
  toolCount: number;
  toolNames: string[];
  enabled: boolean;
}

export interface ToolConfirmRequest {
  id: string;
  name: string;
  args: string;
  riskLevel: "destructive" | "system" | "safe";
  impactPreview?: {
    description?: string;
    items?: Array<{
      name?: string;
      path?: string;
      size?: string;
      modified?: string;
    }>;
  };
}

// ─── Hotkey Types ─────────────────────────────────

export interface HotkeyBinding {
  action: string;
  modifiers: string;
  key: string;
}

export interface HotkeySettings {
  enabled: boolean;
  bindings: HotkeyBinding[];
}

export interface HotkeyTriggeredPayload {
  action: "activate" | "translate" | "explain" | "screenshot";
  selectedText?: string | null;
  screenshot?: string | null;
}

// ─── Clipboard Types (TASK-0103) ──────────────────

export interface ClipboardEntry {
  id: number;
  content: string;
  contentType: "text" | "image" | "file" | "html";
  preview: string | null;
  byteSize: number;
  pinned: boolean;
  sourceApp: string | null;
  createdAt: string;
}

// ─── Operation Log Types (TASK-0103) ──────────────

export interface OperationLog {
  id: number;
  toolName: string;
  mcpServer: string;
  parameters: string | null;
  resultSummary: string | null;
  riskLevel: "safe" | "system" | "destructive";
  status: "success" | "failed" | "rejected" | "timeout";
  durationMs: number | null;
  conversationId: string | null;
  createdAt: string;
}

export interface LogStats {
  todayCount: number;
  weekCount: number;
  riskDistribution: {
    safe: number;
    system: number;
    destructive: number;
  };
}

// ─── User Preference Types (TASK-0103) ────────────

export interface UserPreference {
  id: number;
  key: string;
  value: string;
  source: "learned" | "explicit";
  confidence: number;
  usageCount: number;
  createdAt: string;
  updatedAt: string;
}

// ─── Background Task Types (TASK-0103) ────────────

export interface BackgroundTask {
  id: string;
  description: string;
  status: "pending" | "running" | "completed" | "failed";
  progress: number; // 0-100
  startedAt: string | null;
  completedAt: string | null;
  result: string | null;
}

// ─── Privacy Mode Types (TASK-0303) ────────────

export interface PrivacyModeStatus {
  enabled: boolean;
  requirePassword: boolean;
  alwaysConfirmTools: string[];
}

// ─── Workflow Types (TASK-0401) ────────────

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  stepCount: number;
  createdAt: string;
  lastRunAt: string | null;
  runCount: number;
}

export interface WorkflowRecordingStatus {
  recording: boolean;
  steps: number;
}

export interface WorkflowPlayStatus {
  playing: boolean;
  progress?: number;
  total?: number;
  error?: string;
}

export interface WorkflowPreviewStep {
  index: number;
  type: string;
  delayMs: number;
  summary: string;
}

export interface WorkflowPreview {
  id: string;
  name: string;
  description: string;
  stepCount: number;
  shownStepCount: number;
  truncated: boolean;
  steps: WorkflowPreviewStep[];
}
