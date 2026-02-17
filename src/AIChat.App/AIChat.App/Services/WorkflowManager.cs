using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// 工作流 CRUD 管理器 — 负责工作流的保存、加载、列出、删除。
/// 工作流以 JSON 文件形式存储在 %APPDATA%\AIChat\workflows\ 目录。
/// </summary>
public class WorkflowManager
{
    private readonly string _workflowDir;
    private readonly JsonSerializerOptions _jsonOptions;

    public WorkflowManager()
    {
        _workflowDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "AIChat", "workflows");

        Directory.CreateDirectory(_workflowDir);

        _jsonOptions = new JsonSerializerOptions
        {
            WriteIndented = true,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        };

        LocalLogger.Info($"WorkflowManager initialized. dir={_workflowDir}");
    }

    /// <summary>保存工作流到文件</summary>
    public async Task SaveAsync(Workflow workflow)
    {
        if (string.IsNullOrWhiteSpace(workflow.Id))
            workflow.Id = Guid.NewGuid().ToString("N")[..8];

        var filePath = GetFilePath(workflow.Id);
        var json = JsonSerializer.Serialize(workflow, _jsonOptions);
        await File.WriteAllTextAsync(filePath, json);
        LocalLogger.Info($"Workflow saved: id={workflow.Id}, name={workflow.Name}, steps={workflow.Steps.Count}");
    }

    /// <summary>按 ID 加载工作流</summary>
    public async Task<Workflow?> LoadAsync(string id)
    {
        var filePath = GetFilePath(id);
        if (!File.Exists(filePath))
        {
            LocalLogger.Warn($"Workflow not found: id={id}");
            return null;
        }

        try
        {
            var json = await File.ReadAllTextAsync(filePath);
            return JsonSerializer.Deserialize<Workflow>(json, _jsonOptions);
        }
        catch (Exception ex)
        {
            LocalLogger.Error($"Failed to load workflow id={id}", ex);
            return null;
        }
    }

    /// <summary>按名称查找工作流</summary>
    public async Task<Workflow?> FindByNameAsync(string name)
    {
        var all = await ListAsync();
        return all.FirstOrDefault(w =>
            string.Equals(w.Name, name, StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>列出所有工作流</summary>
    public async Task<List<Workflow>> ListAsync()
    {
        var workflows = new List<Workflow>();
        if (!Directory.Exists(_workflowDir)) return workflows;

        foreach (var file in Directory.GetFiles(_workflowDir, "*.json"))
        {
            try
            {
                var json = await File.ReadAllTextAsync(file);
                var wf = JsonSerializer.Deserialize<Workflow>(json, _jsonOptions);
                if (wf != null) workflows.Add(wf);
            }
            catch (Exception ex)
            {
                LocalLogger.Warn($"Failed to parse workflow file: {file}, error={ex.Message}");
            }
        }

        return workflows.OrderByDescending(w => w.LastRunAt ?? w.CreatedAt).ToList();
    }

    /// <summary>删除工作流</summary>
    public bool Delete(string id)
    {
        var filePath = GetFilePath(id);
        if (!File.Exists(filePath))
        {
            LocalLogger.Warn($"Workflow not found for deletion: id={id}");
            return false;
        }

        File.Delete(filePath);
        LocalLogger.Info($"Workflow deleted: id={id}");
        return true;
    }

    /// <summary>按名称删除工作流</summary>
    public async Task<bool> DeleteByNameAsync(string name)
    {
        var wf = await FindByNameAsync(name);
        if (wf == null) return false;
        return Delete(wf.Id);
    }

    /// <summary>更新工作流名称</summary>
    public async Task<bool> RenameAsync(string id, string newName)
    {
        var workflow = await LoadAsync(id);
        if (workflow == null) return false;

        workflow.Name = newName;
        await SaveAsync(workflow);
        return true;
    }

    /// <summary>记录工作流执行信息</summary>
    public async Task RecordRunAsync(string id)
    {
        var workflow = await LoadAsync(id);
        if (workflow == null) return;

        workflow.LastRunAt = DateTime.Now;
        workflow.RunCount++;
        await SaveAsync(workflow);
    }

    private string GetFilePath(string id)
    {
        // 安全化文件名
        var safeId = string.Join("_", id.Split(Path.GetInvalidFileNameChars()));
        return Path.Combine(_workflowDir, $"{safeId}.json");
    }
}
