using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// Manages conversation history, persistence, and context window.
/// Conversations are stored as JSON files in %APPDATA%\AIChat\conversations\.
/// </summary>
public class ConversationManager
{
    private readonly string _conversationsDir;
    private Conversation _current;
    private readonly List<Conversation> _conversations = new();

    public Conversation Current => _current;
    public IReadOnlyList<Conversation> Conversations => _conversations;

    public ConversationManager()
    {
        _conversationsDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "AIChat", "conversations");
        Directory.CreateDirectory(_conversationsDir);
        LocalLogger.Info($"ConversationManager ctor. Dir={_conversationsDir}");

        _current = new Conversation();
        LocalLogger.Info($"ConversationManager created initial conversation id={_current.Id}");
    }

    /// <summary>
    /// Load all conversation summaries from disk.
    /// </summary>
    public async Task LoadConversationsAsync()
    {
        LocalLogger.Info("LoadConversationsAsync start.");
        _conversations.Clear();
        var files = Directory.GetFiles(_conversationsDir, "*.json")
            .OrderByDescending(f => File.GetLastWriteTimeUtc(f));

        foreach (var file in files)
        {
            try
            {
                var json = await File.ReadAllTextAsync(file);
                var conv = JsonSerializer.Deserialize<Conversation>(json);
                if (conv != null)
                {
                    _conversations.Add(conv);
                }
            }
            catch (Exception ex)
            {
                LocalLogger.Error($"LoadConversationsAsync skip corrupt file={file}", ex);
            }
        }

        // If there are existing conversations, load the most recent one
        if (_conversations.Count > 0)
        {
            _current = _conversations[0];
            LocalLogger.Info($"Loaded conversations count={_conversations.Count}; current={_current.Id}");
        }
        else
        {
            LocalLogger.Info("No conversation files found. Using fresh current conversation.");
        }
    }

    /// <summary>
    /// Create a new conversation and set it as current.
    /// </summary>
    public Conversation NewConversation()
    {
        _current = new Conversation();
        _conversations.Insert(0, _current);
        LocalLogger.Info($"NewConversation created id={_current.Id}; total={_conversations.Count}");
        return _current;
    }

    /// <summary>
    /// Switch to an existing conversation.
    /// </summary>
    public void SwitchTo(string conversationId)
    {
        var conv = _conversations.FirstOrDefault(c => c.Id == conversationId);
        if (conv != null)
        {
            _current = conv;
            LocalLogger.Info($"SwitchTo conversation id={conversationId}");
        }
        else
        {
            LocalLogger.Warn($"SwitchTo failed. conversation not found id={conversationId}");
        }
    }

    /// <summary>
    /// Add a message to the current conversation.
    /// </summary>
    public void AddMessage(ChatMessage message)
    {
        _current.Messages.Add(message);
        _current.UpdatedAt = DateTime.UtcNow;
        LocalLogger.Info($"AddMessage role={message.Role}, contentLen={message.Content?.Length ?? 0}, currentMsgCount={_current.Messages.Count}");
    }

    public bool ShouldGenerateAiTitle()
    {
        if (_current.Messages.Count == 0) return false;
        if (!string.Equals(_current.Title, "新对话", StringComparison.Ordinal)) return false;
        return _current.Messages.Any(m => m.Role == "user" && !string.IsNullOrWhiteSpace(m.Content));
    }

    public void SetCurrentTitle(string title)
    {
        if (string.IsNullOrWhiteSpace(title)) return;

        var normalized = title.Trim().Replace("\r", " ").Replace("\n", " ");
        normalized = normalized.Trim('"', '\'', '。', '！', '？', '.', ',', '，', '：', ':', '；', ';');
        if (normalized.Length > 24)
        {
            normalized = normalized[..24].Trim();
        }

        if (string.IsNullOrWhiteSpace(normalized)) return;

        _current.Title = normalized;
        _current.UpdatedAt = DateTime.UtcNow;
        LocalLogger.Info($"SetCurrentTitle id={_current.Id}, title={_current.Title}");
    }

    /// <summary>
    /// Save current conversation to disk.
    /// </summary>
    public async Task SaveCurrentAsync()
    {
        var filePath = Path.Combine(_conversationsDir, $"{_current.Id}.json");
        var json = JsonSerializer.Serialize(_current, new JsonSerializerOptions
        {
            WriteIndented = true
        });
        await File.WriteAllTextAsync(filePath, json);
        LocalLogger.Info($"SaveCurrentAsync wrote {filePath}, msgCount={_current.Messages.Count}");
    }

    /// <summary>
    /// Delete a conversation.
    /// </summary>
    public async Task DeleteConversationAsync(string id)
    {
        var conv = _conversations.FirstOrDefault(c => c.Id == id);
        if (conv != null)
        {
            _conversations.Remove(conv);
            var filePath = Path.Combine(_conversationsDir, $"{id}.json");
            if (File.Exists(filePath))
            {
                File.Delete(filePath);
                LocalLogger.Info($"DeleteConversationAsync deleted file {filePath}");
            }

            if (_current.Id == id)
            {
                _current = _conversations.FirstOrDefault() ?? NewConversation();
                LocalLogger.Info($"DeleteConversationAsync switched current to {_current.Id}");
            }
        }
        else
        {
            LocalLogger.Warn($"DeleteConversationAsync ignored missing id={id}");
        }
    }

    /// <summary>
    /// Get messages for API call, with context window management.
    /// Truncates old messages if estimated token count exceeds limit.
    /// </summary>
    public List<ChatMessage> GetMessagesForApi(int maxTokenEstimate = 100000)
    {
        var messages = _current.Messages.ToList();

        // Rough token estimation: ~4 chars per token
        int totalChars = messages.Sum(m => (m.Content?.Length ?? 0) + (m.ToolCalls?.Sum(t => t.Arguments.Length + (t.Result?.Length ?? 0)) ?? 0));
        int estimatedTokens = totalChars / 4;
        var originalCount = messages.Count;
        var originalTokens = estimatedTokens;

        // If over 80% of limit, trim oldest messages (keep system prompt if any)
        while (estimatedTokens > maxTokenEstimate * 0.8 && messages.Count > 2)
        {
            var firstNonSystem = messages.FindIndex(m => m.Role != "system");
            if (firstNonSystem >= 0 && firstNonSystem < messages.Count - 1)
            {
                var removed = messages[firstNonSystem];
                messages.RemoveAt(firstNonSystem);
                estimatedTokens -= (removed.Content?.Length ?? 0) / 4;
            }
            else break;
        }

        if (messages.Count != originalCount)
        {
            LocalLogger.Warn($"GetMessagesForApi trimmed history. before={originalCount}, after={messages.Count}, estTokensBefore={originalTokens}, estTokensAfter={estimatedTokens}");
        }
        else
        {
            LocalLogger.Info($"GetMessagesForApi no trim. count={messages.Count}, estTokens={estimatedTokens}");
        }

        return messages;
    }
}
