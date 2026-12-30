# Lingua Lab

**开源、可自托管的任意语种精听与精读学习日志。**

[English](README.md) | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Self-Hosted](https://img.shields.io/badge/Self--Hosted-Docker%20%7C%20Host-111111)
![Stack](https://img.shields.io/badge/Stack-Astro%20%C2%B7%20Svelte%205%20%C2%B7%20FastAPI%20%C2%B7%20SQLite-555555)

Lingua Lab 将经典德式报刊排版美学（*Zeitung* 衬线阅读版面）与刻意练习方法结合起来：**四模式精听训练**、**校对级听写 Diff**、**FSRS 间隔重复生词本**与**语境化语法挖空练习**。把你真正想学、想看的 YouTube 视频、播客、网页文章、本地音频或纯文本导入自己的私密站点，在个人电脑、VPS 或 NAS 上轻松部署。

![Lingua Lab — 报刊首页视图](docs/images/today.png)

---

## ⚡ 懒人一键搭建：复制给你的 AI Agent（3 分钟搞定）

用 **Claude Code、Codex、Cursor、Antigravity、Windsurf 或 OpenCode** 打开本仓库，复制下面任意一段话，Agent 就会按 [AGENT_SETUP.md](AGENT_SETUP.md) 引导完成搭建。

### 方式一 · 通用提示词，复制即用

```text
请阅读 AGENT_SETUP.md，全程用中文帮我搭建 Lingua Lab。
先检测本机可用的 AI 工具，再一次性问我四个搭建问题，让我自己选择 AI 服务商/模型，并让我自己挑选想订阅的 YouTuber / 播客 / 精读材料（或者按我的兴趣推荐几个候选让我勾选）。
启动网站，添加示例课，只导入和订阅我确认的创作者与素材，最后验证并发给我首页和工作室的链接。
```

### 方式二 · 一句话搭建日语 N3–N2 学习站

```text
请按 AGENT_SETUP.md 在本机搭建一个名为「日本語ラボ」的日语 N3–N2 精听精读站，副标题为「精読・精聴ジャーナル」，用中文讲解，让我自己选择 AI 引擎与模型，并让我挑选想订阅或导入的日语 YouTuber、视频或博客文章。
```

> **全程不强迫任何默认模型或素材。** 学习语种、部署位置、AI 服务商与模型、以及要订阅的创作者全部由你自主决定；体验内置示例课无需配置 AI。

---

## 核心特性

| 精读工作台（日语 `<ruby>` 振假名与外部词典） | 四模式精听（校对级听写 Diff） |
| :---: | :---: |
| ![精读工作台](docs/images/reading.png) | ![精听与听写 Diff](docs/images/listening.png) |

### 报刊级排版与多语种界面
- **六种界面语言，动态报头** — 自托管界面支持中文（`zh`）、英语（`en`）、日语（`ja`）、法语（`fr`）、西班牙语（`es`）和德语（`de`）。报头与副标题随学习语言自动切换，导航与控制区保持母语显示（例如用中文界面学习 **日本語ラボ**、**Deutsch Lab**、**Français Lab**、**Español Lab** 或 **English Lab**）。
- **全语种统一衬线排版** — 拉丁字母与中日文均采用协调的报刊衬线字体栈。
- **5 种内置语种 + 可扩展语言配置** — 开箱支持 **德语（`de`）**、**英语（`en`）**、**日语（`ja`）**、**法语（`fr`）**、**西班牙语（`es`）**；可通过 `profiles/<code>.json` 或 **管理 → 站点设置 → 语言配置** 扩展任意语种（详见[语言配置指南](SELF_HOSTING.md#language-profiles-and-study-aids)）。

### 四模式精听训练（Listening Studio）
- **`LISTEN`（精听）** — 分句播放、倍速控制、精准跳转、单句循环与重点句收藏（`★`）。
- **`DICTATE`（听写）** — 校对级逐词/逐字 Diff 对比，内置语种感知分词（对日语等无空格语种自动启用 `Intl.Segmenter`）、可选大小写敏感（如德语名词大写）、特殊字符快捷输入条（`ä ö ü ß`、`é è ç œ`、`ñ ¿ ¡`）与法/西语重音提示（可切严格模式）。
- **`SHADOW`（跟读）** — 倍速调节与单句自动循环跟读。
- **`RETELL`（复述）** — 隐藏原文，仅展示本句骨架关键词辅助主动输出。

### 报刊级精读工作台（Intensive Reading）
- **专注阅读版面**，默认以点阵遮罩隐藏对译，按需展开。
- **行内词汇与语法标注** — 点击即查词形变化、释义与搭配，一键收入个人 FSRS 生词本；语法注释与全站语法库联动。
- **日语 `<ruby>` 振假名开关（`G`）** — 振假名精准标于汉字上方且保留送假名；关闭后 FSRS 复习卡片正面同步隐藏读音。
- **干净无冗余** — 不堆砌杂乱音标或机械浏览器朗读；支持直达权威外部词典（DWDS、Duden、Jisho 等）与 Forvo 原声发音。

### FSRS 生词本与语法挖空练习
- **账号独立的 FSRS 间隔重复词库**（`Again / Hard / Good / Easy`），完整保留原句、译文、命中词形、读音、搭配与个人笔记。
- **词性/冠词自测** — 德/法/西语名词自动标注 `M`/`F`/`N`；复习时按 `M` 隐藏冠词自测（`___ Treffpunkt` → `der Treffpunkt`）。
- **Anki 导出** — 支持按筛选条件导出 `.tsv` 文件。
- **语法索引库** — 按语种专属语法分类管理，支持三态掌握度（`未掌握 / 关注 / 已掌握`）、听写错题关联与语境挖空测试。

### 5 种素材来源 + 后台自动订阅
1. **YouTube 视频** — 支持人工/自动字幕、手动粘贴 SRT/VTT 或回退 Whisper ASR；基于 `json3` 逐词时间戳对齐语音停顿，自动过滤 `[音楽]`、`[Music]` 等音效标签，并支持导入前预检时长与字幕轨道。
2. **网页文章** — 使用 `trafilatura` 自动提取正文生成精读课。
3. **纯文本 / Markdown** — 直接粘贴文章、文稿或教材段落。
4. **本地音频上传** — 支持 MP3、M4A、WAV、OGG、OPUS、WebM、FLAC（HTTP `Range` 分片流式播放），配合 Whisper ASR 或 SRT/VTT。
5. **播客 RSS 与自动订阅** — 导入单集播客，或订阅 YouTube 频道（`@handle` / 链接）、RSS 精读源和播客 RSS，由后台 Worker 定时更新。

### Web `/studio` 管理台与多用户隔离
- 在浏览器中完成 YouTube 预检、任务队列查看、一键打开成品课、失败重试、订阅管理、`cookies.txt` 上传与 AI 配置。
- 内置 `scrypt` 认证与 HTTP-only Cookie，默认关闭开放注册（`ALLOW_REGISTRATION=false`），支持站长签发限次/限时**邀请码**。成员共享课程库，学习进度、词库和语法状态按账号严格隔离；可通过 `PUBLIC_READ` 自由切换公开只读或完全私有。

![Lingua Lab — 自托管 /studio 管理台](docs/images/studio.png)

---

## 通用 AI 引擎（全主流兼容，无默认模型）

Lingua Lab 原生支持主流 AI API 与本地 CLI，且**不预填任何默认模型**——`LLM_MODEL` 与 `ASR_MODEL` 默认为空，快捷地址预设只填 Base URL、绝不覆盖模型输入，完全由你指定使用的模型。

| 引擎类型 | `LLM_PROVIDER` | Docker | 宿主机 | 说明 |
| --- | --- | :---: | :---: | --- |
| **OpenAI 兼容 API** | `openai` | 支持 | 支持 | 兼容 OpenAI、DeepSeek、OpenRouter、Groq、xAI、Ollama、vLLM 等任意 `/v1/chat/completions` 接口 |
| **Anthropic Claude API** | `anthropic` | 支持 | 支持 | 原生 Claude Messages API（`/v1/messages`，`x-api-key`） |
| **Google Gemini API** | `gemini` | 支持 | 支持 | 原生 Gemini API（`/models/{model}:generateContent`，`x-goog-api-key`） |
| **本地 Codex CLI** | `codex` | — | 支持 | 调用宿主机已登录的 ChatGPT/Codex 订阅（`codex exec`，无需额外 API 费；模型选填） |
| **本地 Claude Code CLI** | `claude` | — | 支持 | 调用宿主机已登录的 Claude 订阅（`claude -p`，无需额外 API 费；模型选填） |

> 语音识别（ASR）为可选项：默认「仅字幕」模式开箱即可使用；需要转写无字幕音频时，可配置兼容 OpenAI 的 Whisper API（OpenAI、Groq、自托管 Speaches 等）或本地 `faster-whisper`，详见 [SELF_HOSTING.md](SELF_HOSTING.md#6-asr-speech-to-text-recipes)。

---

## 3 分钟快速开始（Docker Compose）

### 环境要求
- 已安装 Docker 与 Docker Compose v2.24+（`docker compose`）
- 体验示例课无需任何 API Key；准备导入自己的素材时，再到 `/studio` 配置偏好的 AI 服务商与模型即可。

### 1. 克隆仓库并准备配置

> 旧版若使用宿主机 `./data` 目录挂载，请先[迁移原有数据](SELF_HOSTING.md#migrating-from-a-host-directory)。

```bash
git clone https://github.com/WusLee-yz/lingua-lab.git
cd lingua-lab
cp .env.example .env
chmod 600 .env
```

保留 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 为空即可使用网页初始化向导（可在 `.env` 设置 `SETUP_TOKEN`，或留空让服务端自动生成一次性令牌）。如需跳过向导，请在首次启动前**同时设置** `ADMIN_USERNAME` 与 `ADMIN_PASSWORD`（至少 8 位）。

> **谁能查看课程？** 新站点默认需要登录才能阅读课程、播放音频。个人使用时，首次启动前请在 `.env` 中设置 `PUBLIC_READ=false`。已有站点请在「工作室 → 站点设置」取消勾选「允许访客阅读」并保存。已保存的站点设置优先于环境变量。

### 2. 启动容器

```bash
docker compose up -d
```

默认仅监听宿主机本地回环地址（`BIND_HOST=127.0.0.1`，`PORT=8080`）。公网部署推荐保持该绑定，将 `Caddyfile.example` 复制为 `Caddyfile`，在 `.env` 中设置 `SITE_DOMAIN` 与 `COOKIE_SECURE=true`，然后启动自动 HTTPS：

```bash
docker compose --profile https up -d
```

域名解析、防火墙与 Nginx 替代方案详见 [Caddy HTTPS 部署指南](SELF_HOSTING.md#3-automatic-https-with-caddy-recommended)。

### 3. 完成初始化

1. 访问 `http://127.0.0.1:8080/login?mode=setup`（或 HTTPS 域名下的 `/login?mode=setup`）。
2. 先选择**学习语言**与**母语**，确认报头，保持勾选**自动添加示例课程**即可开箱体验。
3. 输入 `SETUP_TOKEN`（自动生成时可通过 `docker compose exec -T lingualab cat /data/.setup_token` 私密查看）并创建站长账号。
4. 进入 `/studio → 站点设置` 配置你选择的 AI 提供商与模型，即可在 **导入** 与 **订阅** 中添加个人学习素材。

<details>
<summary>备份与恢复 Docker 数据卷</summary>

在仓库根目录执行。完整备份会短暂停止应用；请妥善私密保管备份归档与 `.env`。

```bash
(
  set -e
  umask 077
  mkdir -p "$HOME/lingualab-backups"
  archive="$HOME/lingualab-backups/$(date +%Y%m%d-%H%M%S).tar.gz"
  docker compose stop lingualab
  trap 'docker compose start lingualab' EXIT
  docker run --rm -v lingualab_data:/data:ro alpine:3 \
    sh -ec 'test -s /data/app.db && tar -czf - -C /data .' > "$archive"
  tar -tzf "$archive" >/dev/null
  echo "$archive"
)
```

仅在尚未创建 `lingualab_data` 卷的新环境中恢复（将 `YYYYMMDD-HHMMSS.tar.gz` 替换为实际文件名）：

```bash
(
  set -e
  docker compose create --build --no-recreate lingualab
  (
    cd "$HOME/lingualab-backups"
    docker run --rm -v lingualab_data:/data -v "$PWD":/backup:ro alpine:3 \
      sh -ec 'test ! -e /data/app.db
              tar -xzf /backup/YYYYMMDD-HHMMSS.tar.gz -C /data
              test -s /data/app.db'
  )
  docker compose run --rm --no-deps --user root --entrypoint chown lingualab -R lingualab:lingualab /data
  docker compose up -d
)
```

在线数据库快照与旧版迁移步骤详见[备份与恢复指南](SELF_HOSTING.md#9-backup--restore)。

</details>

---

## 架构概览

```text
+-----------------------------------------------------------------------+
|                   静态前端（Astro + Svelte 5）                        |
|   Today · Reading · Listening · Vocabulary (FSRS) · Grammar · Archive |
|                   /login（认证/初始化）· /studio（管理台）             |
+-----------------------------------+-----------------------------------+
                                    |  REST API (/api/*)
                                    v
+-----------------------------------------------------------------------+
|                 自托管后端（FastAPI + Uvicorn）                       |
|  - SQLite WAL（/data/app.db）：用户、会话、邀请码、课程、个人进度、    |
|    订阅源、异步任务与站点配置                                         |
|  - 支持 Range 请求的媒体流（/api/media/<id>）                         |
|  - 后台异步 Worker：yt-dlp、trafilatura、RSS/播客、Whisper ASR、       |
|    通用 LLM 适配器（OpenAI / Anthropic / Gemini / Codex / Claude CLI） |
+-----------------------------------------------------------------------+
```

- **持久化存储** — Docker 命名卷 `lingualab_data` 挂载于 `/data`，集中存放 SQLite、音频、自定义语言配置与可选 YouTube Cookie。
- **多架构镜像** — 原生支持 `linux/amd64` 与 `linux/arm64`（x86 VPS、ARM 云主机、树莓派、NAS）。
- **向后兼容** — 运行时通过 `GET /api/config` 自动探测后端，并兼容旧版 Schema v1 / MoEngine 静态部署（详见 [SCHEMA.md](SCHEMA.md)）。

---

## 本地开发

```bash
# 1. 前端（Node.js 24+）
npm ci
npm run check && npm test
npm run build        # 构建静态产物到 dist/

# 2. 自托管后端（Python 3.13+ 与 uv）
cd server
uv sync
uv run pytest -v
HOST=127.0.0.1 PUBLIC_READ=false DATA_DIR=./data STATIC_DIR=../dist PROFILES_DIR=../profiles uv run lingualab-server
```

更多本地热更新开发（`npm run dev`）、新增语种与测试命令见 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 文档导航

| 文档 | 内容说明 |
| --- | --- |
| [AGENT_SETUP.md](AGENT_SETUP.md) | 供 AI 编程 Agent 自动交互式搭建 Lingua Lab 的完整操作手册 |
| [SELF_HOSTING.md](SELF_HOSTING.md) | VPS/NAS 规格、Docker Compose、Caddy/Nginx HTTPS、LLM 与 ASR 配置、YouTube `cookies.txt` 与代理、邀请码多用户与备份恢复 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 新增语言配置（`profiles/<code>.json`）、本地开发、测试套件与 PR 规范 |
| [SCHEMA.md](SCHEMA.md) | Schema v2 多语种数据结构与 Schema v1 向后兼容规范 |

---

## 版权与合理使用声明

Lingua Lab 是一款开源、自托管的个人语言学习工具。

- 内置示例课采用原创文本。英语精听配有 19 秒的 AI 合成朗读和逐句时间标记。新增示例的讲解跟随建站时选择的母语，支持中、英、德、日、法、西六种语言，其他母语用英语讲解。已保存的课程保留原有讲解。
- 本项目不分发、不内置任何受版权保护的第三方视频、播客或文章。在自有实例中导入外部链接、音频或文本时，请自行确保符合适用法律法规及目标平台服务条款。

---

## 开源协议

基于 [MIT License](LICENSE) 开源发布。
