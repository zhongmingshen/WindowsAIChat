# TASK-0501 MCP 商店与包管理

> **批次**: 5（可选/前沿）| **优先级**: P2 | **预估工时**: 5-7 天
> **状态**: 🔲 待开始 | **负责人**: 待分配 | **依赖**: 无

---

## 概述

定义 MCP 包标准格式（`mcp-package.json`），实现本地包管理（从 Git URL 克隆安装、自动构建、注册配置），提供可视化商店界面浏览/安装/卸载。

## 核心工作

1. 定义 `mcp-package.json` 标准（name, version, tools, permissions, author）
2. C# 新增 `McpStoreService.cs`：Git clone → npm install → npm build → 注册 mcp-servers.json
3. 前端 `McpStorePanel.vue`：已安装包列表 + 安装新包入口
4. 与现有 McpPanel 的启停功能整合

## 当前替代方案

用户手动将 MCP 项目放在 `src/` 目录下并在 `mcp-servers.json` 中注册。
