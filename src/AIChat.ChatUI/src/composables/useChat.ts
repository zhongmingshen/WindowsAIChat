import { ref, reactive, computed, onMounted, onUnmounted } from "vue";
import { useBridge } from "./useBridge";
import type {
  ChatMessage,
  ToolCallInfo,
  AppConfig,
  ConversationSummary,
} from "@/types";

export function useChat() {
  const bridge = useBridge();

  const messages = ref<ChatMessage[]>([]);
  const isGenerating = ref(false);
  const currentStreamContent = ref("");
  const currentReasoningContent = ref("");
  const streamingAssistantId = ref("");
  const conversationSummaries = ref<ConversationSummary[]>([]);
  const selectedConversationId = ref("");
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
    searxngUrl: "http://localhost:8888",
    searxngAutoStartDocker: true,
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
    return Math.max(1, Math.ceil(cleaned.length / 2));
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
    streamFlushTimer = window.setTimeout(flushStreamDeltas, 33);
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
            // Finalize the streaming message
            if (currentStreamContent.value) {
              const lastMsg = messages.value[messages.value.length - 1];
              if (
                lastMsg?.role === "assistant" &&
                lastMsg.id === currentAssistantId
              ) {
                lastMsg.content = currentStreamContent.value;
              }
            }

            resetRoundStreamState();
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
            if (currentReasoningContent.value) {
              const lastMsg = messages.value[messages.value.length - 1];
              if (
                lastMsg?.role === "assistant" &&
                lastMsg.id === currentAssistantId
              ) {
                lastMsg.reasoningContent = currentReasoningContent.value;
              }
            }

            resetRoundStreamState();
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
          const toolCall = activeToolCalls.value.get(payload.id);
          if (toolCall) {
            toolCall.result = payload.result;
            toolCall.isError = payload.isError;
            toolCall.status = payload.isError ? "error" : "success";
          }

          // Also update in message
          for (const msg of messages.value) {
            const tc = msg.toolCalls?.find((t) => t.id === payload.id);
            if (tc) {
              tc.result = payload.result;
              tc.isError = payload.isError;
              tc.status = payload.isError ? "error" : "success";
              break;
            }
          }
        },
      ),
    );

    // Handle chat done
    cleanups.push(
      bridge.onMessage("chat_done", () => {
        flushStreamDeltas();
        isGenerating.value = false;
        resetRoundStreamState();
        activeToolCalls.value.clear();
      }),
    );

    // Handle chat cancelled
    cleanups.push(
      bridge.onMessage("chat_cancelled", () => {
        flushStreamDeltas();
        isGenerating.value = false;
        resetRoundStreamState();
      }),
    );

    // Handle errors
    cleanups.push(
      bridge.onMessage("error", (payload: { message: string }) => {
        isGenerating.value = false;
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
  });

  onUnmounted(() => {
    cleanups.forEach((fn) => fn());
  });

  function sendMessage(content: string) {
    if (!content.trim() || isGenerating.value) return;

    // Add user message to UI immediately
    messages.value.push({
      id: "msg-" + Date.now(),
      role: "user",
      content: content.trim(),
      timestamp: new Date().toISOString(),
    });

    isGenerating.value = true;
    resetRoundStreamState();

    // Send to backend
    bridge.sendMessage(content.trim());
  }

  function cancelGeneration() {
    bridge.cancel();
    isGenerating.value = false;
  }

  function newChat() {
    bridge.newChat();
    messages.value = [];
    resetRoundStreamState();
    isGenerating.value = false;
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

  return {
    messages,
    isGenerating,
    currentStreamContent,
    currentReasoningContent,
    streamingAssistantId,
    config,
    conversationSummaries,
    selectedConversationId,
    sessionTokenUsage,
    sessionTokenLimit,
    sessionTokenUsageText,
    sendMessage,
    cancelGeneration,
    newChat,
    loadConversation,
    deleteConversation,
    applyTheme,
  };
}
