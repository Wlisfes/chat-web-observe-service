const test = require('node:test')
const assert = require('node:assert/strict')
const { createObserveConfig, validateObserveConfig } = require('../deploy/bootstrap-nacos-config.cjs')

const source = `server:
  port: 5070
gateway:
  feign:
    service_token: "token"
    url: http://chat-web-gateway-service:5000
    timeout: 3000
  principal:
    secret: "secret"
    maxAgeSeconds: 60
redis:
  host: chat-web-redis
rabbitmq:
  host: chat-web-rabbitmq
  port: 5672
  username: observe
  password: pass
  vhost: /chat-sms
`

test('Observe Nacos 配置包含 HTTP 5100、TCP 5101 和 SRM 只读库连接', () => {
    const content = createObserveConfig(source, { OBSERVE_MYSQL_USERNAME: 'chat_web_observe_service', OBSERVE_MYSQL_PASSWORD: 'pass' })
    validateObserveConfig(content)
    assert.match(content, /port: 5100/)
    assert.match(content, /tcp:\n  host: "0.0.0.0"\n  port: 5101/)
    assert.match(content, /username: "chat_web_observe_service"/)
    assert.match(content, /redis:\n  host: chat-web-redis\n  port: 6379\n  database: 8/)
    assert.match(content, /ledger:\n  redis:\n    enabled: false\n    ttlSeconds: 172800/)
    assert.match(content, /rabbitmq:\n  host: chat-web-rabbitmq/)
    assert.match(content, /vhost: \/chat-sms/)
    assert.match(content, /prefetch: 10/)
    assert.match(content, /porth:\n  enabled: false/)
    assert.match(content, /callbackUrl: http:\/\/chat-web-observe-service:5100\/porth\/webhook/)
})

test('缺少 TCP 配置时校验失败', () => {
    assert.throws(() => validateObserveConfig('server:\n  port: 5100\n'), /tcp\.port/)
})
