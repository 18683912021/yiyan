# 译言后端

FastAPI 服务，负责账户、实时翻译会话、文字工作区与媒体任务。

## 技术栈

- Python 3.12、FastAPI 0.115、Uvicorn
- SQLAlchemy 2.0 Async + Alembic；PostgreSQL 16（生产）/ SQLite（本地开发）
- Redis 7：验证码、限流计数、上游 ASR 连接租约
- 上游：腾讯云实时语音识别（默认）、火山引擎流式识别（显式回退）、OpenAI 兼容流式翻译、腾讯 OCR / 录音文件识别、SMTP

## 启动

```bash
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
test -f .env || cp config.example.env .env
.venv/bin/python -m alembic upgrade head
.venv/bin/python scripts/doctor.py
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8010
```

实时会话状态保存在单进程内存中，Uvicorn 必须使用一个 worker。配置项见 `config.example.env`，部署与验收边界见 [UPGRADE_V2.md](UPGRADE_V2.md)。

## 模块

线上运行采用独立 Docker Compose 项目，部署步骤见 [线上维护说明](deploy/README.md)。

| 路径 | 职责 |
| --- | --- |
| `app/routers/auth.py` | 验证码 / 密码登录、注册、找回密码、用户信息 |
| `app/routers/translation.py` | 翻译会话 REST 与 `/api/ws/translation/stream` |
| `app/routers/workspace.py` | 文字翻译 SSE、术语提取、摘要、记录与收藏 |
| `app/routers/media.py` | 图片取字、字幕文件与音视频转写翻译 |
| `app/services/translation_session.py` | 会话编排：队列、worker、状态机、收尾 |
| `app/services/translation_asr.py` / `translation_tencent.py` | ASR 适配与采集时钟映射 |
| `app/services/translation_service.py` | 流式翻译适配 |
| `app/services/translation_repository.py` | 仓储层与版本守卫 |
| `app/services/asr_capacity.py` | Redis Lua 加权连接租约 |

## 测试

```bash
.venv/bin/python -m pytest
```

测试使用内存 SQLite 与 `FakeASR` / `FakeTranslator`，不连接真实供应商。

## 数据说明

数据库中的 `interviews`、`resumes` 两张旧表以及 `users` 表的面试额度字段仅保留历史数据，应用代码已不再读取或写入这些业务字段；`membership` / `remaining_seconds` 等列保留映射只为兼容既有表结构，避免插入失败。
