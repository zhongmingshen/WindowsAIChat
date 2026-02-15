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
  };
}
