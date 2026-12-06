# 实时翻译协议 v1

本协议用于译言桌面端和手机端的实时翻译。设计背景见 [改造方案](AI实时翻译助手改造方案.md)。所有网络字段使用 snake_case。

## 身份与配置

REST 和 `WS /api/ws/translation/stream` 使用 `Authorization: Bearer <应用登录 Token>`。供应商凭据仅留在后端。服务端必须同时验证用户和会话归属。

创建会话：`POST /api/translation/sessions`。

```json
{
  "title": "英文产品分享",
  "client_request_id": "<uuid>",
  "tracks": [
    {"source": "system", "source_language": "en", "target_language": "zh"},
    {"source": "mic", "source_language": "zh", "target_language": "en"}
  ],
  "glossary_id": null
}
```

`tracks` 为一或两条不重复音源。语种限 `zh/en`，源目标不同；配置在会话开始后固定，暂停不允许切换配置。术语内容在创建时固化。

会话资源字段：`session_id/title/status/tracks/created_at/started_at/ended_at/duration_ms/segment_count/error_count/srt_ready`。日期时间为 ISO 8601；未开始/结束为 null；时长单位毫秒。

## 握手与采集

```text
REST 创建会话并获得 session_id
WS Header 身份验证
client.hello {protocol: "translation.v1"}
← ready
session.start {session_id, command_id}
← session.started（含 session）
→ ACP1 REALTIME PCM 二进制帧
← transcript.partial / transcript.final
← translation.started / translation.delta / translation.final
```

只有收到 `session.started` 或 `session.resumed` 后才上传音频。音轨配置来源为 REST 会话，不需要旧协议的 `track_start`。socket OPEN 本身不代表业务就绪。

音频复用 44 字节 ACP1 头部：magic、版本、kind、source、flags、session UUID、sequence、capture_offset_us、payload_length。包头大端序；内容为 PCM16 小端、16 kHz 单声道，常规 40 ms / 1280 字节，尾帧可不足一帧。只有 realtime 包参与实时识别；补传不进入翻译链路。

偏移属于会话统一时间轴，不能通过累计“非静音字节数”压缩静音或暂停。连接恢复后维持会话轴和字幕段序号；音频序号在每次轨道连接代次中的语义由接收器校验，旧连接不可继续写入。

## 字幕段

```json
{
  "session_id": "<uuid>",
  "segment_id": "<uuid>",
  "source": "system",
  "segment_seq": 1,
  "start_ms": 1200,
  "end_ms": 3500,
  "time_precision": "provider",
  "source_language": "en",
  "target_language": "zh",
  "source_text": "We will ship it tomorrow.",
  "source_revision": 3,
  "translation_text": "我们将于明天发布。",
  "translation_revision": 1,
  "request_id": "<uuid>",
  "asr_state": "final",
  "translation_state": "done"
}
```

partial 的 `end_ms` 可以为 null。`asr_state` 为 partial/final/interrupted；`translation_state` 为 pending/streaming/done/error。错误时带 `error_code`。估算时间使用 estimated，不能当词级精确时间导出。

## 事件

业务事件公共字段：`type/session_id/connection_epoch/event_seq`。

| 事件 | 内容 |
| --- | --- |
| `session.started/paused/resumed/draining/completed` | 完整 `session`，命令确认和状态 |
| `session.snapshot` | 完整 `session` 与当前 `segments`；用于恢复和对齐 |
| `transcript.partial/final` | 完整 `segment`；partial 为覆盖值，不是增量 |
| `translation.preview` | 完整的当前段快照，`preview_text` 是可被下文修正的临时译文。只用于实时展示，历史和导出使用定稿字段 `translation_text`。 |
| `translation.started/final` | 完整 `segment`；final 用完整译文校准 |
| `translation.delta` | 字幕身份/版本、`request_id/chunk_index/delta` |
| `segment.error` | 完整 `segment`，该段失败不删除原文 |
| `session.error/metrics` | 可理解的错误及实际计量数据 |

增量必须按 `session_id + segment_id + source_revision + translation_revision + request_id` 关联，禁止追加到“最后一个气泡”。重试增加译文版本和请求 ID；旧版本不得覆盖新结果。

事件序号去重；发现缺口取快照校准。新窗口先监听并缓存事件，后取快照，再应用更大的序号。服务端历史独立存储，不受桌面快照窗口大小限制。

## 暂停、恢复和停止

桌面采集另有本地 `prepare → start → stop` IPC：prepare 只获取设备/权限，服务端 started 确认后才 start 发送 PCM。`cancelStart` 可以抢占准备阶段，废弃旧采集代次；迟到权限结果必须关闭，不能影响新会话。取消未启动会话时，客户端补偿删除无内容的 preparing 草稿。

- `session.pause {session_id,command_id}`：客户端先停新采集并冲刷尾帧；服务端结束当前 ASR 输入、收尾最后一段再确认 paused。已定稿翻译继续处理。
- `session.resume {session_id,command_id}`：重新鉴权/握手时同样使用该命令；服务端检查 owner、状态与当前连接，重建 ASR，确认后才上传新音频。
- `session.stop {session_id,command_id}`：停止新采集，ASR 排空，等待定稿段翻译/失败归档，持久化完成后发 `session.completed`。
- `session.completed.session.status` 区分 completed、partial 等结果；不能仅从事件名称推断全部成功。
- 断网期间音频不保证恢复，记录明确缺口；后端上下文失效时保存中断结果，不冒充无损重连。
- 数据库失败不得确认已保存；队列和未确认缓存均有界，满时暂停采集。

## REST 结果约定

| 资源 | 响应/参数 |
| --- | --- |
| `GET /api/translation/capabilities` | 部署支持能力、资源限制、配置状态；不伪装成实时探测通过 |
| `GET /api/translation/sessions` | `{items,next_cursor}`；支持 q、日期、语言筛选 |
| `GET/PATCH /api/translation/sessions/{id}` | 直接 session 对象；PATCH 修改标题 |
| `GET /api/translation/sessions/{id}/segments` | `{items,next_cursor}` |
| `DELETE /api/translation/sessions/{id}` | 仅本人非活动记录 |
| `POST .../segments/{segment_id}/retry` | 异步任务，返回段 ID/版本/pending；历史页面轮询结果 |
| `GET .../export` | 文本附件；format=txt/srt，content=source/target/bilingual，source=mic/system |
| `GET /api/glossaries` | `{items}`；词表对象含 id/name/version/entries |
| `POST/PATCH /api/glossaries...` | 直接返回词表或词条；词条含 id/source_language/target_language/source_term/target_term/note |
| `GET/PATCH /api/translation/preferences` | 直接返回默认 tracks 和 glossary_id |

全部资源读写、重试和导出都校验 owner。TXT 可直接提供；SRT 只有经过时间轴验证的部署和段才允许，单轨导出，失败译文明确标记。硬件设备 ID、窗口位置和字幕外观属于本机设置，不作为用户跨机器的设备配置。
