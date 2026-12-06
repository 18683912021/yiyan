# 译言 · 桌面翻译助手

译言把实时双语字幕、文字翻译、文件工具、术语和收藏放在同一个工作台。适合听会议、看课程、阅读外语资料，也适合把零散的翻译整理成可查找、可复用的记录。

当前桌面版本 **0.2.5**，支持 macOS Apple Silicon 与 Windows x64。发布包默认使用译言线上服务 `https://yiyan.iyouzi.cc/api`。手机端见 [移动端说明](../mobile/README.md)，服务部署见 [后端说明](../backend/README.md)。

> 本文截图来自当前界面的隔离演示环境，账号和内容均为测试数据。浏览器预览不能采集音频，因此实时页面的开始按钮显示为不可用；安装桌面应用后可使用原生音频采集。截图中的测试译文不代表模型实际翻译质量。

## 安装与第一次使用

最新安装包统一存放在项目根目录 [installers](../installers/)，不写入系统“下载”目录：

| 系统 | 文件 | 安装方式 |
| --- | --- | --- |
| macOS Apple Silicon | `译言-0.2.5-arm64.dmg` | 打开 DMG，将译言拖入“应用程序” |
| Windows x64 | `译言-0.2.5-Windows-x64.exe` | 运行安装向导 |

本轮 Mac 安装包已做安装与启动检查；Windows 已完成打包、原生模块和资源静态检查，尚未在 Windows 真机运行。当前交付不包含正式发行签名。

1. 启动桌面应用。发布包会连接线上服务，本地开发默认连接 `http://127.0.0.1:8010`。
2. 使用邮箱密码登录，或使用邮箱验证码。注册、找回密码和验证码登录需要后端配置可用的 SMTP 服务。
3. 在“设置”选择默认语言、音源和字幕样式；首次使用麦克风或系统音频时按系统提示授权。
4. 在“实时翻译”选择音源与语言，再开始翻译。文字翻译不需要音频权限。

![登录界面](docs/images/login.png)

关闭窗口会保留后台进程和正在进行的翻译。需要彻底退出时，点击侧栏底部电源按钮、托盘/菜单中的“退出译言”，或在 Mac 使用 `⌘Q`。Mac 应用会显示在程序坞中。

## 实时翻译与字幕

![实时翻译工作台](docs/images/live.png)

- **单向听译**：选择麦克风或系统音频，将讲话或电脑播放的声音翻译成目标语言。
- **双向交流**：分别配置麦克风和系统音频的语言方向；两个音轨独立识别与翻译。
- **场景预设**：会议听译、课程/视频、远程交流、口述翻译，快速设置常用工作方式。
- **字幕阅读**：讲话中显示识别原文与可修正的同传预览，整句定稿后归档。支持原译对照或仅译文、自动跟随、新内容提示；手动回看时可以返回最新一句。
- **会话控制**：暂停、继续、结束、失败句重试。结束时等待最后的字幕保存，再归档到翻译记录。
- **字幕浮窗**：独立显示在其他窗口上方，可调整字号、显示模式、透明度和位置，支持锁定/解锁。

界面提供中文、英语、日语、韩语、法语、德语、西班牙语。实时识别可选语言以服务端能力检测和腾讯云账号权限为准；文字翻译也支持自动识别原文语言。识别语言与翻译目标语言是两项不同设置。

使用系统音频前可先执行设备检测。Mac 的录屏/系统音频权限变更后，通常需要重新打开应用；Windows 使用随安装包交付的 WASAPI 原生模块。手机端只采集麦克风，不采集系统或通话音频。

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl/⌘ + Shift + T` | 显示或隐藏字幕浮窗 |
| `Ctrl/⌘ + Shift + Y` | 打开快捷文字翻译窗口 |
| `Ctrl/⌘ + Shift + Space` | 暂停或继续当前翻译 |
| `Ctrl/⌘ + Shift + U` | 解锁并显示字幕浮窗 |
| `Ctrl/⌘ + Enter` | 在文字翻译页面开始处理 |

全局快捷键被其他程序占用时会提示，可继续使用界面和托盘操作。

## 文字翻译与随手工具

![文字翻译](docs/images/text.png)

输入或粘贴原文，选择语言和处理方式。支持普通翻译、自然表达、正式表达、简洁表达、词句解释和术语提取。结果逐步生成，可随时停止、复制原文/译文/双语、收藏或查看最近记录。单次文字上限为 16,000 字符。

长原文与长译文各自滚动，语言选择和操作按钮保持可用。草稿保存在本机并按账号隔离；离开页面会停止正在生成的请求，未完成内容不会冒充完整结果。

![翻译工具](docs/images/tools.png)

| 工具 | 用法与条件 |
| --- | --- |
| 图片取字 | 选择 PNG/JPEG，核对识别文字后再翻译；图片不超过 4 MB，需要后端开通腾讯 OCR |
| 字幕翻译 | 导入 UTF-8 的 SRT/VTT，保留时间轴后导出；超过服务限制时请拆分文件 |
| 音视频文件 | 上传文件后查看识别、翻译状态，可取消任务；上限 100 MB、20 分钟，文件识别目前支持中英，需开通腾讯录音文件识别 |
| 会话摘要/术语 | 从已保存的会话提炼摘要或术语，便于复盘和整理 |

实时字幕的 SRT 导出由后端时间轴验收开关控制；未开启时仍可导出 TXT。导入的 SRT/VTT 使用原文件时间轴，与实时录音时间轴的验收开关不同。

## 翻译记录、术语与收藏

![翻译记录](docs/images/history.png)

会话和文字记录分开管理，支持搜索、筛选、分页、重命名、删除和导出。会话搜索覆盖原文及译文。标题、筛选栏保持固定，记录列表单独滚动，避免长记录把操作入口挤出窗口。

![会话详情](docs/images/session.png)

进入会话可逐句核对字幕、修订原文、重新翻译失败句并导出。删除需要确认，提交过程中防止重复操作；网络失败时保留提示和重试入口。

术语本用于统一人名、产品名和行业词的译法，可在开始翻译前选用。会话使用创建时的术语快照，后续修改术语不会悄悄改写旧记录。收藏适合保存常用表达，并添加自己的备注。

## 设置与故障处理

![设置](docs/images/settings.png)

设置包含默认音源和语言、字幕阅读偏好、主题、连接检测和账号操作。浅色与深色使用统一的控件间距和选择器箭头留白。

| 现象 | 检查方式 |
| --- | --- |
| 无法连接/登录 | 先确认后端可达，再检查打包时的 `VITE_API_BASE_URL`；验证码问题查看 SMTP 配置 |
| 没有原文字幕 | 检查音源、系统权限、输入电平和服务端 ASR 能力检测 |
| 有原文但没有译文 | 检查翻译供应商配置与网络，在失败句上重试 |
| 并发额度不足 | 查看腾讯云实时识别额度及后端并发配置；双向会话需要两个识别连接 |
| 图片或文件工具不可用 | 确认对应云服务已开通、密钥有权限、文件格式和大小合规 |
| 关闭窗口后仍运行 | 属于后台运行行为；使用“退出译言”结束进程 |
| 看见“开始面试” | 正在打开旧面试助手安装包；核对应用名称“译言”和版本号，不要启动旧模拟器快照中的旧应用 |

## 项目结构

```text
desktop/
├── src/
│   ├── App.tsx                  # 翻译工作台路由、登录状态、导航
│   ├── screens/                 # 实时、文字、历史、术语、工具、设置
│   ├── features/translation/    # 会话状态、字幕、校对和共享控件
│   ├── components/              # 品牌、提示、图片/媒体工具
│   ├── api/                     # 后端接口和鉴权处理
│   └── workspace.css            # 桌面布局、主题与响应式样式
├── electron/
│   ├── main.ts                  # 应用生命周期、菜单、退出与快捷键
│   ├── windows/                 # 主窗口、字幕浮窗、快捷翻译窗口
│   ├── translation/             # 主进程会话和 IPC
│   └── audio/                   # 音频采集、PCM 处理、Windows 原生模块
├── assets/                      # 可编辑图标源、ICNS/ICO/PNG
├── docs/images/                 # 本文界面截图，属于需保留的文档资源
├── scripts/                     # 构建、原生模块和安装包检查
├── e2e/                         # 浏览器/Electron 验收与隔离测试后端
├── electron-builder.yml         # macOS/Windows 安装包配置
└── config.example.env           # 桌面构建配置模板
../backend/                      # 账号、腾讯 ASR、翻译、持久化和文件工具
../mobile/                       # React Native、Android/iOS 原生工程
../installers/                   # 最终安装包，不存构建中间文件
```

## 配置说明

复制模板时不要覆盖已有 `.env`。所有云服务密钥只放在后端，不能放进桌面或手机应用。

**桌面 `desktop/.env`**（参考 [模板](config.example.env)）：

```dotenv
VITE_API_BASE_URL=http://127.0.0.1:8010
```

这是构建时配置，同时用于界面和 Electron 会话连接。更改后需要重启开发进程或重新打包；安装后的 `.env` 文件不会覆盖已编译地址。远程服务应使用 HTTPS/WSS。

**后端 `backend/.env`**（完整配置见 [模板](../backend/config.example.env)）：

| 配置组 | 关键项 | 作用 |
| --- | --- | --- |
| 运行与存储 | `LOCAL_DEV`、`ENV`、`DATABASE_URL` | 本地/部署模式及数据库连接 |
| 邮件 | `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURITY`、`SMTP_USER`、`SMTP_PASSWORD` | 注册、验证码与密码重置 |
| 实时识别 | `ASR_PROVIDER=tencent`、`TENCENT_ASR_APP_ID`、`TENCENT_ASR_SECRET_ID`、`TENCENT_ASR_SECRET_KEY` | 腾讯实时 ASR；由服务端签名连接 |
| 语言能力 | `ASR_ENABLED_LANGUAGES` | 限制可开放的实时识别语言 |
| 并发 | `TRANSLATION_MAX_ASR_CONNECTIONS`、`TRANSLATION_MAX_SESSIONS`、`TRANSLATION_MAX_SESSIONS_PER_USER` | 根据云端额度设置连接与会话容量；双向占用两路 ASR |
| 翻译模型 | `TRANSLATION_API_KEY`、`TRANSLATION_BASE_URL`、`TRANSLATION_MODEL` | 翻译服务凭据、兼容接口地址与模型 |
| 网络 | `TRANSLATION_TRUST_ENV`、`TRANSLATION_PROXY`、`TRANSLATION_CA_FILE` | 代理和受信任证书；ASR 有相应独立配置，详见模板 |
| 时间轴 | `TRANSLATION_SRT_VERIFIED` | 实时字幕时间轴验收通过后再开放 SRT |
| 文件工具 | `TENCENT_OCR_SECRET_ID`、`TENCENT_OCR_SECRET_KEY`、`MEDIA_JOB_DIR` | 图片识别凭据与媒体任务目录 |

多进程部署的容量共享、数据库迁移及生产配置应遵循后端文档；单纯调高本地并发值不能突破腾讯云账号额度。

## 开发、验证与打包

建议 Node.js 22.23.1、pnpm 9.15；后端使用 Python 3.12。先按后端说明启动服务，再在 `desktop/` 执行：

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`predev` 会检查后端和原生音频能力。浏览器预览适合布局和文字功能；麦克风、系统音频、浮窗和全局快捷键应在 Electron 中验证。

```sh
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm build:app
pnpm ensure:native
```

E2E 使用独立测试数据库和测试供应商，不使用真实账号内容。完整真实云端链路需要另行配置对应服务。

```sh
# 在 macOS Apple Silicon 上打包
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac dmg --arm64 --publish never
# 在 Windows x64 上，先生成并校验 WASAPI 原生模块，再打包
pnpm ensure:native
pnpm exec electron-builder --win nsis --x64 --publish never
```

Mac 交叉构建 Windows 时，使用 `scripts/build-windows-native.cjs` 并传入匹配的 Electron headers 与 `node-addon-api` 目录，需要 MinGW-w64；其延迟加载钩子从 Electron 主进程解析 Node API。`verify-windows-native.cjs` 会在打包前阻止缺失或过期模块进入安装包。详见 [项目根目录打包说明](../README.md)。

`build:app` 会清理旧编译产物，所以原生模块必须在它之后准备。构建结果在 `release/`；验收后只把最终 DMG/EXE 复制到项目 `installers/`。

## 清理原则

`dist-renderer/`、`dist-electron/`、`release/`、`test-results/`、`playwright-report/` 属于可再生成的产物，交付完成后可清理。保留源代码、依赖锁文件、本文截图、最终安装包和用户数据。不要把应用数据目录、数据库或 `.env` 当作构建缓存删除。
