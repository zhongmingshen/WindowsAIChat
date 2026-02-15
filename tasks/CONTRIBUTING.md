# AIChat 多 AI 协作开发规范

> 本文档规定了多个 AI Agent 协作完成 AIChat 开发任务时的工作流程、文档维护规范和质量标准。
> 所有参与的 AI 在开始任务前必须阅读本文档和 `PROJECT.md`。

---

## 一、文件夹结构说明

```
tasks/
  ├── PROJECT.md              # 项目架构与介绍（只读参考）
  ├── CONTRIBUTING.md         # 本文件 — 协作规范
  ├── pending/                # 待完成任务
  │   ├── P0-批次1/           # 最高优先级 + 批次号
  │   ├── P1-批次1/
  │   ├── P1-批次2/
  │   ├── P1-批次3/
  │   ├── P1-批次4/
  │   └── P2-批次5/           # 最低优先级（可选）
  └── completed/              # 已完成任务
      └── README.md           # 历史完成事项索引
```

### 命名约定

- **文件夹名**: `P{优先级}-批次{N}` — 优先级(0-2) + 批次号(1-5)
- **文件名**: `TASK-{批次号}{序号}-{简短描述}.md` — 如 `TASK-0101-全局快捷键引擎.md`
- 编号规则: `{批次号两位}{序号两位}`，如 0101 = 批次01任务01，0302 = 批次03任务02

---

## 二、任务生命周期

```
🔲 待开始 ──→ 🔨 进行中 ──→ ✅ 已完成
                  │              │
                  │              └──→ 移入 completed/ 文件夹
                  │
                  └──→ 🚫 已阻塞 ──→ 在文件头部记录阻塞原因
```

### 状态标记

在每个任务文件的头部 YAML 区域维护状态：

| 状态   | 标记        | 说明               |
| ------ | ----------- | ------------------ |
| 待开始 | `🔲 待开始` | 初始状态           |
| 进行中 | `🔨 进行中` | 有 AI 正在实施     |
| 已阻塞 | `🚫 已阻塞` | 等待依赖任务完成   |
| 已完成 | `✅ 已完成` | 实施完毕并验证通过 |

---

## 三、AI 接手任务的标准流程

### Step 1: 预读上下文

接手任务前，AI **必须**阅读以下文件：

1. `tasks/PROJECT.md` — 理解项目架构
2. `tasks/CONTRIBUTING.md` — 本规范
3. 目标任务文件 — 理解需求和技术方案
4. 任务中列出的所有 **修改文件** — 理解现有代码

### Step 2: 标记任务状态

修改任务文件头部，将状态改为 `🔨 进行中`，记录开始时间：

```markdown
> **状态**: 🔨 进行中 | **负责人**: AI-Agent-X | **开始时间**: 2026-02-16 14:30
```

### Step 3: 实施开发

按任务文件中的技术方案实施，遵循以下原则：

- **增量提交**：每完成一个子功能就确保可编译通过
- **不越界**：只修改任务文件中列出的文件，不擅自修改其他文件
- **向后兼容**：不破坏现有功能
- **一致性**：代码风格与现有代码保持一致

### Step 4: 自检验收

对照任务文件中的 **"验收标准"** 逐条检查：

```markdown
## 验收记录

- [x] 在任意应用中按 Ctrl+Shift+Space 可唤起 AIChat 窗口 ✅ 2026-02-16
- [x] 选中文本后按 Ctrl+Shift+T 自动发送翻译请求 ✅ 2026-02-16
- [ ] 设置面板可修改和保存热键配置 — 待验证
```

### Step 5: 标记完成并添加摘要

1. 更新任务文件头部：

```markdown
> **状态**: ✅ 已完成 | **负责人**: AI-Agent-X
> **完成时间**: 2026-02-16 18:00 | **实际工时**: 4 小时
```

2. 在文件末尾添加完成摘要：

```markdown
---

## 完成摘要

### 新增文件

- `Services/HotkeyManager.cs` — 全局热键管理器（287 行）

### 修改文件

- `MainWindow.xaml.cs` — 新增 HotkeyManager 初始化和回调处理（+45 行）
- `AppSettings.cs` — 新增 HotkeySettings 模型（+23 行）
- `WebViewBridge.cs` — 新增 hotkey_triggered 消息类型（+12 行）

### 已知限制

- 全屏游戏中热键可能无法拦截（Windows 限制）

### 对其他任务的影响

- TASK-0401 可以复用 HotkeyManager 来注册录制/回放热键
```

### Step 6: 移动任务文件到 completed ⚠️ 必做

> **这是任务完成的最后一步，不可遗漏。** 只有移动到 `completed/` 后，任务才被视为正式完成。

将文件从 `pending/P{x}-批次{N}/` 移动到 `completed/`：

```
mv tasks/pending/P0-批次1/TASK-0101-全局快捷键引擎.md tasks/completed/
```

**自检**：确认文件已不在 `pending/` 中，且已出现在 `completed/` 中。

---

## 四、文件修改冲突预防

### 4.1 文件锁定声明

当任务涉及修改共享关键文件时，在任务文件中声明：

```markdown
### 🔒 文件锁定声明

本任务实施期间，以下文件正在被修改，其他 AI 请避免同时修改：

- `ChatOrchestrator.cs` — 新增日志记录逻辑
- `WebViewBridge.cs` — 新增 3 个消息类型
```

### 4.2 最小化改动原则

- 新增功能优先**新建文件**而非修改现有文件
- 对现有文件的修改尽量**追加**而非**重写**
- 使用**扩展方法/partial class/接口**保持松耦合

### 4.3 冲突热区文件

以下文件被多个任务共享修改，需特别注意：

| 文件                  | 涉及任务                               | 协调策略                                     |
| --------------------- | -------------------------------------- | -------------------------------------------- |
| `MainWindow.xaml.cs`  | 0101(热键), 0201(剪贴板), 0303(隐私)   | 各任务添加独立方法，在 Loaded 中按需调用     |
| `WebViewBridge.cs`    | 几乎所有任务                           | 每个任务在末尾追加新消息类型，不修改现有代码 |
| `ChatOrchestrator.cs` | 0202(记忆), 0203(审计), 0301(后台任务) | 使用 wrapper 方法包装，不修改原有方法体      |
| `AppSettings.cs`      | 0101(热键), 0303(隐私)                 | 在类末尾追加新属性                           |
| `types/index.ts`      | 0103(组件), 所有前端任务               | 在文件末尾追加新类型块，用注释区分           |
| `ChatView.vue`        | 0103(组件)                             | 新面板通过 Tab/抽屉切换接入                  |

---

## 五、代码规范

### 5.1 C# 后端

```csharp
// ✅ 良好的实践
public class HotkeyManager : IDisposable
{
    private readonly LocalLogger _logger;

    /// <summary>热键触发回调</summary>
    public event Action<string, string?>? HotkeyTriggered;

    public async Task<bool> RegisterAsync(HotkeyBinding binding)
    {
        try { /* ... */ }
        catch (Exception ex) { _logger.Error($"注册热键失败: {ex.Message}"); return false; }
    }
}

// ❌ 避免的做法
// - 不要使用 Console.WriteLine，使用 LocalLogger
// - 不要硬编码配置值，使用 AppSettings
// - 不要同步阻塞 UI 线程
```

### 5.2 TypeScript 前端

```typescript
// ✅ 组件模板
<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useBridge } from '../composables/useBridge'
import type { ClipboardEntry } from '../types'

const bridge = useBridge()
const entries = ref<ClipboardEntry[]>([])
const loading = ref(false)

// 分页
const page = ref(1)
const pageSize = 20

async function loadEntries() {
  loading.value = true
  bridge.send('clipboard_history_query', { page: page.value, pageSize })
}

onMounted(() => loadEntries())
</script>

// ❌ 避免
// - 不要使用 any 类型
// - 不要直接操作 DOM，使用 Vue 响应式
// - 不要使用 var，使用 const/let
```

### 5.3 Bridge 消息命名约定

```
{模块}_{动作}          → 请求   (JS→C#)
{模块}_{动作}_result   → 响应   (C#→JS)
{模块}_{名词}          → 推送/通知 (C#→JS)

例：
clipboard_history_query    → 查询剪贴板历史
clipboard_history_result   → 返回结果
clipboard_new_entry        → 推送新条目
privacy_mode_toggle        → 切换隐私模式
privacy_mode_status        → 推送状态
```

---

## 六、质量检查清单

每个任务完成前必须通过以下检查：

### 编译检查

- [ ] C# 后端 `dotnet build` 无错误无警告
- [ ] 前端 `npm run build` 无编译错误
- [ ] MCP 服务器 `npm run build` 成功

### 功能检查

- [ ] 验收标准中的每一项都已验证
- [ ] 新功能不影响现有功能（回归测试）
- [ ] 异常场景有 try-catch 保护

### 代码检查

- [ ] 无硬编码的密钥、路径等
- [ ] 日志记录充分（关键操作和错误）
- [ ] 注释覆盖复杂逻辑

### 文档检查

- [ ] 任务文件的验收记录已更新
- [ ] 新增的 Bridge 消息类型已在文件中记录
- [ ] 完成摘要包含所有新增/修改的文件列表

---

## 七、依赖关系图

```
批次1（基础设施，可完全并行）
├── TASK-0101 全局快捷键引擎     ── 无依赖
├── TASK-0102 SQLite 数据层       ── 无依赖
└── TASK-0103 前端组件扩展        ── 无依赖

批次2（核心体验，批次1完成后可并行）
├── TASK-0201 智能剪贴板          ── 依赖: 0102, 0103
├── TASK-0202 长期记忆系统        ── 依赖: 0102
└── TASK-0203 安全审计与日志      ── 依赖: 0102, 0103

批次3（智能化，批次1完成后可并行，部分依赖批次2）
├── TASK-0301 智能通知与后台任务  ── 依赖: 0103
├── TASK-0302 智能文件搜索增强    ── 无依赖（独立 MCP）
└── TASK-0303 隐私模式全局开关    ── 无依赖

批次4（高级交互）
├── TASK-0401 自动化工作流录制    ── 依赖: 0101
└── TASK-0402 故障排查知识库      ── 无依赖（独立 MCP）

批次5（可选，完全独立）
├── TASK-0501 MCP商店             ── 无依赖
├── TASK-0502 邮件日程            ── 无依赖
├── TASK-0503 会议转写            ── 无依赖
├── TASK-0504 跨设备同步          ── 无依赖
├── TASK-0505 虚拟滚动            ── 无依赖
└── TASK-0506 window-manager 拆分 ── 无依赖
```

### 推荐的并行分配策略

| AI Agent | 批次1         | 批次2         | 批次3         | 批次4       |
| -------- | ------------- | ------------- | ------------- | ----------- |
| Agent A  | 0101 热键引擎 | 0201 剪贴板   | 0301 通知     | 0401 工作流 |
| Agent B  | 0102 SQLite   | 0202 长期记忆 | 0303 隐私     | —           |
| Agent C  | 0103 前端组件 | 0203 审计日志 | 0302 文件搜索 | 0402 诊断   |

---

## 八、常见问题

### Q: 任务之间有冲突怎么办？

A: 优先完成依赖链上游的任务。对共享文件的修改，参考第四节的协调策略。如果发现未预见的冲突，在任务文件中记录并通知其他 AI。

### Q: 发现任务描述有误或不够详细怎么办？

A: 直接在任务文件中补充或修正，在修改处用 `<!-- 修订: 原因 by AI-X, 日期 -->` 注释标注。

### Q: 任务做到一半发现需要额外的依赖怎么办？

A: 在任务文件头部添加新发现的依赖，并评估是否需要先完成依赖。如果依赖是小改动（<30分钟），可以一并完成并在摘要中说明。

### Q: 新增文件应该放在哪里？

A: 严格按照 PROJECT.md 中的目录结构。C# 新增服务放 `Services/`，新增模型放 `Models/`，前端新组件放 `components/`，新增 MCP 项目放 `src/mcp-{name}/`。

### Q: 如何处理构建脚本更新？

A: 如果新增了 MCP 服务器，需要同步更新 `start-aichat.bat`（新增构建步骤）和 `config/mcp-servers.json`（注册服务器）。
