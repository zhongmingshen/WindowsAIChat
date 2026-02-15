using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using AIChat.App.Models;

namespace AIChat.App.Services;

/// <summary>
/// 长期记忆管理服务。
/// 管理用户偏好的存储、查询、衰减和系统提示词注入。
/// AI 通过内置工具（memory_save / memory_query / memory_delete）与此服务交互。
/// </summary>
public class MemoryService
{
    private readonly DatabaseService _db;

    /// <summary>活跃偏好的最低置信度阈值</summary>
    private const double ActiveConfidenceThreshold = 0.3;

    /// <summary>偏好数量上限（避免系统提示词过长消耗 token）</summary>
    private const int MaxPreferenceCount = 50;

    /// <summary>每次使用偏好时置信度增量</summary>
    private const double UsageConfidenceBoost = 0.1;

    /// <summary>置信度上限</summary>
    private const double MaxConfidence = 1.0;

    /// <summary>衰减周期（天）</summary>
    private const int DecayInactiveDays = 30;

    /// <summary>每次衰减的置信度减量</summary>
    private const double DecayAmount = 0.1;

    public MemoryService(DatabaseService databaseService)
    {
        _db = databaseService;
    }

    /// <summary>
    /// 获取所有活跃偏好（置信度 > 阈值）
    /// </summary>
    public async Task<List<UserPreference>> GetActivePreferencesAsync()
    {
        var all = await _db.GetAllPreferencesAsync();
        return all
            .Where(p => p.Confidence > ActiveConfidenceThreshold)
            .OrderByDescending(p => p.Confidence)
            .Take(MaxPreferenceCount)
            .ToList();
    }

    /// <summary>
    /// 获取所有偏好（包括低置信度的，用于前端管理面板展示）
    /// </summary>
    public async Task<List<UserPreference>> GetAllPreferencesAsync()
    {
        return await _db.GetAllPreferencesAsync();
    }

    /// <summary>
    /// 按关键词搜索偏好
    /// </summary>
    public async Task<List<UserPreference>> SearchPreferencesAsync(string? search)
    {
        var all = await _db.GetAllPreferencesAsync();
        if (string.IsNullOrWhiteSpace(search))
            return all;

        var q = search.Trim().ToLowerInvariant();
        return all.Where(p =>
            p.Key.ToLowerInvariant().Contains(q) ||
            p.Value.ToLowerInvariant().Contains(q)
        ).ToList();
    }

    /// <summary>
    /// 构建系统提示词注入片段（活跃偏好）
    /// </summary>
    public async Task<string> BuildPreferenceContextAsync()
    {
        var prefs = await GetActivePreferencesAsync();
        if (prefs.Count == 0) return "";

        var sb = new StringBuilder();
        sb.AppendLine("\n## 用户偏好（已学习）");
        sb.AppendLine("以下是你从历史交互中学到的用户偏好，请在相关场景中主动应用：\n");
        foreach (var p in prefs)
        {
            sb.AppendLine($"- **{p.Key}**: {p.Value} (置信度: {p.Confidence:F1}, 来源: {p.Source})");
        }
        return sb.ToString();
    }

    /// <summary>
    /// 构建记忆管理指令（追加到系统提示词末尾）
    /// </summary>
    public static string GetMemoryInstructions()
    {
        return @"

## 记忆管理指令
你有三个内置记忆工具可以调用：
- `memory_save(key, value)` — 保存用户偏好。当你发现用户反复做某件事或明确要求时使用。
  例如：用户说'以后文件都存到D:\导出'，调用 memory_save('default_export_path', 'D:\\导出')
- `memory_query(key?)` — 查询偏好。key 为空时返回所有偏好。
- `memory_delete(key)` — 删除偏好。用户要求忘记某个设置时使用。

注意：
1. 不要对一次性的操作创建记忆
2. 只有当用户表达了明确偏好或你观察到 2 次以上的重复模式时才保存
3. 保存后简单告知用户'已记住你的偏好'
";
    }

    /// <summary>
    /// 保存/更新偏好
    /// </summary>
    public async Task SavePreferenceAsync(string key, string value, string source = "learned")
    {
        // 检查是否已存在
        var existing = await _db.GetPreferenceAsync(key);
        if (existing != null)
        {
            // 更新已有偏好（保留较高置信度）
            var newConfidence = Math.Min(MaxConfidence, Math.Max(existing.Confidence, 0.5));
            await _db.SetPreferenceAsync(key, value, source, newConfidence);
            LocalLogger.Info($"MemoryService: 更新偏好 key={key}, source={source}, confidence={newConfidence:F1}");
        }
        else
        {
            // 检查是否超出上限
            var all = await _db.GetAllPreferencesAsync();
            if (all.Count >= MaxPreferenceCount)
            {
                // 移除置信度最低的偏好
                var lowest = all.OrderBy(p => p.Confidence).ThenBy(p => p.UpdatedAt).First();
                await _db.DeletePreferenceAsync(lowest.Key);
                LocalLogger.Info($"MemoryService: 偏好数量超限，移除最低置信度偏好 key={lowest.Key}");
            }

            // 初始置信度 0.5
            double initialConfidence = source == "explicit" ? 1.0 : 0.5;
            await _db.SetPreferenceAsync(key, value, source, initialConfidence);
            LocalLogger.Info($"MemoryService: 新建偏好 key={key}, source={source}, confidence={initialConfidence:F1}");
        }
    }

    /// <summary>
    /// 记录偏好使用，提升置信度
    /// </summary>
    public async Task RecordPreferenceUsageAsync(string key)
    {
        var pref = await _db.GetPreferenceAsync(key);
        if (pref == null) return;

        await _db.IncrementPreferenceUsageAsync(key);

        // 提升置信度（上限 1.0）
        var newConfidence = Math.Min(MaxConfidence, pref.Confidence + UsageConfidenceBoost);
        await _db.SetPreferenceAsync(key, pref.Value, pref.Source, newConfidence);
        LocalLogger.Debug($"MemoryService: 偏好使用 key={key}, newConfidence={newConfidence:F1}");
    }

    /// <summary>
    /// 删除单个偏好
    /// </summary>
    public async Task DeletePreferenceAsync(string key)
    {
        await _db.DeletePreferenceAsync(key);
        LocalLogger.Info($"MemoryService: 删除偏好 key={key}");
    }

    /// <summary>
    /// 按 ID 删除偏好
    /// </summary>
    public async Task DeletePreferenceByIdAsync(int id)
    {
        var all = await _db.GetAllPreferencesAsync();
        var pref = all.FirstOrDefault(p => p.Id == id);
        if (pref != null)
        {
            await _db.DeletePreferenceAsync(pref.Key);
            LocalLogger.Info($"MemoryService: 按ID删除偏好 id={id}, key={pref.Key}");
        }
    }

    /// <summary>
    /// 按 ID 编辑偏好值
    /// </summary>
    public async Task EditPreferenceByIdAsync(int id, string newValue)
    {
        var all = await _db.GetAllPreferencesAsync();
        var pref = all.FirstOrDefault(p => p.Id == id);
        if (pref != null)
        {
            await _db.SetPreferenceAsync(pref.Key, newValue, pref.Source, pref.Confidence);
            LocalLogger.Info($"MemoryService: 编辑偏好 id={id}, key={pref.Key}, newValue={newValue}");
        }
    }

    /// <summary>
    /// 清除所有偏好
    /// </summary>
    public async Task ClearAllPreferencesAsync()
    {
        var all = await _db.GetAllPreferencesAsync();
        foreach (var pref in all)
        {
            await _db.DeletePreferenceAsync(pref.Key);
        }
        LocalLogger.Info($"MemoryService: 清除全部偏好，共 {all.Count} 条");
    }

    /// <summary>
    /// 置信度衰减：长期未使用的偏好（非 explicit）置信度 -0.1
    /// 置信度低于阈值的会从活跃偏好中排除但不会被删除。
    /// 建议在应用启动时调用一次。
    /// </summary>
    public async Task DecayUnusedPreferencesAsync()
    {
        var all = await _db.GetAllPreferencesAsync();
        var now = DateTime.Now;
        var decayCount = 0;

        foreach (var pref in all)
        {
            // 用户主动设置的偏好不衰减
            if (pref.Source == "explicit") continue;

            var daysSinceUpdate = (now - pref.UpdatedAt).TotalDays;
            if (daysSinceUpdate >= DecayInactiveDays)
            {
                var newConfidence = Math.Max(0.0, pref.Confidence - DecayAmount);
                await _db.SetPreferenceAsync(pref.Key, pref.Value, pref.Source, newConfidence);
                decayCount++;
            }
        }

        if (decayCount > 0)
        {
            LocalLogger.Info($"MemoryService: 置信度衰减完成，影响 {decayCount} 条偏好");
        }
    }
}
