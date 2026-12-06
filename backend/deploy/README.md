# 译言线上维护

生产 API 入口是 `https://yiyan.iyouzi.cc/api/`，健康检查是 `/api/health`。Nginx 保留请求路径代理 HTTP、SSE 和 WebSocket；域名根路径从 `/www/wwwroot/yiyan.iyouzi.cc` 提供官网静态文件。译言的 API 监听宿主机 `127.0.0.1:8030`，PostgreSQL 和 Redis 只在译言容器网络内可达。实时会话使用单个 API worker。

1. 在构建机从仓库根目录运行 `docker build --platform linux/amd64 -t yiyan-backend:<版本> backend`。生成可校验的镜像归档，和本目录的 [Compose 清单](compose.production.yml) 一起上传到服务器的独立发布目录。
2. 服务器私有目录 `/opt/yiyan/config` 保存 `backend.env` 与 `db_password`。`/opt/yiyan/data` 下的 `backend`、`pg` 和 `redis` 目录保存持久数据。后端容器 UID/GID 为 `10001`，需要读取自己的配置及写入 `data/backend`。环境使用 `LOCAL_DEV=false`、`db:5432/yiyan` 和 `redis:6379/0`，按实际配额设置 ASR 并发上限。
3. 设置 `YIYAN_RELEASE` 为要上线的镜像标签。先执行 `docker compose -f compose.production.yml up -d --wait db redis`。已有生产数据时先备份并在独立副本验证迁移，再执行 `docker compose -f compose.production.yml run --rm --no-deps backend python -m alembic upgrade head`。
4. 执行 `docker compose -f compose.production.yml up -d --wait --no-deps backend`。宝塔 Nginx 安装独立站点和证书，使用 [译言反代配置](nginx-yiyan.conf)。只有改动 Nginx 配置时才需要用 `nginx -t` 检查后重载。
5. 验证公网健康检查、登录、SSE 和 WebSocket，同时复查已有站点。保留前一版镜像用于回退。回退时使用它的版本标签重建后端容器，数据库恢复另行评估。
