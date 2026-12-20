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
# REST 状态回调的重试窗口，仅 porth.api=rest 时生效；Observe 短暂不可用时，Porth 在该窗口内重试；默认 5，这里放宽到 30 分钟。
callback_retry_minutes = __CALLBACK_RETRY_MINUTES__
# 8080 上的 REST 状态查询接口 /api/v1/sms/status/{id} 供 Observe 对账补查（Nacos porth.statusUrl）。
# 未启用 [porth.http.users.*]：8080 只在 infrastructure 网络内暴露，主机仅绑 127.0.0.1。

[porth.kannel]
host = "0.0.0.0"
port = 13013
# Observe 经此 Kannel 兼容接口提交短信（Nacos porth.url=http://porth:13013/cgi-bin/sendsms），
# 终态由 dlr-url 回调 Observe 的 GET /porth/webhook，并带回回执正文里的失败原因。
# Kannel 回调只重试 3 次，漏掉的回执由 Observe 对账补齐；未配置 [porth.kannel.users.*]，仅容器网络内可访问。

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
