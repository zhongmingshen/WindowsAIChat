import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { spawn } from "child_process";

// 静态导入知识库 JSON（esbuild 会内联到 bundle）
import bluetoothKB from "./diagnostics/bluetooth.json";
import wifiKB from "./diagnostics/wifi.json";
import audioKB from "./diagnostics/audio.json";
import printerKB from "./diagnostics/printer.json";
import diskKB from "./diagnostics/disk.json";
import windowsUpdateKB from "./diagnostics/windows-update.json";

// ─── 日志（必须用 stderr，stdout 被 JSON-RPC 占用）───
function log(level: "INFO" | "WARN" | "ERROR", message: string) {
  console.error(
    `[${new Date().toISOString()}] [${level}] [mcp-diagnostics] ${message}`,
  );
}

process.on("uncaughtException", (err) => {
  log("ERROR", `uncaughtException: ${err.stack || err.message}`);
});
process.on("unhandledRejection", (reason) => {
  log("ERROR", `unhandledRejection: ${String(reason)}`);
});

// ─── PowerShell 执行辅助函数 ───
function executePowerShell(
  command: string,
  timeout: number = 30000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      command,
    ]);

    let stdout = "";
    let stderr = "";

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`Command timed out after ${timeout}ms`));
    }, timeout);

    child.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });
    child.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      // 100KB 截断保护
      if (stdout.length > 102400) {
        stdout =
          stdout.substring(0, 102400) + "\n... [output truncated at 100KB]";
      }
      if (code === 0 || stdout.trim()) {
        resolve(stdout.trim());
      } else {
        reject(
          new Error(stderr.trim() || `PowerShell exited with code ${code}`),
        );
      }
    });

    child.on("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// ─── 知识库类型 ───
interface DiagnosisGuideStep {
  step: number;
  title: string;
  questions?: string[];
  purpose?: string;
  check_command?: string;
  expected?: string;
  user_action?: string;
  fix_if_abnormal?: {
    command: string;
    requireAdmin: boolean;
    description: string;
  };
}

interface KnowledgeBase {
  category: string;
  name: string;
  description: string;
  common_symptoms: string[];
  diagnosis_guide: DiagnosisGuideStep[];
  common_fixes: string[];
}

// ─── 加载知识库 ───
const knowledgeBase = new Map<string, KnowledgeBase>();

function loadKnowledgeBase() {
  const allKB = [
    bluetoothKB,
    wifiKB,
    audioKB,
    printerKB,
    diskKB,
    windowsUpdateKB,
  ] as KnowledgeBase[];

  for (const kb of allKB) {
    knowledgeBase.set(kb.category, kb);
    log("INFO", `Loaded knowledge base: ${kb.category} (${kb.name})`);
  }
}

loadKnowledgeBase();

// ─── MCP Server ───
const server = new McpServer({ name: "mcp-diagnostics", version: "1.0.0" });

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 工具 1: diagnose_lookup — 查询故障排查知识库
// AI 用这个工具获取"该查什么、怎么查、怎么修"的参考指南
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
server.tool(
  "diagnose_lookup",
  "Look up the troubleshooting knowledge base for a specific fault category. Returns diagnostic guide with recommended check commands, expected results, fix commands, and questions to ask the user. The AI should use this as a reference to guide the user through diagnosis conversationally.",
  {
    category: z
      .enum([
        "bluetooth",
        "wifi",
        "audio",
        "printer",
        "disk",
        "windows_update",
        "auto",
      ])
      .describe(
        "Fault category to look up. Use 'auto' to match from user's problem description.",
      ),
    userDescription: z
      .string()
      .optional()
      .describe(
        "The user's problem description in natural language, used for auto-detection. e.g. '蓝牙鼠标连不上了'",
      ),
  },
  async ({ category, userDescription }) => {
    try {
      let resolvedCategory: string = category;

      // 自动检测类别
      if (category === "auto") {
        if (!userDescription) {
          const categories = Array.from(knowledgeBase.keys()).join(", ");
          return {
            content: [
              {
                type: "text" as const,
                text: `请提供用户的问题描述来自动匹配类别，或直接指定以下类别之一: ${categories}`,
              },
            ],
          };
        }
        resolvedCategory = autoDetectCategory(userDescription);
      }

      const kb = knowledgeBase.get(resolvedCategory);
      if (!kb) {
        // 列出所有可用类别及其症状
        let output = "未匹配到故障类别。可用的诊断知识库:\n\n";
        for (const [cat, info] of knowledgeBase) {
          output += `• ${cat}: ${info.name} — ${info.common_symptoms.slice(0, 3).join("、")}\n`;
        }
        return { content: [{ type: "text" as const, text: output }] };
      }

      // 构建供 AI 参考的诊断指南
      let output = `📖 故障排查知识库: ${kb.name}\n`;
      output += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;
      output += `📋 常见症状: ${kb.common_symptoms.join("、")}\n\n`;

      output += `🔍 推荐诊断步骤:\n`;
      for (const step of kb.diagnosis_guide) {
        output += `\n  步骤 ${step.step}: ${step.title}\n`;
        if (step.questions) {
          output += `    💬 建议问用户: ${step.questions.join(" / ")}\n`;
        }
        if (step.purpose) {
          output += `    🎯 目的: ${step.purpose}\n`;
        }
        if (step.check_command) {
          output += `    🔧 检查命令: ${step.check_command}\n`;
        }
        if (step.expected) {
          output += `    ✅ 预期结果: ${step.expected}\n`;
        }
        if (step.fix_if_abnormal) {
          output += `    🛠️ 异常时修复: ${step.fix_if_abnormal.description}\n`;
          output += `       命令: ${step.fix_if_abnormal.command}\n`;
          if (step.fix_if_abnormal.requireAdmin) {
            output += `       ⚠ 需管理员权限\n`;
          }
        }
        if (step.user_action) {
          output += `    👤 需用户操作: ${step.user_action}\n`;
        }
      }

      output += `\n💡 常用修复方法:\n`;
      for (const fix of kb.common_fixes) {
        output += `  • ${fix}\n`;
      }

      output += `\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
      output += `提示: 请根据以上信息，以对话方式引导用户逐步排查。\n`;
      output += `可使用 diagnose_check 执行检查命令，diagnose_fix 执行修复命令。`;

      return { content: [{ type: "text" as const, text: output }] };
    } catch (err) {
      log("ERROR", `diagnose_lookup failed: ${err}`);
      return {
        content: [
          {
            type: "text" as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  },
);

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 工具 2: diagnose_check — 执行系统诊断检查命令
// AI 根据知识库建议，调用此工具检查系统状态
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
server.tool(
  "diagnose_check",
  "Execute a PowerShell diagnostic check command to inspect system status (services, devices, network, disk, etc.). Read-only operations only — use diagnose_fix for repair actions. Returns the command output for the AI to interpret and explain to the user.",
  {
    command: z
      .string()
      .describe(
        "PowerShell command to execute for diagnosis. Should be a read-only check command (e.g. Get-Service, Get-PnpDevice, Get-NetAdapter, Test-Connection).",
      ),
    description: z
      .string()
      .describe(
        "Brief description of what this check does, shown to the user. e.g. '检查蓝牙服务状态'",
      ),
    timeout: z
      .number()
      .optional()
      .default(30000)
      .describe("Command timeout in milliseconds, default 30000"),
  },
  async ({ command, description, timeout }) => {
    try {
      log(
        "INFO",
        `diagnose_check: ${description} — ${command.substring(0, 100)}`,
      );

      const result = await executePowerShell(command, timeout);

      let output = `🔍 诊断检查: ${description}\n`;
      output += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;
      output += result;

      return { content: [{ type: "text" as const, text: output }] };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log("WARN", `diagnose_check failed: ${errorMsg}`);

      let output = `🔍 诊断检查: ${description}\n`;
      output += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;
      output += `⚠ 检查执行出错: ${errorMsg}\n`;
      output += `\n这可能表明相关组件未安装或当前权限不足。`;

      return { content: [{ type: "text" as const, text: output }] };
    }
  },
);

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 工具 3: diagnose_fix — 执行修复操作
// AI 确认用户同意后，调用此工具执行修复命令
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
server.tool(
  "diagnose_fix",
  "Execute a PowerShell repair/fix command to resolve a diagnosed issue (e.g. restart service, reset device, clear cache). The AI should explain what the command does and get user confirmation before calling this. Returns the execution result.",
  {
    command: z
      .string()
      .describe(
        "PowerShell repair command to execute. e.g. 'Restart-Service bthserv', 'Start-Service Spooler'",
      ),
    description: z
      .string()
      .describe(
        "Description of the repair action, shown to the user. e.g. '重启蓝牙服务'",
      ),
    requireAdmin: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "Whether this command requires administrator privileges. If true, the result will note if it failed due to permissions.",
      ),
    timeout: z
      .number()
      .optional()
      .default(30000)
      .describe("Command timeout in milliseconds, default 30000"),
  },
  async ({ command, description, requireAdmin, timeout }) => {
    try {
      log(
        "INFO",
        `diagnose_fix: ${description} (admin=${requireAdmin}) — ${command.substring(0, 100)}`,
      );

      const result = await executePowerShell(command, timeout);

      let output = `🛠️ 修复操作: ${description}\n`;
      output += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;
      if (result) {
        output += `执行结果:\n${result}\n\n`;
      }
      output += `⚠ 操作已执行。`;
      if (requireAdmin) {
        output += ` (此操作需要管理员权限)`;
      }

      return { content: [{ type: "text" as const, text: output }] };
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      log("WARN", `diagnose_fix failed: ${errorMsg}`);

      let output = `🛠️ 修复操作: ${description}\n`;
      output += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;
      output += `❌ 执行失败: ${errorMsg}\n`;

      if (
        requireAdmin &&
        (errorMsg.includes("Access") ||
          errorMsg.includes("denied") ||
          errorMsg.includes("权限") ||
          errorMsg.includes("administrator"))
      ) {
        output += `\n💡 此操作需要管理员权限。请以管理员身份运行 AIChat，或手动在管理员 PowerShell 中执行。`;
      }

      return { content: [{ type: "text" as const, text: output }] };
    }
  },
);

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 工具 4: eventlog_query — 查询 Windows 事件日志
// AI 调用此工具获取系统日志辅助诊断
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
server.tool(
  "eventlog_query",
  "Query Windows Event Log to find errors or warnings related to a fault. Returns recent event entries from System, Application, or Security logs. Useful for getting additional diagnostic information.",
  {
    logName: z
      .enum(["System", "Application", "Security"])
      .default("System")
      .describe("Event log name to query"),
    source: z
      .string()
      .optional()
      .describe(
        "Event source filter. e.g. 'BTHUSB' for bluetooth, 'WLAN-AutoConfig' for wifi, 'Disk' for disk, 'AudioSrv' for audio, 'Print' for printer",
      ),
    level: z
      .enum(["Error", "Warning", "Information", "All"])
      .default("Error")
      .describe("Event severity level filter"),
    hours: z
      .number()
      .default(24)
      .describe("Query events from the last N hours"),
    maxResults: z
      .number()
      .default(10)
      .describe("Maximum number of events to return"),
  },
  async ({ logName, source, level, hours, maxResults }) => {
    try {
      log(
        "INFO",
        `eventlog_query: ${logName}/${source || "all"}/${level} last ${hours}h`,
      );

      const filterParts = [`LogName='${logName}'`];

      if (source) {
        filterParts.push(`ProviderName='${source}'`);
      }

      if (level !== "All") {
        const levelMap: Record<string, number> = {
          Error: 2,
          Warning: 3,
          Information: 4,
        };
        filterParts.push(`Level=${levelMap[level]}`);
      }

      filterParts.push(`StartTime=(Get-Date).AddHours(-${hours})`);

      const filterHashtable = `@{${filterParts.join("; ")}}`;

      const cmd = `try {
  $events = Get-WinEvent -FilterHashtable ${filterHashtable} -MaxEvents ${maxResults} -ErrorAction Stop
  $events | ForEach-Object {
    @{
      TimeCreated = $_.TimeCreated.ToString('yyyy-MM-dd HH:mm:ss')
      Level = switch($_.Level) { 1 {'Critical'} 2 {'Error'} 3 {'Warning'} 4 {'Information'} default {'Unknown'} }
      Source = $_.ProviderName
      EventId = $_.Id
      Message = if($_.Message.Length -gt 500) { $_.Message.Substring(0,500) + '...' } else { $_.Message }
    }
  } | ConvertTo-Json -Depth 3
} catch {
  if ($_.Exception.Message -match 'No events') {
    @{ Result = 'NoMatchingEvents'; LogName = '${logName}'; Level = '${level}'; Hours = ${hours} } | ConvertTo-Json
  } else {
    @{ Error = $_.Exception.Message } | ConvertTo-Json
  }
}`;

      const result = await executePowerShell(cmd, 30000);

      let output = `📋 事件日志查询: ${logName}`;
      if (source) output += ` / 来源: ${source}`;
      output += ` / 级别: ${level} / 最近 ${hours} 小时\n`;
      output += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n`;

      try {
        const parsed = JSON.parse(result);
        if (parsed.Result === "NoMatchingEvents") {
          output +=
            "未找到匹配的事件记录。这通常意味着此时间段内没有相关错误日志。";
        } else if (parsed.Error) {
          output += `查询出错: ${parsed.Error}`;
        } else {
          const events = Array.isArray(parsed) ? parsed : [parsed];
          output += `找到 ${events.length} 条事件:\n\n`;
          for (const evt of events) {
            const icon =
              evt.Level === "Error" || evt.Level === "Critical"
                ? "🔴"
                : evt.Level === "Warning"
                  ? "🟡"
                  : "🔵";
            output += `${icon} [${evt.TimeCreated}] ${evt.Source} (ID: ${evt.EventId})\n`;
            output += `   ${evt.Message}\n\n`;
          }
        }
      } catch {
        output += result;
      }

      return { content: [{ type: "text" as const, text: output }] };
    } catch (err) {
      log("ERROR", `eventlog_query failed: ${err}`);
      return {
        content: [
          {
            type: "text" as const,
            text: `Error: ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
        isError: true,
      };
    }
  },
);

// ─── 辅助函数：自动匹配故障类别 ───
function autoDetectCategory(description: string): string {
  const lowerDesc = description.toLowerCase();

  // 遍历知识库，用 common_symptoms 关键词匹配
  let bestMatch = "";
  let bestScore = 0;

  for (const [category, kb] of knowledgeBase) {
    let score = 0;
    for (const symptom of kb.common_symptoms) {
      if (lowerDesc.includes(symptom.toLowerCase())) {
        score += 2;
      }
    }
    // 也检查类别名
    if (lowerDesc.includes(kb.name.toLowerCase())) {
      score += 3;
    }
    if (lowerDesc.includes(category.toLowerCase())) {
      score += 3;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMatch = category;
    }
  }

  // 补充关键词匹配
  const extraKeywords: Record<string, string[]> = {
    bluetooth: ["蓝牙", "bluetooth", "配对", "无线鼠标", "无线键盘", "airpods"],
    wifi: [
      "wifi",
      "上网",
      "断网",
      "无线网",
      "连不上网",
      "没有网",
      "网速",
      "掉线",
      "wlan",
    ],
    audio: [
      "声音",
      "音频",
      "没声音",
      "音量",
      "扬声器",
      "喇叭",
      "无声",
      "麦克风",
    ],
    printer: ["打印", "打印机", "printer", "脱机", "打印队列"],
    disk: ["磁盘", "硬盘", "空间", "C盘", "存储", "disk", "SSD", "固态"],
    windows_update: ["更新", "update", "升级", "补丁", "系统更新"],
  };

  for (const [category, words] of Object.entries(extraKeywords)) {
    for (const word of words) {
      if (lowerDesc.includes(word.toLowerCase())) {
        const bonus = 2;
        if (category === bestMatch) {
          bestScore += bonus;
        } else if (
          bonus + (category === bestMatch ? bestScore : 0) >
          bestScore
        ) {
          bestScore = bonus;
          bestMatch = category;
        }
      }
    }
  }

  return bestMatch || "bluetooth"; // 默认返回第一个类别
}

// ─── 启动服务器 ───
async function main() {
  log(
    "INFO",
    `starting... Loaded ${knowledgeBase.size} diagnostic knowledge bases`,
  );
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("INFO", "connected to stdio transport");
}

main().catch((err) => {
  log("ERROR", `fatal: ${err}`);
  process.exit(1);
});
