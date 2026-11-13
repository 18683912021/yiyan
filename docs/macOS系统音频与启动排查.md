> 历史排查记录。当前版本与交付状态见 [最新验收清单](../backend/UPGRADE_V2.md)，本文件提到的测试输出已按要求清理。

# macOS 系统音频与启动排查

更新：2026-10-09。对象为本地独立副本，用户系统 macOS 26.6.2、项目 Electron 43.4.0。REST / WebSocket 默认连接 `127.0.0.1:8010`，没有部署翻译线上服务。

本轮修复了开发启动提示和系统音频请求入口。macOS 实体系统音频仍未确认可用：新的原生轨道探针等待 12 秒没有取得返回流，已关闭临时应用。此前固定 WAV 的真实 ASR、翻译和导出测试通过，证明的是文件输入后的链路，不能覆盖操作系统回采和权限。

## 本次日志分别说明什么

| 现象 | 已确认事实 | 结论边界 |
| --- | --- | --- |
| 开发代理连接 `8010` 被拒绝 | 拒绝日志时间为 10:08:38；用户当前后端 supervisor 66155 / worker 66157 于 10:08:49 启动 | 日志早于当前后端启动 11 秒，与启动顺序一致；不能据此判断现在仍断连，也不是 ASR 识别失败。此服务由用户启动，本轮排查没有替用户启动或停止它 |
| “所选共享来源没有音频” | 旧实现使用 `useSystemPicker: true`；Electron 43.4 的对应源码只返回 `video`，没有返回 `audio` | 这是应用选择采集入口的问题；不能要求用户通过反复选择窗口或先安装 BlackHole 修复 |
| 新原生轨道探针未返回 | 探针报告（临时报告已清理） 为 `permissionOrDevicePending=true`、`ok=false`、`cleanup=true` | 可能仍在等待系统授权或设备初始化；尚未确认用户是否看到系统提示，不能把等待当成授权拒绝，也不能宣称系统音频正常 |

这些 PID 和时间仅记录本次现场，不是启动配置，也不是后续应当结束的进程列表。

## 已修改的行为

1. **启动前检查后端。** `desktop/scripts/check-backend.cjs` 读取开发地址，使用直接 HTTP(S) 检查 `/health`，要求 HTTP 200、`status: ok` 和 `protocol: translation.v1`。超时、拒绝连接或响应不符时，`predev` 停止启动并给出后端命令，不自动启动后台服务，也不继承 shell HTTP 代理去访问本地健康接口。
2. **代理断开有可见说明。** Vite 访问不到后端时返回结构化 503、错误码 `BACKEND_UNREACHABLE`；页面可以重新检测或重试。
3. **显式请求系统音频。** 关闭 Electron 的视频专用系统选择器路径，只允许受信主窗口主 frame 的音频请求。主进程返回 `audio: 'loopback'`；`getDisplayMedia` 必需的兼容视频仅指向应用自身，不枚举用户桌面。前端确认存在 live 音轨后，立即停止并移除视频轨道。
4. **区分系统能力与实际权限。** macOS 14.2+ 使用 CoreAudio Tap；Windows 保留原生 WASAPI。版本满足不等于权限已授予，也不等于已有声音。旧 macOS 或已有虚拟输入可由用户主动选择音源，应用不会在系统音频失败时偷偷改用麦克风。
5. **设备错误可恢复。** 页面区分权限未允许、设备缺失、设备不可读和无可用音轨，提供设备检测、刷新设备和主动改用麦克风。请求失败、准备取消及迟到的旧流都会清理已取得的轨道。
6. **开发退出等待收尾。** `Ctrl+C` / `SIGTERM` 进入正常退出流程，等待尾帧、识别和翻译保存。保存未确认时提供返回导出或明确退出选择；启动器不再用固定短超时强杀 Electron。
7. **授权准备单独计时。** 设备准备最多等待 90 秒，期间可取消；网络和其他采集指令保持原有超时。页面在准备期间提示检查系统授权，超时报授权/设备就绪超时，不再将 15 秒未返回误报为采集窗口失联。

## 当前 Mac 的权限检查

用户开发命令来自 VS Code 集成终端。只读检查得到：

| 当前应用 | `NSAudioCaptureUsageDescription` | `NSMicrophoneUsageDescription` |
| --- | --- | --- |
| VS Code 主应用 | 存在 | 存在 |
| 项目 Electron 43.4 主应用 | 存在 | 存在 |
| VS Code 内嵌 Code Helper | 不存在 | 不存在 |

顶层应用具备说明键，并不能证明 macOS 已授权；内嵌 Helper 缺键也不能单独证明实际负责权限的应用缺键。权限归属需要结合系统显示的授权对象判断。没有修改 VS Code、终端或其他应用的 plist，没有重置用户全局权限。

Electron 官方说明：CoreAudio Tap 默认路径需要系统音频权限，开发启动时还涉及负责启动的终端或 IDE；缺少相应说明或权限可能产生没有音频的轨道。当前没有默认加入 `disable-features=MacCatapLoopbackAudioForScreenShare`。该版本官方提供的旧 ScreenCaptureKit 兼容开关可在确认具体权限问题后评估，不作为本轮未经验证的自动降级。[Electron 43.4 desktopCapturer 文档](https://github.com/electron/electron/blob/v43.4.0/docs/api/desktop-capturer.md#macos-versions-142-or-higher)

## 启动和重试顺序

1. 保持已有的正确后端运行。若尚未启动，在 `backend/` 执行 `.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8010 --reload`；同端口已有服务时不要重复启动。依赖、配置和迁移步骤见 [README](../README.md#翻译版开发)。
2. 已通过 pnpm 安装桌面依赖后，在 `desktop/` 执行 `pnpm dev` 或 `npm run dev`；两者都会运行 `predev`。看到后端未就绪提示时，先处理后端或 `VITE_API_BASE_URL`，再重试。
3. 本轮修改涉及 Electron 主进程，必须完整退出后重新启动。页面刷新和 Vite 热更新不会替换旧权限处理器。关闭窗口仅隐藏到托盘，应使用应用退出操作；终端 `Ctrl+C` 后等待收尾提示完成。
4. 在“音频设备与连接检测”中选择“系统音频（无需虚拟声卡）”。首次请求时留意 macOS 授权提示；在“系统设置 → 隐私与安全性 → 屏幕与系统录音 / 仅系统音频录制”中核对实际出现的应用。不同系统版本的名称可能略有不同，开发模式还可能显示终端或 IDE。
5. 若准备一直等待，可取消准备。若提示没有可用音轨，先确认系统授权对象，再重新开始；需要临时使用麦克风时，通过页面按钮主动切换。设备检测中的电平测试仅检查麦克风，不能证明系统回采正常。

## 验证结果和未完成项

- 最新完整回归：91 项 Vitest、6 项启动与真实 Vite 代理检查、26 项 Playwright 页面/Electron 联调全部通过；renderer / Electron 两套 TypeScript 检查通过。授权等待与取消新增 2 项单元测试通过，最后文案调整后另重跑 2 项恢复 E2E 通过。ESLint 为 0 错误，仍有 66 项既有类型警告。
- 实际执行 `npm run dev`，使用独立用户目录启动桌面并模拟终端 `Ctrl+C`：本次创建的 10 个开发进程全部退出，5173 释放，未启动或停止用户后端，见 开发进程生命周期报告（临时报告已清理）。此检查在未开始采集的状态下执行；活动会话排空由独立 Electron 联调覆盖。
- 重新构建正常连接 8010 的 arm64 DMG；对新 `.app` 实际运行只读冒烟，确认使用本地打包页面、登录页可见、后端可达且邮箱服务已配置。该包未签名和公证；此检查没有投递邮件。
- 权限注册测试明确检查禁用视频专用 picker、显式 loopback、拒绝非主 frame / 已关闭窗口 / 仅视频请求，以及 Windows 不进入 Mac 捕获路径。它们不打开真实音频设备。
- 新原生探针为开发模式，等待 12 秒未返回，随后清理临时应用。报告明确 `samplesRead=false`、`audioSaved=false`、`audioUploaded=false`、`audioContentVerified=false`。没有读取、存储或上传任何音频样本；没有据此判断音量、识别内容或翻译质量。
- 仍待确认系统授权提示及实际音源回采。真实物理麦克风、macOS 系统音源、Windows WASAPI 和真实邮件投递仍不能标为本轮已完成。

## 版本依据

- [Electron v43.4.0 session.ts](https://github.com/electron/electron/blob/v43.4.0/lib/browser/api/session.ts#L51)：`useSystemPicker` 分支仅返回视频源，解释了旧入口的无音轨结果。
- [Electron v43.4.0 原生媒体回调](https://github.com/electron/electron/blob/v43.4.0/shell/browser/electron_browser_context.cc#L814)：显式字符串 loopback 创建系统音频设备，未按旧类型注释限制为 Windows。
- [Electron v43.4.0 DEPS](https://github.com/electron/electron/blob/v43.4.0/DEPS#L4) 与 [对应 Chromium Mac 音频实现](https://chromium.googlesource.com/chromium/src/+/150.0.7871.224/media/audio/mac/audio_manager_mac.cc#948)：该版本的 Mac loopback 路径进入 CoreAudio Tap。源码支持此实现选择，仍不能代替本机授权与实际声音验证。
- [对应 Chromium 音频权限等待实现](https://github.com/chromium/chromium/blob/150.0.7871.224/media/audio/mac/catap_audio_input_stream.mm#L854)：首次创建音频 IO 回调可能触发系统授权提示，未回应时可阻塞约 60 秒。因此 12 秒探针只说明仍在等待，不能认定权限被拒绝；也没有证据证明本次进程已进入这一具体分支。
