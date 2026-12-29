# Deutsch Video Lab 本地流水线

在 Apple Silicon Mac 上运行。**默认仅需免费公开的 YouTube 频道源（零 API 费用、零 X Cookie）**：每个新视频自动同时产出两课——视频德语简介生成 **Reading（精读）**，视频逐词德语字幕生成 **Listening（精听）**。Codex 负责分句和语言分析，Python 根据原始时间戳对齐并校验。仅发布课程、语法库和目录。

## 安装与检查

在 `pipeline/` 下使用 Python 3.13、uv、ffmpeg、已登录的 codex 和 moe。

```sh
uv sync
uv run pytest -v
uv run dvl-pipeline --help
uv run dvl-pipeline status
uv run dvl-pipeline x-auth-help
```

可选的本地语音识别用 `uv sync --extra whisper` 安装。后续需要 ASR 时用 `uv run --extra whisper dvl-pipeline …` 或直接执行 `.venv/bin/dvl-pipeline`，以免同步时移除可选依赖。首次识别会下载模型权重。字幕和音频仅存于临时目录，成功或报错后均清理。不会下载视频画面。

## 试运行

```sh
uv run dvl-pipeline run --youtube-only --max-items 1 --dry-run
uv run dvl-pipeline run --x-only --max-items 1 --dry-run
uv run dvl-pipeline run-video "$YOUTUBE_ID" --dry-run --drop-example
uv run --extra whisper dvl-pipeline run-video "$YOUTUBE_ID" --force-asr --dry-run
uv run dvl-pipeline run-tweet --id "$TWEET_ID" \
  --url "https://x.com/UlrichSiegmund/status/$TWEET_ID" \
  --date 2026-12-16 --text "$GERMAN_TEXT" --dry-run
```

- `--dry-run` 仍需来源、Codex 和 MoEngine 读取权限。Codex 接收德语原文、语法摘要和校验反馈。模拟发布首先读本地结果，缺项再读线上 KV，仅写 `output/content/**/*.json` 和独立的 `output/state.sqlite`。设置新的 `DVL_OUTPUT_DIR` 可以开始全新试运行。
- 正式发布前检查模拟结果。去掉 `--dry-run` 后将写入 `deutschlab`。无来源限制的 `run` 处理两个平台。`--max-items` 限制本轮总任务数。目录按来源日期倒序，同日沿用期号，跨到更新日期时递增。
- `--drop-example` 从目录移除示例课，清除其语法例句，保留真实课程复用的规则。不会删除单课 KV 或重用已占用的编号。
- 每次依次写入和回读 `content/lesson/<id>`、`content/grammar-rules`、`content/index`。每个值须小于 1 MiB。KV 无跨键事务，请让同一应用仅运行一个发布进程。

## 来源与恢复

- 默认频道为 [Ulrich Siegmund](https://www.youtube.com/@ulrichsiegmund7949)。优先取德语人工字幕，其次取 yt-dlp 的 JSON3 逐词字幕，最后尝试字幕 API 的德语自动字幕。确认没有可用字幕或指定 `--force-asr` 时提取纯音频供 mlx-whisper 识别。
- JSON3 按词的实际起点展开，跨字幕行消除滚动显示产生的重叠。遇到句末标点、至少 0.7 秒的停顿或约 16 个词时切分，同时保留常见德语缩写和日期。缺少逐词时间时保留整条字幕，结束时间最晚取下一条的起点。
- 精听超过 80 个单元时，Codex 每批最多分析 60 个单元，沿用原编号和前面各批新增的语法规则。课程标题和主题取自第一批。中途超时后，SQLite 会保留已完成的批次，输入和语法目录未变时可以续跑。
- X 通过 [TwitterAPI.io](https://docs.twitterapi.io)（`GET /twitter/user/last_tweets`）只读获取 `@UlrichSiegmund` 最新推文，**无需登录个人 X 账号或 Cookie，零封号风险**。把 API Key 存为纯文本（或 JSON `{"api_key":"…"}`）到 `~/.config/deutsch-video-lab/twitterapi_key` 并设权限 `chmod 600`；也可用 `DVL_TWITTERAPI_KEY_FILE` 或 `DVL_TWITTERAPI_KEY` 覆盖。不要提交密钥。引用帖去掉链接和提及后至少需三个词，正文保留原样。手动 `run-tweet` 无需 API Key。
- 默认状态库为 `~/.local/share/deutsch-video-lab/state.sqlite`，用 `DVL_STATE_DB` 覆盖。按平台和来源 ID 去重。下次 `run` 从已有原文、字幕、分析或课程继续，跳过已完成的任务。重复指定已完成 ID 不会重发。
- `status` 显示来源及任务状态。X 出现 `authorization_required` 时请在浏览器更新会话，YouTube 仍会处理。网络或工具暂时失败记为 `retry_pending`。德语词序匹配率下限为 92%，允许最多 50 毫秒的字幕交叠。校验失败会反馈给 Codex，最多再试两次。仍失败则进入 `needs_review`，检查后可显式重跑对应 ID。批次中任一来源或任务失败会返回非零退出码。

## 定时发布

```sh
uv run dvl-pipeline install-launchd --interval-minutes 120
uv run dvl-pipeline uninstall-launchd
```

安装会启用**正式发布**。LaunchAgent 文件为 `~/Library/LaunchAgents/top.deutschlab.pipeline.plist`，日志在 `~/Library/Logs/deutsch-video-lab/`。使用安装时的虚拟环境，请保留项目目录。定时任务建议使用 Cookie 文件，凭据内容不会写入 plist。
