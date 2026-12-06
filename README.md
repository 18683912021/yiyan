# 译言 · 实时与文字翻译助手

面向会议、课程、口述交流与日常阅读的多语言翻译工具。桌面端提供实时双语字幕、文字与文件翻译、术语和收藏；手机端按移动场景设计，仅采集麦克风，包含 Android 与 iOS 工程。后端统一管理账号、腾讯语音识别、翻译和记录。

开发默认使用本地服务，桌面发布包连接译言线上服务。实现边界和真机验收项见 [实施验收记录](backend/UPGRADE_V2.md)。

## 官网与桌面下载

[译言官网](https://yiyan.iyouzi.cc/) 使用仓库根目录的 `index.html` 和 `website-assets/`，无需构建。Nginx 的站点目录为 `/www/wwwroot/yiyan.iyouzi.cc/`，`/api/` 继续反代至后端。

首页实拍演示节选自美国地质调查局黄石火山观测站 2023 年 6 月的现场讲解，原片剪辑为 Liz Westby。片段采用原片 00:24.067 至 00:39.867 的画面和现场声音，封面取自同一段视频。字幕先通过译言识别和翻译，再按原声分句校对，以 WebVTT 随视频播放。[USGS 原片与公有领域标注](https://www.usgs.gov/media/videos/yellowstone-volcano-update-june-2023)

发布新版时，将 `installers/` 中的 Mac、Windows 安装包放入站点的 `downloads/`，使用首页下载链接中的版本化文件名。同步更新首页的版本、架构、文件大小及 `website-assets/SHA256SUMS-<版本>.txt`。先发布并校验下载文件和静态资源，最后替换 `index.html`。

## 翻译版开发

后端要求 Python 3.12。首次安装依赖、配置后迁移数据库：

```bash
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
# 首次复制配置；已有 .env 时保留原文件。
test -f .env || cp config.example.env .env
# 填写 .env 中 SMTP_HOST / SMTP_USER / SMTP_PASSWORD、TENCENT_ASR_APP_ID / SECRET_ID / SECRET_KEY、翻译密钥。
# SMTP_PASSWORD 使用发件邮箱授权码，不要提交密钥。
# LOCAL_DEV=true 使用本地 SQLite/内存 Redis；DATABASE_URL 可覆盖为隔离数据库。
.venv/bin/python -m alembic upgrade head
.venv/bin/python scripts/doctor.py
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8010
```

验证码注册、验证码登录和密码登录均保留。复制代码不会复制原服务的环境变量；注册邮箱可以是 163 等邮箱，`SMTP_*` 配置的是**发件服务**，不要求发件邮箱和注册邮箱属于同一家。未配置邮件时会明确禁用验证码入口，不能视为注册已经可用。补全 `.env` 后重启后端，真实投递仍需在注册页验证。

`doctor.py` 默认只读检查本地配置、数据库与迁移，不发邮件、不上传音频；缺项返回非零退出码。显式运行 `scripts/doctor.py --providers --smtp-login` 会连接真实 ASR 验证初始化、发送一条固定短文本验证翻译服务，并验证 SMTP 登录授权；仍不发送邮件。开发热更新可给 Uvicorn 加 `--reload`；修改环境配置后仍建议重启。当前实时会话仅支持一个 Uvicorn worker。

如果终端继承了失效代理，先修正代理，或明确在 `.env` 中设 `TRANSLATION_TRUST_ENV=false`、`ASR_TRUST_ENV=false` 直连；也可分别用 `TRANSLATION_PROXY`、`ASR_PROXY` 指定代理。所有路径保留 TLS 证书校验。部分 macOS Python 安装没有默认 CA，ASR/SMTP 会在未指定信任配置且系统证书库为空时加载 certifi；自定义证书可用 `ASR_CA_FILE` / `SMTP_CA_FILE`。数据库地址修改前确认旧数据位置，示例的 `data/translation.db` 是独立数据库，不会自动带入旧账号。

桌面依赖使用 pnpm 安装；已安装依赖后，`pnpm dev` 与 `npm run dev` 都可以启动：

```bash
cd desktop
pnpm install --frozen-lockfile
test -f .env.local || cp config.example.env .env.local
pnpm dev
# 或 npm run dev
```

启动前的 `predev` 会先运行 `scripts/check-backend.cjs`，直接检查所配置后端的 `/api/health` 和 `translation.v1` 协议，再检查原生依赖。后端不可达或响应不符时会停止启动并给出说明；它不会替你启动后端。请先保持后端终端运行，再启动桌面。开发代理遇到后端断开会返回结构化 503，页面可以重试。

`VITE_API_BASE_URL` 同时控制 HTTP API 和主进程翻译 WebSocket 的服务地址。开发默认 `http://127.0.0.1:8010`，正式构建默认 `https://yiyan.iyouzi.cc/api`。Windows 系统音频使用 WASAPI；macOS 14.2+ 使用 Electron 的原生 CoreAudio Tap 系统音频入口，无需先安装虚拟声卡，仍需系统授权。较早 macOS 可主动选择已配置的虚拟输入或麦克风。能力判断和合成输入测试不能证明实体音源已验收；最新检查仍在等待系统授权或设备返回，见 [macOS 系统音频与启动排查](docs/macOS系统音频与启动排查.md)。麦克风和系统音频是采集来源，不等于说话人识别。

修改 Electron 主进程、权限入口或启动配置后，需要完整退出应用并重新执行开发命令；仅刷新页面或 Vite 热更新不会替换正在运行的主进程。关闭窗口会保留托盘，不能代替退出。开发终端按 `Ctrl+C` 会请求正常退出，等待尾帧、识别和翻译收尾；若保存状态未确认，会提示返回导出或明确退出。启动器不再用固定短超时强杀 Electron，请等待退出完成。

常用验证命令：

```bash
cd desktop
pnpm typecheck
pnpm lint
pnpm test
pnpm build:app
pnpm test:e2e
```

`test:e2e` 使用独立临时数据库和测试账号，不发送邮件，也不读取真实会议音频；浏览器测试使用已安装的 Chrome。它验证页面和接口协作，不能替代真实 ASR/翻译质量及操作系统音频验收。后端测试在 `backend/` 执行 `.venv/bin/python -m pytest`。

交付安装包统一放在项目根目录 `installers/`，不再写入本机 Downloads。Mac 使用 ARM64 DMG，Windows 使用 x64 NSIS EXE，Android 使用 ARM64 APK。

Windows 本机构建先运行 `pnpm build:app`、`pnpm ensure:native`，再运行 `pnpm exec electron-builder --win --x64 --publish never`。在 macOS 交叉构建时，需要 MinGW-w64、与 package.json 中 Electron 版本匹配的官方 headers，以及 node-addon-api 头文件；先运行 `node scripts/build-windows-native.cjs <headers/include/node> <node-addon-api目录>`，然后打 Windows 包。打包前会校验 WASAPI 模块的架构、存在性和源文件新旧，避免交付缺少系统录音模块的安装包。交叉编译与静态检查不代替 Windows 真机采集验收。

`pnpm build` 生成当前平台安装包，`pnpm pack` 生成应用目录。安装包测试使用独立端口，避免影响正在运行的本地后端：

```bash
# 在 desktop/，先构建仅供测试的应用目录
VITE_API_BASE_URL=http://127.0.0.1:18011 pnpm pack --mac --arm64
pnpm test:packaged
# 测试完成后构建连接线上服务的发布版本
pnpm build --mac --arm64
```

打包验收从实际 `.app` 的 `file://` 页面测试注册、字幕和归档（独立临时数据、合成采集设备、测试邮件/ASR/翻译 provider），不等于真实发信或硬件识别验收。`TRANSLATION_TEST_PORT` 可改测试端口，构建时的 `VITE_API_BASE_URL` 必须与之对应。仅开发需要手工种子账号时可显式使用 `scripts/create_local_user.py`；正常注册流程仍走邮箱验证码。

真实文本模型验证可在 backend 执行 `.venv/bin/python scripts/probe_translation.py --output ../docs/translation-provider-probe.json`。这会使用你配置的模型凭据发送 10 条固定样句；结果不包含密钥，且不代表音频识别或端到端延迟。

真实本地桌面联调在 `desktop/` 执行 `node scripts/verify-local-integration.cjs --database ../backend/data/dev.db`，验证当前 8010 的登录、账号隔离、术语、设置和服务状态；不发送邮件、不采集音频。macOS 可继续执行 `node scripts/verify-real-audio.cjs --database ../backend/data/dev.db --dual`：用系统离线语音生成固定中英文 WAV，经真实桌面 Worklet、IPC、WebSocket、ASR 和翻译模型验证暂停收尾、历史与 TXT 导出。两者只创建并清理本次专用账号；数据库参数须指向当前后端实际使用的已迁移 SQLite。真实音频脚本会调用已配置的供应商，输入为文件，不能代替实体麦克风、系统音源或 Windows WASAPI 验收。

文档：

- [改造方案](docs/AI实时翻译助手改造方案.md)
- [翻译协议 v1](docs/TRANSLATION_PROTOCOL_V1.md)
- [当前实施与验收清单](backend/UPGRADE_V2.md)
- [macOS 系统音频与启动排查](docs/macOS系统音频与启动排查.md)


## 各端使用说明

- [桌面端 README：功能、截图、配置与打包](desktop/README.md)
- [手机端 README：Android 使用与 iOS 兼容](mobile/README.md)
- [后端 README：配置与部署](backend/README.md)

iOS 本轮只完成兼容实现与静态检查，未进行设备测试；Windows 交叉构建不替代真机运行验收。安装包保存在 `installers/`，开发缓存和临时验收输出可以清理，用户数据和文档截图应保留。
