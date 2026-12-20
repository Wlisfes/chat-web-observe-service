# Porth 生产配置：由 bootstrap-porth-config.sh 从 porth.config.toml.tpl 渲染，
# 再随 porth.compose.yml 挂载到 /opt/porth/config/config.toml；请勿直接编辑生成物。
# 原始模板含占位标记，不是合法 TOML 值，不要直接挂载到容器（详见 RUNBOOK.md）。
# 配置来自镜像内 config/config.toml；未知键或类型错误会导致 Porth 启动失败。
# 主机名 postgres / smsc 只在 porth.compose.yml 的 porth 网络内可解析。

[porth]
db = "postgresql+asyncpg://porth:porth@postgres:5432/porth"
log_level = "INFO"

[porth.http]
host = "0.0.0.0"
port = 8080
# 终态回调重试窗口。Observe 短暂不可用时，Porth 在该窗口内重试；默认 5，这里放宽到 30 分钟。
callback_retry_minutes = __CALLBACK_RETRY_MINUTES__
# 未启用 [porth.http.users.*]：8080 只在 infrastructure 网络内暴露，主机仅绑 127.0.0.1。
# 若启用 Bearer token，需要同步给 ObservePorthService.submit() 的提交请求加 Authorization 头。

[porth.kannel]
host = "0.0.0.0"
port = 13013
# Kannel sendsms 接口不映射到主机，本链路不用。

[porth.delivery]
max_retries = 3
retry_delay = 5
backoff_factor = 2
max_retry_delay = 300
worker_count = __DELIVERY_WORKER_COUNT__

[porth.mo]
# 不配 url：模拟上行只写日志，不转发到业务服务。
reply = true

[porth.store]
dlr_timeout_hours = __DLR_TIMEOUT_HOURS__
retention_days = __RETENTION_DAYS__

[porth.smsc.sim]
host = "smsc"
port = 2775
system_id = "porth"
password = "demo"

# 所有号码固定走模拟 SMSC，号码前缀不参与选路；选路仍由 Channel 服务负责。
[porth.routing]
default = "sim"
