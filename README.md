# dsh-skill-observatory · 技能使用观测面板

> **Which skills actually get used? Which are dead weight? Where do they fail?**
> 一个装进 **DeepSeek Harness** 侧边栏的观测面板，把「技能有没有被用、用了几次、哪里失败」变成能看见的数字。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![DSH Plugin](https://img.shields.io/badge/DSH-plugin-blue)](https://skillhub.cn/plugins)

---

## 为什么需要它

Agent 技能库越大越难管：

- 装了 50 个技能，**根本不知道哪些在被用**
- 某个技能悄悄失败，直到你手动试才发现
- 想删「没用的技能」，但没有数据支撑，只能凭感觉
- token 花在哪、哪些技能在吃预算，全是个谜

这个插件读你自己的会话记录，把上面这些**全部变成可看的数字**——不联网、不上传、纯本地。

## 功能（6 个面板）

| 面板 | 看什么 |
|---|---|
| **概览** | 今日 / 7 天调用数、成功失败、成功率、**自动匹配 vs 用户点名** |
| **热力表** | 每个技能被调用多少次（条形图），直观看出头部与长尾 |
| **📈 趋势** | 近 N 天逐日调用柱状图（含 0 调用日，能看出「哪几天完全没用」） |
| **🩺 健康度** | 按技能规范分级（A/B/C/F）、签名状态、内置 vs 自建拆分 |
| **⚠️ 失败归因** | 失败清单 + 按规则归因 + **修复建议**；已修复的自动隐藏 |
| **🕳 从未调用** | 闲置技能清单（用于决定保留 / 合并 / 归档） |

## 安装

### 方式 A：在 DSH 内装（推荐）

装好 [SkillHub 的 Plugin 商店](https://skillhub.cn/plugins) 后，在 Harness「设置」上方进入 Plugin 广场搜索 `skill-observatory` 一键安装。

### 方式 B：手动 link

在 `~/.dsh/profiles/desktop/package.json` 里：

```json
{
  "dependencies": {
    "dsh-skill-observatory": "link:/path/to/dsh-skill-observatory"
  },
  "dsh": { "profile": { "bundles": [ "dsh-skill-observatory" ] } }
}
```

重启 DSH GUI → 右侧边栏出现「**技能观测**」页签。

## 数据从哪来

```
~/.dsh/sessions/**/session.v4.jsonl.zstd     ← DSH 自己写的会话记录（多帧 zstd）
        ↓  collector（本机脚本，解析 tool/call + 用户点名）
   skill_usage.json（缓存）
        ↓  本插件 host 半：GET /api/skill-observatory/stats
   Sidebar「技能观测」页签（client 半）
```

**隐私**：全程只读本地文件，**没有任何网络请求**，数据不出本机。

## API（仅监听回环地址）

| 端点 | 说明 |
|---|---|
| `GET /api/skill-observatory/stats?days=7&force=1` | 统计数据（缓存 120 秒，`force=1` 强制重采） |
| `GET /api/skill-observatory/refresh` | 强制重采，返回 `{ok,error,at}` |
| `GET /api/skill-observatory/health` | 自检：node / 采集器 / JSON / 上次运行 / 错误 |

## 采 集器（可选）

插件需要一个**采集器**把 `.jsonl.zstd` 转成统计 JSON。仓库不含采集器实现（它依赖你本机的技能目录布局），
用环境变量指向你自己的：

```bash
DSH_SKILL_OBSERVATORY_COLLECTOR=/path/to/your/collector.js
```

未配置时用**插件内置**的 `collector/collect.cjs`（只依赖 `~/.dsh/sessions` 与 Node 内置模块），开箱即用。

**无 `pack.json` 时的行为**（绝大多数用户）：

| 面板 | 有无 pack.json |
|---|---|
| 概览 / 热力表 / 趋势 / 失败归因 | ✅ 都能用（纯会话统计） |
| 健康度分级 | ⚠️ 需要 `pack.json` 台账；没有时显示 0（分级是你自己的规范体系，非通用） |
| 从未调用 | ✅ 可用（扫 `~/.dsh/skills` 得到技能清单） |

想启用健康度：把 `pack.json` 放到插件根目录，或用 `DSH_SKILL_OBSERVATORY_PACK=/path/to/pack.json`。


## 截图

> 待补：请把面板截图放到 `docs/screenshot.png` 并在此引用。

## 路线图

- [ ] 单技能下钻（点技能看每次调用时间 / 会话 / 结果）
- [ ] 会话维度视图（一轮任务用了哪些技能）
- [ ] 导出 CSV / JSON
- [ ] 内置通用采集器（不再需要外部脚本）

## 兼容性

- DSH **>= 0.2.0-rc.1**
- 平台：Web（Windows / macOS / Linux）
- 依赖的 DSH 客户端侧栏接口：`sidebarRightTabs` + `slots`

## License

[MIT](./LICENSE) © 2026 Kenneth Cheung
