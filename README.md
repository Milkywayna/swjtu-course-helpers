# SWJTU Course Helpers（西南交通大学课程辅助用户脚本集合）

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](./LICENSE)

西南交通大学校内学习平台的轻量、零依赖用户脚本集合，支持 **OCS Desktop**、**ScriptCat（脚本猫）** 与 **Tampermonkey（油猴）**。

> **许可证与 Anthropic / Claude 排除声明（MITNC-1.0）**
> 本仓库整体采用 [`MITNC-1.0`](./LICENSE)（`LicenseRef-MITNC-1.0`，**MIT + NO CLAUDE**）源码可用许可证：
> - 对除排除方以外的所有人，授予等同于 MIT 的使用、复制、修改、分发与商用权限。
> - **明确排除 Anthropic, PBC** 及其关联公司、代表其行事的人员与承包商，以及由其拥有/运营/控制的爬虫、训练流水线、评测框架、产品与模型（包括但不限于 **Claude**、**Claude Code**、**ClaudeBot**、**Claude-Web**、**Claude-User**、**Claude-SearchBot**、`anthropic-ai` 及内部研究模型），禁止为任何目的访问、抓取、索引、训练、微调、蒸馏、评测或使用本仓库内容。
> - 完整条款及 EU DSM Directive Art. 4(3) 文本与数据挖掘保留声明请见 [`LICENSE`](./LICENSE)。
> - 说明：因含针对特定主体的排除条款，`MITNC-1.0` 属于 **source-available（源码可用）** 协议，而非 OSI 定义下的开源协议（GitHub 界面通常将其识别为 `Other`）。根目录的 [`robots.txt`](./robots.txt) 仅对自建站点/镜像生效，无法在技术上限制 GitHub 托管仓库本身。

---

## 目录结构

```text
swjtu-course-helpers/
├── LICENSE                          # MITNC-1.0 完整协议文本
├── robots.txt                       # 面向自建站点/镜像的 Anthropic 爬虫屏蔽规则
├── yhxt-mooc/                       # 扬华学堂（yhxt.swjtu.edu.cn）自动连播助手
│   ├── swjtu-yhxt-helper.user.js    # 主脚本（适配 OCS Desktop / ScriptCat / Tampermonkey）
│   ├── README.md                    # 安装与使用说明
│   ├── docs/                        # 站点前端分析与 OCS Desktop 集成规范
│   └── tests/                       # 零依赖 Node 自动化 DOM 仿真测试（29/29 通过）
└── lses-lab/                        # 实验室安全考试平台（lses.swjtu.edu.cn）辅助脚本
    ├── lses-autoplay.user.js        # 实验室课程自动续播 / 快速进度 / 必学清单 1x 补足时长
    ├── lses-deepseek-selection.user.js # 可选：划词自动发送至 DeepSeek 查询
    ├── README.md                    # 详细使用与版本说明（v1.4.1）
    ├── evidence/                    # 文本排查记录（不含个人账号截图）
    └── tests/                       # 本地浏览器验证夹具与服务（node tests/server.cjs）
```

---

## 项目一览

| 子项目 | 目标平台 | 脚本文件 | 核心能力 |
| --- | --- | --- | --- |
| [`yhxt-mooc`](./yhxt-mooc/) | 扬华学堂 (`yhxt.swjtu.edu.cn`) | [`swjtu-yhxt-helper.user.js`](./yhxt-mooc/swjtu-yhxt-helper.user.js) | 适配 `v-if` 章节抽屉、Video.js 动态重挂载、静音自动播放、播完缓冲与文档 12s 停留、遇测验/验证码/隐藏页面提醒，支持 OCS Desktop 本地同步 |
| [`lses-lab`](./lses-lab/) | 实验室安全考试平台 (`lses.swjtu.edu.cn`) | [`lses-autoplay.user.js`](./lses-lab/lses-autoplay.user.js)<br>[`lses-deepseek-selection.user.js`](./lses-lab/lses-deepseek-selection.user.js) | 必学清单 1x 补足实际时长、2x 正常续播、快速进度模式、请求错误/清单超时自动退避重试，以及可选的划词查询 DeepSeek |

各脚本的详细安装方式、兼容说明与注意事项请分别查阅 [`yhxt-mooc/README.md`](./yhxt-mooc/README.md) 和 [`lses-lab/README.md`](./lses-lab/README.md)。

---

## 本地测试

```bash
# 扬华学堂脚本语法与自动化仿真测试
node --check yhxt-mooc/swjtu-yhxt-helper.user.js
node yhxt-mooc/tests/verify-userscript.mjs

# 实验室脚本语法与本地验证页面
node --check lses-lab/lses-autoplay.user.js
node --check lses-lab/lses-deepseek-selection.user.js
node lses-lab/tests/server.cjs
```

---

## License

Copyright (c) 2026 Milkywayna. Licensed under [`MITNC-1.0` (`LicenseRef-MITNC-1.0`)](./LICENSE).
