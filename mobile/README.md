# 译言 · 手机端 0.3.3

手机端复用译言后端的账号、腾讯云实时语音识别、翻译、历史记录与术语本。界面采用暖白与墨绿配色，按手机设计底部导航、底部选择面板、大字字幕和系统文件选择器。包含 Android 与 iOS 原生工程；iOS 本轮完成兼容实现和静态检查，尚未进行完整构建或设备运行验证。

## 功能

- 实时翻译：仅麦克风、语言选择、术语本、启停/暂停/手动继续、随讲话更新的双语字幕和同传预览、失败句重试、长按复制/收藏。
- 歌词式字幕：当前句高亮、历史句弱化、手动滚动停止跟随、一键回到最新、全屏阅读、字号与双语切换。
- Android 可选悬浮字幕：拖动移动、字号调节、双语切换、停止按钮；通过 microphone 前台服务提供后台采集，常驻通知可停止。不会申请屏幕录制或通话权限。
- 文字翻译：七种语言、自动识别、自然/正式/简洁表达、词句解释、摘要、术语提取、流式生成、停止、账号隔离的本机草稿。
- 随手工具：PNG/JPEG 图片取字、SRT/VTT 字幕翻译；音视频文件导入、状态查询与取消。图片识别需要后端开通腾讯 OCR；音视频文件识别源语言目前受后端限制为中英。
- 资料库：会话、文字记录、收藏及备注、术语本和词条管理；搜索与分页；字幕校对、失败重试；TXT/SRT 导出到系统文件选择器。
- 登录注册：邮箱密码/验证码登录、注册、重置密码、发送冷却、密码显示切换、隐私说明、昵称编辑、服务连接检测。

## 麦克风边界

iOS 仅提供 App 内歌词式/全屏字幕，不申请跨应用悬浮或后台录音权限。Android 普通模式离开 App、锁屏或系统打断时，原生层立即停止麦克风。返回后必须手动继续。只有用户在前台主动开启悬浮字幕并授予悬浮窗、通知权限，才启动后台麦克风服务。悬浮模式也会在锁屏、通话或麦克风被系统静音时暂停，不自动重启。

手机不录制系统播放音频，不捕获私人通话，不生成或回传完整录音文件。实时音频为 16 kHz / PCM16LE / 单声道，使用 translation.v1 与 ACP1 帧发送到后端，后端管理腾讯 ASR 凭据和并发。慢网发送队列超过 128 KiB 时关闭采集并提示重连，不积压长时间音频。

## 连接服务

开发默认连接 `http://127.0.0.1:8010`，打包版默认连接 `https://yiyan.iyouzi.cc/api`。不再默认连接旧面试助手服务器。在登录页的「连接设置」或「我的」中可修改；公网地址强制使用 HTTPS。切换服务会退出当前账号。

USB 真机/模拟器连接本机后端：

```sh
adb reverse tcp:8010 tcp:8010
```

模拟器也可填写 `http://10.0.2.2:8010`。手机与电脑在同一网络时，可使用内网地址，但需要后端监听对应网络接口。正式 Release 拒绝明文 HTTP；Debug/Preview 允许本地调试 HTTP。

## 构建与安装

Node 22.23.1、React Native 0.78.3 / React 19、JDK 17+、Android SDK 35 / NDK 27.1、Gradle 8.12。最低 Android 8（API 26）。

```sh
npm ci
npm run typecheck
npm test -- --runInBand
npm run verify:config
cd android
bash gradlew :app:assemblePreview :app:testPreviewUnitTest :app:lintPreview -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/preview/app-preview.apk
```

Preview 自带 JS bundle，不需要 Metro；使用开发签名，可安装体验。Release 的正式签名机制保持独立，仍由环境变量/Gradle 属性配置。内部 React Native 注册名继续使用 AudioCapture，用户显示名称为「译言」，应用 ID 为 `com.yiyan.mobile`。

## 验证

- Jest：协议帧、Base64 传输、旧修订保护、SSE 分片/中断/取消、鉴权失效、麦克风启动时序、后台中断、登出取消启动、拒绝权限和断线本地收尾。
- Kotlin：PCM 格式与采样处理测试；Gradle 编译和 Android Lint。
- Pixel 7 ARM64 模拟器：安装/登录、真实 AudioRecord PCM 到隔离测试后端、字幕流、暂停/继续、普通后台停止、悬浮窗、字号/拖动/停止、锁屏停止、文字翻译与历史保存。
- UI 验证使用 `desktop/e2e/start_backend.py` 的隔离数据库和测试供应商，不向真实邮箱发信；不能替代腾讯云识别准确率或各品牌真机后台策略验证。

构建输出为可再生成的副产物；交付 APK 保存到项目根目录 `installers/` 后可清理 `android/app/build`、`android/build`。不要删除源代码、测试、依赖锁文件、本机 Gradle 配置或用户数据。

## 小屏、横屏与键盘适配

- 页面使用安全区域避开刘海、系统手势条和横屏边缘；宽屏正文限制最大宽度。
- 资料库标题、分类和搜索固定，记录单独滚动；详情与列表分开布局，返回时恢复列表位置。
- 五个资料分类均可见，长标题换行；选择器保留独立箭头留白，操作面板可滚动。
- 文字翻译的提交按钮固定在键盘上方；输入框内部可滚动，长结果在内容区域阅读。
- 小屏登录收起宣传文案；横屏实时页改为左右布局，字幕与控制分别可见。

## iOS 兼容工程

最低 iOS 15.1。工程在 `ios/Yiyan.xcodeproj`，应用 ID 为 `com.yiyan.mobile`，React Native 注册名仍是 `AudioCapture`。

| 能力 | iOS 实现 |
| --- | --- |
| 麦克风 | AVAudioEngine 转为 16 kHz 单声道 PCM16；原生权限提示 |
| 中断 | 离开前台、音频中断、设备切换时停止，返回后手动继续 |
| 实时连接 | NSURLSessionWebSocketTask、鉴权头、慢网队列限制、断线收尾 |
| 字幕 | App 内歌词式/全屏阅读；不提供 Android 式跨应用悬浮窗 |
| 登录存储 | Keychain 存令牌，普通偏好用 UserDefaults；新安装不恢复旧令牌 |
| 文件 | 系统文件选择器、UTF-8 字幕导入、导出与系统分享，支持 iPad 弹出锚点 |
| 页面 | 安全区域、键盘避让、横屏、小屏、系统字体缩放 |

在安装完整 Xcode、Ruby/Bundler 和 CocoaPods 的 Mac 上：

```sh
npm ci
bundle install
cd ios
bundle exec pod install
cd ..
npm run ios
```

安装 Pods 后也可在 Xcode 打开 `ios/Yiyan.xcworkspace`。真机安装需自行选择开发团队；本轮未处理正式签名，也未生成 IPA。iOS 原生桥接目前通过 SDK 头文件下的 Objective-C++ 语法检查，不能据此声称通过设备测试。

iOS 模拟器可使用本机 `127.0.0.1:8010`；iPhone 使用电脑局域网地址或 HTTPS 后端，并允许本地网络访问。工程保留本地网络开发访问，公网服务使用 HTTPS。系统通话音频不在产品范围内。

Android 模拟器验收建议使用 `emulator -avd <设备名> -no-snapshot`，避免旧快照恢复旧安装包。核对包名 `com.yiyan.mobile` 和版本 0.3.3，旧的 `com.poc.audiocapture` 属于另一款应用，不应误认为当前译言。
