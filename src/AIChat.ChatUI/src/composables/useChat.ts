import { ref, reactive, computed, onMounted, onUnmounted } from "vue";
import { useBridge } from "./useBridge";
import type {
  ChatMessage,
  ToolCallInfo,
  ToolConfirmRequest,
  AppConfig,
  ConversationSummary,
  HotkeyTriggeredPayload,
  HotkeySettings,
} from "@/types";

export function useChat() {
  const bridge = useBridge();

  const messages = ref<ChatMessage[]>([]);
  const isGenerating = ref(false);
  const generationStatusText = ref("");
  const currentStreamContent = ref("");
  const currentReasoningContent = ref("");
  const streamingAssistantId = ref("");
  const conversationSummaries = ref<ConversationSummary[]>([]);
  const selectedConversationId = ref("");
  const pendingConfirmation = ref<ToolConfirmRequest | null>(null);
  const config = reactive<AppConfig>({
    theme: "dark",
    mode: "appbar",
    providerName: "DeepSeek",
    visionProviderName: "GLM Vision",
    visionApiBase: "https://open.bigmodel.cn/api/paas/v4",
    visionApiKey: "",
    visionModel: "glm-4.5v",
    visionApiPath: "/chat/completions",
    maxToolCallRounds: 40,
    systemPromptOverride: null,
    sidebarWidth: 400,
    startWithWindows: false,
    startMinimized: false,
    searxngUrl: "http://localhost:10280",
    searxngAutoStartDocker: true,
    hotkeySettings: {
      enabled: true,
      bindings: [
        { action: "activate", modifiers: "Ctrl+Shift", key: "Space" },
        { action: "translate", modifiers: "Ctrl+Shift", key: "T" },
        { action: "explain", modifiers: "Ctrl+Shift", key: "X" },
        { action: "screenshot", modifiers: "Ctrl+Shift", key: "S" },
      ],
    },
    settingsJson: "",
    mcpServersJson: "",
  });

  // Track current streaming message and tool calls
  let currentAssistantId = "";
  const activeToolCalls = ref<Map<string, ToolCallInfo>>(new Map());
  let pendingChatDelta = "";
  let pendingReasoningDelta = "";
  let streamFlushTimer: number | null = null;

  const cleanups: (() => void)[] = [];

  const modelContextLimitMap: Record<string, number> = {
    "deepseek-chat": 128000,
    "deepseek-reasoner": 128000,
    "gpt-4o": 128000,
    "gpt-4o-mini": 128000,
    "gpt-4.1": 1000000,
    "gpt-5": 400000,
    "gpt-5-chat": 128000,
    "gpt-5.1": 400000,
    "gpt-5.2": 400000,
    "gpt-5.2-chat": 128000,
    o3: 200000,
    "o4-mini": 200000,
    "glm-4.5": 128000,
    "glm-4.5-air": 128000,
    "glm-4.6": 200000,
    "glm-4.7": 200000,
    "glm-5": 200000,
    "qwen3-max": 262000,
    "qwen-plus": 1000000,
    "qwen-flash": 1000000,
    "qwen-max": 33000,
  };

  function estimateTokens(text?: string): number {
    if (!text) return 0;
    const cleaned = text.trim();
    if (!cleaned) return 0;

    // Better estimation: CJK chars ≈ 1.5 tokens each, ASCII ≈ 4 chars per token
    let cjk = 0;
    let other = 0;
    for (const ch of cleaned) {
      const code = ch.codePointAt(0) ?? 0;
      if (
        (code >= 0x2e80 && code <= 0x9fff) ||
        (code >= 0xac00 && code <= 0xd7af) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xff00 && code <= 0xffef)
      ) {
        cjk++;
      } else {
        other++;
      }
    }
    return Math.max(1, Math.ceil(cjk * 1.5 + other / 4));
  }

  const sessionTokenUsage = computed(() => {
    let total = 0;
    for (const message of messages.value) {
      total += estimateTokens(message.content);
      total += estimateTokens(message.reasoningContent);
      if (message.toolCalls?.length) {
        for (const toolCall of message.toolCalls) {
          total += estimateTokens(toolCall.arguments);
          total += estimateTokens(toolCall.result);
        }
      }
    }
    total += estimateTokens(currentStreamContent.value);
    total += estimateTokens(currentReasoningContent.value);
    return total;
  });

  const sessionTokenLimit = computed(() => {
    const model = (config.model || "").trim().toLowerCase();
    if (!model) return null;
    if (modelContextLimitMap[model]) return modelContextLimitMap[model];

    if (model.includes("deepseek")) return 128000;
    if (model.includes("gpt-4.1")) return 1000000;
    if (model.includes("gpt-5")) return 400000;
    if (model.includes("gpt-4o")) return 128000;
    if (model.includes("o4") || model.includes("o3") || model.includes("o1"))
      return 200000;
    if (
      model.includes("glm-5") ||
      model.includes("glm-4.7") ||
      model.includes("glm-4.6")
    )
      return 200000;
    if (model.includes("glm-4.5") || model.includes("glm-4-long"))
      return 128000;
    if (model.includes("qwen3")) return 262000;
    if (model.includes("qwen-plus") || model.includes("qwen-flash"))
      return 1000000;
    return null;
  });

  const sessionTokenUsageText = computed(() => {
    const used = sessionTokenUsage.value;
    const limit = sessionTokenLimit.value;
    if (!limit) return `会话Token≈${used.toLocaleString()} / 上限未知`;
    const percent = Math.min(999, Math.round((used / limit) * 100));
    return `会话Token≈${used.toLocaleString()} / ${limit.toLocaleString()} (${percent}%)`;
  });

  function resetRoundStreamState() {
    currentStreamContent.value = "";
    currentReasoningContent.value = "";
    currentAssistantId = "";
    streamingAssistantId.value = "";
    pendingChatDelta = "";
    pendingReasoningDelta = "";
    if (streamFlushTimer !== null) {
      window.clearTimeout(streamFlushTimer);
      streamFlushTimer = null;
    }
  }

  function getCurrentAssistantMessage(): ChatMessage {
    const lastMsg = messages.value[messages.value.length - 1];
    if (lastMsg?.role === "assistant" && lastMsg.id === currentAssistantId) {
      streamingAssistantId.value = currentAssistantId;
      return lastMsg;
    }

    if (currentAssistantId) {
      const existing = messages.value.find((m) => m.id === currentAssistantId);
      if (existing) {
        streamingAssistantId.value = currentAssistantId;
        return existing;
      }
    }

    currentAssistantId = "msg-" + Date.now();
    streamingAssistantId.value = currentAssistantId;
    const created: ChatMessage = {
      id: currentAssistantId,
      role: "assistant",
      content: currentStreamContent.value || undefined,
      reasoningContent: currentReasoningContent.value || undefined,
      timestamp: new Date().toISOString(),
    };
    messages.value.push(created);
    return created;
  }

  function flushStreamDeltas() {
    streamFlushTimer = null;

    if (pendingChatDelta) {
      currentStreamContent.value += pendingChatDelta;
      pendingChatDelta = "";
    }

    if (pendingReasoningDelta) {
      currentReasoningContent.value += pendingReasoningDelta;
      pendingReasoningDelta = "";
    }

    if (!currentStreamContent.value && !currentReasoningContent.value) {
      return;
    }

    const msg = getCurrentAssistantMessage();
    msg.content = currentStreamContent.value || undefined;
    msg.reasoningContent = currentReasoningContent.value || undefined;
  }

  function scheduleStreamFlush() {
    if (streamFlushTimer !== null) return;
    streamFlushTimer = window.setTimeout(flushStreamDeltas, 8);
  }

  function beginNextAssistantSegment() {
    flushStreamDeltas();
    currentAssistantId = "";
    streamingAssistantId.value = "";
    currentStreamContent.value = "";
    currentReasoningContent.value = "";
    pendingChatDelta = "";
    pendingReasoningDelta = "";
    if (streamFlushTimer !== null) {
      window.clearTimeout(streamFlushTimer);
      streamFlushTimer = null;
    }
  }

  function buildStageConclusion(
    toolName: string,
    result: string,
    isError: boolean,
  ): string {
    const raw = (result || "").trim();
    if (!raw) {
      return isError
        ? `阶段结论：${toolName} 执行失败（无详细错误信息）。`
        : `阶段结论：${toolName} 执行完成。`;
    }

    let summary = "";

    try {
      const parsed = JSON.parse(raw) as {
        content?: string;
        metadata?: { returnedSlides?: number[]; hasMore?: boolean };
      };

      if (typeof parsed?.content === "string" && parsed.content.trim()) {
        summary = parsed.content.trim();
      }

      if (toolName === "ppt_extract" && parsed?.metadata) {
        const returnedCount = Array.isArray(parsed.metadata.returnedSlides)
          ? parsed.metadata.returnedSlides.length
          : undefined;
        const hasMore = parsed.metadata.hasMore;
        const hint = [
          returnedCount !== undefined ? `已读取 ${returnedCount} 页` : "",
          hasMore === true ? "仍有后续分页" : hasMore === false ? "已读完" : "",
        ]
          .filter(Boolean)
          .join("，");
        if (hint) {
          summary = summary ? `${hint}。${summary}` : hint;
        }
      }
    } catch {
      summary = "";
    }

    if (!summary) {
      const lines = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .filter((line) => !/^\{\s*$|^\}\s*$/.test(line));
      summary = lines[0] || raw;
    }

    summary = summary.replace(/\s+/g, " ").trim();
    if (summary.length > 180) {
      summary = `${summary.slice(0, 180)}...`;
    }

    const prefix = isError ? "阶段结论（失败）" : "阶段结论";
    return `${prefix}：${summary}`;
  }

  function upsertConversationList(
    conversations: ConversationSummary[],
    currentId?: string,
  ) {
    conversationSummaries.value = [...conversations].sort((a, b) => {
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    if (currentId) {
      selectedConversationId.value = currentId;
    }
  }

  onMounted(() => {
    // Handle streaming chat chunks
    cleanups.push(
      bridge.onMessage(
        "chat_chunk",
        (payload: { content: string; done: boolean }) => {
          if (payload.done) {
            flushStreamDeltas();
            return;
          }

          pendingChatDelta += payload.content;
          scheduleStreamFlush();
        },
      ),
    );

    // Handle tool call start
    cleanups.push(
      bridge.onMessage(
        "tool_start",
        (payload: { id: string; name: string; args: string }) => {
          const toolCall: ToolCallInfo = {
            id: payload.id,
            name: payload.name,
            arguments: payload.args,
            status: "running",
            isError: false,
          };
          activeToolCalls.value.set(payload.id, toolCall);

          // Attach to current assistant message
          const lastMsg = messages.value[messages.value.length - 1];
          if (lastMsg?.role === "assistant") {
            if (!lastMsg.toolCalls) lastMsg.toolCalls = [];
            lastMsg.toolCalls.push(toolCall);
          } else {
            // Create new assistant message for tool calls
            currentAssistantId = "msg-" + Date.now();
            messages.value.push({
              id: currentAssistantId,
              role: "assistant",
              content: currentStreamContent.value || undefined,
              toolCalls: [toolCall],
              timestamp: new Date().toISOString(),
            });
          }
        },
      ),
    );

    // Handle reasoning stream chunks
    cleanups.push(
      bridge.onMessage(
        "reasoning_chunk",
        (payload: { content: string; done: boolean }) => {
          if (payload.done) {
            flushStreamDeltas();
            return;
          }

          pendingReasoningDelta += payload.content;
          scheduleStreamFlush();
        },
      ),
    );

    // Handle tool call result
    cleanups.push(
      bridge.onMessage(
        "tool_result",
        (payload: { id: string; result: string; isError: boolean }) => {
          let conclusion = "";
          const toolCall = activeToolCalls.value.get(payload.id);
          if (toolCall) {
            conclusion = buildStageConclusion(
              toolCall.name,
              payload.result,
              payload.isError,
            );
            toolCall.result = payload.result;
            toolCall.stageConclusion = conclusion;
            toolCall.isError = payload.isError;
            toolCall.status = payload.isError ? "error" : "success";
          }

          // Also update in message
          for (const msg of messages.value) {
            const tc = msg.toolCalls?.find((t) => t.id === payload.id);
            if (tc) {
              if (!conclusion) {
                conclusion = buildStageConclusion(
                  tc.name,
                  payload.result,
                  payload.isError,
                );
              }
              tc.result = payload.result;
              tc.stageConclusion = conclusion;
              tc.isError = payload.isError;
              tc.status = payload.isError ? "error" : "success";
              break;
            }
          }

          // 每次工具调用结束后切分流式段落，避免后续思维链继续追加到首条 assistant 消息
          beginNextAssistantSegment();
        },
      ),
    );

    // Handle chat done
    cleanups.push(
      bridge.onMessage("chat_done", () => {
        flushStreamDeltas();
        if (currentAssistantId) {
          const existing = messages.value.find(
            (m) => m.id === currentAssistantId,
          );
          if (existing?.role === "assistant") {
            existing.content = currentStreamContent.value || existing.content;
            existing.reasoningContent =
              currentReasoningContent.value || existing.reasoningContent;
          }
        }
        isGenerating.value = false;
        generationStatusText.value = "";
        resetRoundStreamState();
        activeToolCalls.value.clear();
      }),
    );

    // Handle chat cancelled
    cleanups.push(
      bridge.onMessage("chat_cancelled", () => {
        flushStreamDeltas();
        isGenerating.value = false;
        generationStatusText.value = "";
        resetRoundStreamState();
      }),
    );

    cleanups.push(
      bridge.onMessage(
        "vision_preprocess_status",
        (payload: { status?: string; message?: string }) => {
          const status = payload?.status ?? "";
          const message = payload?.message ?? "";

          if (status === "running") {
            generationStatusText.value = message || "正在解析图片...";
            return;
          }

          if (status === "success") {
            generationStatusText.value =
              message || "图片解析完成，正在生成回答...";
            return;
          }

          if (status === "error") {
            generationStatusText.value =
              message || "图片解析失败，正在降级处理...";
            return;
          }

          generationStatusText.value = "";
        },
      ),
    );

    // Handle tool confirmation request
    cleanups.push(
      bridge.onMessage("tool_confirm", (payload: ToolConfirmRequest) => {
        pendingConfirmation.value = payload;
      }),
    );

    // Handle errors
    cleanups.push(
      bridge.onMessage("error", (payload: { message: string }) => {
        isGenerating.value = false;
        generationStatusText.value = "";
        messages.value.push({
          id: "err-" + Date.now(),
          role: "assistant",
          content: `⚠️ 错误: ${payload.message}`,
          timestamp: new Date().toISOString(),
        });
      }),
    );

    // Handle chat cleared
    cleanups.push(
      bridge.onMessage("chat_cleared", () => {
        messages.value = [];
        resetRoundStreamState();
        activeToolCalls.value.clear();
        isGenerating.value = false;
        generationStatusText.value = "";
      }),
    );

    cleanups.push(
      bridge.onMessage(
        "conversation_list",
        (payload: {
          conversations: ConversationSummary[];
          currentId?: string;
        }) => {
          upsertConversationList(
            payload.conversations ?? [],
            payload.currentId,
          );
        },
      ),
    );

    cleanups.push(
      bridge.onMessage(
        "conversation_loaded",
        (payload: { id: string; messages: ChatMessage[]; title?: string }) => {
          messages.value = payload.messages ?? [];
          selectedConversationId.value = payload.id;
          resetRoundStreamState();
          activeToolCalls.value.clear();
          isGenerating.value = false;
        },
      ),
    );

    cleanups.push(
      bridge.onMessage(
        "conversation_title_updated",
        (payload: { id: string; title: string }) => {
          if (!payload?.id) return;
          const index = conversationSummaries.value.findIndex(
            (c) => c.id === payload.id,
          );
          if (index >= 0) {
            conversationSummaries.value[index] = {
              ...conversationSummaries.value[index],
              title: payload.title || conversationSummaries.value[index].title,
              updatedAt: new Date().toISOString(),
            };
          }
        },
      ),
    );

    // Handle config updates
    cleanups.push(
      bridge.onMessage("config_update", (payload: Partial<AppConfig>) => {
        if (payload.theme) config.theme = payload.theme;
        if (payload.mode) config.mode = payload.mode;
        if (payload.providerName) config.providerName = payload.providerName;
        if (payload.apiBase !== undefined) config.apiBase = payload.apiBase;
        if (payload.apiKey !== undefined) config.apiKey = payload.apiKey;
        if (payload.model !== undefined) config.model = payload.model;
        if (payload.visionProviderName !== undefined)
          config.visionProviderName = payload.visionProviderName;
        if (payload.visionApiBase !== undefined)
          config.visionApiBase = payload.visionApiBase;
        if (payload.visionApiKey !== undefined)
          config.visionApiKey = payload.visionApiKey;
        if (payload.visionModel !== undefined)
          config.visionModel = payload.visionModel;
        if (payload.visionApiPath !== undefined)
          config.visionApiPath = payload.visionApiPath;
        if (payload.maxToolCallRounds !== undefined)
          config.maxToolCallRounds = payload.maxToolCallRounds;
        if (payload.systemPromptOverride !== undefined)
          config.systemPromptOverride = payload.systemPromptOverride;
        if (payload.sidebarWidth !== undefined)
          config.sidebarWidth = payload.sidebarWidth;
        if (payload.startWithWindows !== undefined)
          config.startWithWindows = payload.startWithWindows;
        if (payload.startMinimized !== undefined)
          config.startMinimized = payload.startMinimized;
        if (payload.searxngUrl !== undefined)
          config.searxngUrl = payload.searxngUrl;
        if (payload.searxngAutoStartDocker !== undefined)
          config.searxngAutoStartDocker = payload.searxngAutoStartDocker;
        if (payload.hotkeySettings !== undefined)
          config.hotkeySettings = payload.hotkeySettings;
        if (payload.settingsJson !== undefined)
          config.settingsJson = payload.settingsJson;
        if (payload.mcpServersJson !== undefined)
          config.mcpServersJson = payload.mcpServersJson;
        applyTheme(config.theme);
      }),
    );

    // Apply initial theme
    applyTheme(config.theme);
    bridge.getConfig();
    bridge.getConversations();

    // Handle hotkey triggered events from the C# backend
    cleanups.push(
      bridge.onMessage(
        "hotkey_triggered",
        (payload: HotkeyTriggeredPayload) => {
          if (payload.action === "translate" && payload.selectedText) {
            // Add user message to UI for translate action
            messages.value.push({
              id: "msg-" + Date.now(),
              role: "user",
              content: `请将以下文本翻译为中文（如果原文是中文则翻译为英文）：\n\n${payload.selectedText}`,
              timestamp: new Date().toISOString(),
            });
            isGenerating.value = true;
            resetRoundStreamState();
          } else if (payload.action === "explain" && payload.selectedText) {
            // Add user message to UI for explain action
            messages.value.push({
              id: "msg-" + Date.now(),
              role: "user",
              content: `请解释以下代码/文本：\n\n${payload.selectedText}`,
              timestamp: new Date().toISOString(),
            });
            isGenerating.value = true;
            resetRoundStreamState();
          } else if (payload.action === "screenshot") {
            messages.value.push({
              id: "msg-" + Date.now(),
              role: "user",
              content: "请截取当前屏幕并分析截图内容。",
              timestamp: new Date().toISOString(),
            });
            isGenerating.value = true;
            resetRoundStreamState();
          }
          // 'activate' action is handled in C# side (show/hide window)
        },
      ),
    );

    // Handle hotkey settings updates
    cleanups.push(
      bridge.onMessage(
        "hotkey_settings_updated",
        (payload: {
          enabled: boolean;
          bindings: Array<{ action: string; modifiers: string; key: string }>;
        }) => {
          if (config.hotkeySettings) {
            config.hotkeySettings.enabled = payload.enabled;
            config.hotkeySettings.bindings = payload.bindings ?? [];
          }
        },
      ),
    );

    // Handle hotkey registration errors
    cleanups.push(
      bridge.onMessage(
        "hotkey_error",
        (payload: { action: string; keyCombo: string; message: string }) => {
          console.warn(
            `[Hotkey] Registration failed: ${payload.keyCombo} → ${payload.action}: ${payload.message}`,
          );
        },
      ),
    );
  });

  onUnmounted(() => {
    cleanups.forEach((fn) => fn());
  });

  function sendMessage(
    content: string,
    images?: { data: string; mimeType: string }[],
  ) {
    if (!content.trim() || isGenerating.value) return;

    // Add user message to UI immediately
    messages.value.push({
      id: "msg-" + Date.now(),
      role: "user",
      content: content.trim(),
      images: images?.length ? images : undefined,
      timestamp: new Date().toISOString(),
    });

    isGenerating.value = true;
    generationStatusText.value = images?.length
      ? "图片已收到，准备解析中..."
      : "正在生成回答...";
    resetRoundStreamState();

    // Send to backend
    bridge.sendMessage(content.trim(), images);
  }

  function cancelGeneration() {
    bridge.cancel();
    isGenerating.value = false;
    generationStatusText.value = "";
  }

  function newChat() {
    bridge.newChat();
    messages.value = [];
    resetRoundStreamState();
    isGenerating.value = false;
    generationStatusText.value = "";
  }

  function loadConversation(id: string) {
    if (!id || isGenerating.value) return;
    bridge.loadConversation(id);
  }

  function deleteConversation(id: string) {
    if (!id || isGenerating.value) return;
    bridge.deleteConversation(id);
  }

  function applyTheme(theme: string) {
    if (theme === "system") {
      const isDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
      document.documentElement.setAttribute(
        "data-theme",
        isDark ? "dark" : "light",
      );
    } else {
      document.documentElement.setAttribute("data-theme", theme);
    }
  }

  function respondToolConfirm(id: string, approved: boolean) {
    bridge.respondToolConfirm(id, approved);
    pendingConfirmation.value = null;
  }

  function regenerateMessage(messageId: string) {
    if (isGenerating.value) return;

    // Find the message and remove it and all subsequent messages from UI
    const idx = messages.value.findIndex((m) => m.id === messageId);
    if (idx >= 0) {
      messages.value.splice(idx);
    }

    isGenerating.value = true;
    resetRoundStreamState();
    bridge.regenerateMessage(messageId);
  }

  // ─── Export ─────────────────────────────────────────────────────

  function exportAsMarkdown(): string {
    const lines: string[] = [];
    const title =
      conversationSummaries.value.find(
        (c) => c.id === selectedConversationId.value,
      )?.title || "对话";
    lines.push(`# ${title}\n`);

    for (const msg of messages.value) {
      if (msg.role === "system") continue;

      if (msg.role === "user") {
        lines.push(`## 🧑 用户\n`);
        if (msg.content) lines.push(msg.content);
      } else if (msg.role === "assistant") {
        lines.push(`## 🤖 助手\n`);
        if (msg.reasoningContent) {
          lines.push(`<details><summary>思考过程</summary>\n`);
          lines.push(msg.reasoningContent);
          lines.push(`\n</details>\n`);
        }
        if (msg.content) lines.push(msg.content);
        if (msg.toolCalls?.length) {
          lines.push(`\n### 工具调用\n`);
          for (const tc of msg.toolCalls) {
            lines.push(`**${tc.name}** (${tc.status})`);
            lines.push("```json");
            lines.push(tc.arguments);
            lines.push("```");
            if (tc.result) {
              lines.push(`<details><summary>结果</summary>\n`);
              lines.push("```");
              lines.push(
                tc.result.length > 2000
                  ? tc.result.slice(0, 2000) + "\n...(truncated)"
                  : tc.result,
              );
              lines.push("```");
              lines.push(`</details>`);
            }
          }
        }
      } else if (msg.role === "tool") {
        // tool results are usually shown inline with tool calls
        continue;
      }
      lines.push("");
    }

    return lines.join("\n");
  }

  function exportAsJson(): string {
    const exportData = {
      title:
        conversationSummaries.value.find(
          (c) => c.id === selectedConversationId.value,
        )?.title || "对话",
      exportedAt: new Date().toISOString(),
      messages: messages.value.map((m) => ({
        role: m.role,
        content: m.content,
        reasoningContent: m.reasoningContent,
        toolCalls: m.toolCalls?.map((tc) => ({
          name: tc.name,
          arguments: tc.arguments,
          result: tc.result,
          status: tc.status,
        })),
        timestamp: m.timestamp,
      })),
    };
    return JSON.stringify(exportData, null, 2);
  }

  function downloadExport(format: "markdown" | "json") {
    const content = format === "markdown" ? exportAsMarkdown() : exportAsJson();
    const ext = format === "markdown" ? "md" : "json";
    const mimeType =
      format === "markdown" ? "text/markdown" : "application/json";
    const title =
      conversationSummaries.value.find(
        (c) => c.id === selectedConversationId.value,
      )?.title || "对话";
    const filename = `${title}_${new Date().toISOString().slice(0, 10)}.${ext}`;

    const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return {
    messages,
    isGenerating,
    generationStatusText,
    currentStreamContent,
    currentReasoningContent,
    streamingAssistantId,
    config,
    conversationSummaries,
    selectedConversationId,
    pendingConfirmation,
    sessionTokenUsage,
    sessionTokenLimit,
    sessionTokenUsageText,
    sendMessage,
    cancelGeneration,
    newChat,
    loadConversation,
    deleteConversation,
    applyTheme,
    respondToolConfirm,
    regenerateMessage,
    downloadExport,
  };
}
