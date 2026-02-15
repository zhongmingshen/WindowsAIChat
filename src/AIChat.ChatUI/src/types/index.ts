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
}
