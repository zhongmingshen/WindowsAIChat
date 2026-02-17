import { ref, onMounted, onUnmounted } from "vue";
import type { BridgeMessage } from "@/types";

type MessageHandler = (payload: any) => void;

const handlers = new Map<string, Set<MessageHandler>>();
const isWebView = ref(false);
const bridgeDebug =
  typeof window !== "undefined" &&
  window.localStorage?.getItem("aichat.bridge.debug") === "1";

function debugLog(...args: any[]) {
  if (bridgeDebug) {
    console.log("[Bridge Debug]", ...args);
  }
}

function init() {
  if (typeof window !== "undefined" && window.chrome?.webview) {
    isWebView.value = true;
    window.chrome.webview.addEventListener("message", (event: any) => {
      const data =
        typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      debugLog("recv", data?.type, data?.payload);
      const typeHandlers = handlers.get(data.type);
      if (typeHandlers) {
        typeHandlers.forEach((h) => h(data.payload));
      }
    });
  }
}

// Initialize on first import
init();

export function useBridge() {
  /**
   * Send a message to the C# backend via WebView2.
   */
  function send(type: string, payload?: any) {
    const message: BridgeMessage = { type, payload };
    debugLog("send", type, payload);
    if (isWebView.value) {
      window.chrome.webview.postMessage(message);
    } else {
      // Dev mode: log to console
      console.log("[Bridge Send]", type, payload);
    }
  }

  /**
   * Register a handler for a specific message type.
   * Returns cleanup function.
   */
  function onMessage(type: string, handler: MessageHandler): () => void {
    if (!handlers.has(type)) {
      handlers.set(type, new Set());
    }
    handlers.get(type)!.add(handler);

    return () => {
      handlers.get(type)?.delete(handler);
    };
  }

  /**
   * Send user chat message with optional images.
   */
  function sendMessage(
    content: string,
    images?: { data: string; mimeType: string }[],
  ) {
    send("send_message", { content, images });
  }

  /**
   * Request new chat.
   */
  function newChat() {
    send("new_chat", {});
  }

  function getConversations() {
    send("get_conversations", {});
  }

  function loadConversation(id: string) {
    send("load_conversation", { id });
  }

  function deleteConversation(id: string) {
    send("delete_conversation", { id });
  }

  /**
   * Cancel current generation.
   */
  function cancel() {
    send("cancel", {});
  }

  /**
   * Update configuration.
   */
  function updateConfig(config: Record<string, any>) {
    send("update_config", config);
  }

  function getConfig() {
    send("get_config", {});
  }

  function respondToolConfirm(id: string, approved: boolean) {
    send("tool_confirm_response", { id, approved });
  }

  function regenerateMessage(messageId: string) {
    send("regenerate", { messageId });
  }

  /**
   * Query clipboard history from backend.
   */
  function getClipboardHistory(
    page: number = 1,
    pageSize: number = 20,
    search: string = "",
  ) {
    send("clipboard_history_query", { page, pageSize, search });
  }

  /**
   * Perform a clipboard action (pin, delete, copy, clear_all).
   */
  function clipboardAction(
    action: "pin" | "delete" | "copy" | "clear_all",
    id?: number,
  ) {
    send("clipboard_action", { action, id });
  }

  /**
   * Query memory/preferences from backend.
   */
  function getMemoryPreferences(search: string = "") {
    send("memory_query", { search });
  }

  /**
   * Perform a memory action (edit, delete, clear_all).
   */
  function memoryAction(
    action: "edit" | "delete" | "clear_all",
    id?: number,
    value?: string,
  ) {
    send("memory_action", { action, id, value });
  }

  // ─── Operation Log Methods (TASK-0203) ────────────────

  /**
   * Query operation logs from backend.
   */
  function getOperationLogs(params: {
    from?: string;
    to?: string;
    riskLevel?: string | null;
    toolName?: string | null;
    status?: string | null;
    page?: number;
    pageSize?: number;
  }) {
    send("operation_log_query", params);
  }

  /**
   * Export operation logs as CSV.
   */
  function exportOperationLogsCsv(params: {
    from?: string;
    to?: string;
    riskLevel?: string | null;
    toolName?: string | null;
    status?: string | null;
  }) {
    send("operation_log_export", params);
  }

  // ─── Privacy Mode Methods (TASK-0303) ────────────────

  /**
   * Toggle privacy mode on/off.
   */
  function togglePrivacyMode(
    enabled: boolean,
    password?: string | null,
    setPassword?: string | null,
    alwaysConfirmTools?: string[],
  ) {
    send("privacy_mode_toggle", {
      enabled,
      password,
      setPassword,
      alwaysConfirmTools,
    });
  }

  /**
   * Query current privacy mode status.
   */
  function queryPrivacyMode() {
    send("privacy_mode_query", {});
  }

  // ─── Background Task Methods (TASK-0301) ────────────────

  /**
   * Query current background tasks from backend.
   */
  function queryBackgroundTasks() {
    send("background_tasks_query", {});
  }

  // ─── Workflow Methods (TASK-0401) ────────────────

  /**
   * Query all saved workflows.
   */
  function queryWorkflows() {
    send("workflow_list_query", {});
  }

  /**
   * Start recording a new workflow.
   */
  function startWorkflowRecording() {
    send("workflow_start_recording", {});
  }

  /**
   * Stop recording and save the workflow.
   */
  function stopWorkflowRecording(name: string, description: string = "") {
    send("workflow_stop_recording", { name, description });
  }

  /**
   * Play a saved workflow by ID.
   */
  function playWorkflow(id: string) {
    send("workflow_play", { id });
  }

  /**
   * Query preview steps for a workflow before playback.
   */
  function queryWorkflowPreview(id: string) {
    send("workflow_preview_query", { id });
  }

  /**
   * Cancel currently playing workflow.
   */
  function cancelWorkflowPlay() {
    send("workflow_cancel_play", {});
  }

  /**
   * Delete a workflow by ID.
   */
  function deleteWorkflow(id: string) {
    send("workflow_delete", { id });
  }

  /**
   * Rename a workflow.
   */
  function renameWorkflow(id: string, name: string) {
    send("workflow_rename", { id, name });
  }

  return {
    isWebView,
    send,
    onMessage,
    sendMessage,
    newChat,
    getConversations,
    loadConversation,
    deleteConversation,
    cancel,
    updateConfig,
    getConfig,
    respondToolConfirm,
    regenerateMessage,
    getClipboardHistory,
    clipboardAction,
    getMemoryPreferences,
    memoryAction,
    getOperationLogs,
    exportOperationLogsCsv,
    togglePrivacyMode,
    queryPrivacyMode,
    queryBackgroundTasks,
    queryWorkflows,
    startWorkflowRecording,
    stopWorkflowRecording,
    queryWorkflowPreview,
    playWorkflow,
    cancelWorkflowPlay,
    deleteWorkflow,
    renameWorkflow,
  };
}
