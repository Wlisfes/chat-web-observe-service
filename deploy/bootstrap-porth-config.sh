#!/usr/bin/env sh
# 从环境变量渲染 porth.config.toml（Porth 只读 TOML，不支持环境变量覆盖）。
# 不设置任何 PORTH_* 变量时，生成结果与部署基线完全一致，可反复执行。
# 用法：PORTH_CALLBACK_RETRY_MINUTES=60 ./bootstrap-porth-config.sh
set -eu

dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
tpl="$dir/porth.config.toml.tpl"
out="$dir/porth.config.toml"

callback_retry_minutes=${PORTH_CALLBACK_RETRY_MINUTES:-30}
delivery_worker_count=${PORTH_DELIVERY_WORKER_COUNT:-10}
dlr_timeout_hours=${PORTH_DLR_TIMEOUT_HOURS:-48}
retention_days=${PORTH_RETENTION_DAYS:-7}

check_positive_int() {
    name=$1
    value=$2
    case "$value" in
        ''|*[!0-9]*)
            echo "$name 必须是正整数，当前值：$value" >&2
            exit 1
            ;;
    esac
    if [ "$value" -lt 1 ]; then
        echo "$name 必须不小于 1，当前值：$value" >&2
        exit 1
    fi
}

check_positive_int PORTH_CALLBACK_RETRY_MINUTES "$callback_retry_minutes"
check_positive_int PORTH_DELIVERY_WORKER_COUNT "$delivery_worker_count"
check_positive_int PORTH_DLR_TIMEOUT_HOURS "$dlr_timeout_hours"
check_positive_int PORTH_RETENTION_DAYS "$retention_days"

if [ ! -f "$tpl" ]; then
    echo "缺少模板：$tpl" >&2
    exit 1
fi

tmp="$out.tmp.$$"
trap 'rm -f "$tmp"' EXIT INT TERM

sed \
    -e "s|__CALLBACK_RETRY_MINUTES__|$callback_retry_minutes|g" \
    -e "s|__DELIVERY_WORKER_COUNT__|$delivery_worker_count|g" \
    -e "s|__DLR_TIMEOUT_HOURS__|$dlr_timeout_hours|g" \
    -e "s|__RETENTION_DAYS__|$retention_days|g" \
    "$tpl" >"$tmp"

if grep -v '^#' "$tmp" | grep -q '__[A-Z_]*__'; then
    echo "模板存在未替换的占位符，渲染失败" >&2
    exit 1
fi

if [ -f "$out" ] && cmp -s "$tmp" "$out"; then
    rm -f "$tmp"
    echo "porth.config.toml 已是最新（未改动）"
else
    mv "$tmp" "$out"
    echo "已生成 $out"
fi

echo "  callback_retry_minutes = $callback_retry_minutes"
echo "  delivery.worker_count  = $delivery_worker_count"
echo "  store.dlr_timeout_hours= $dlr_timeout_hours"
echo "  store.retention_days   = $retention_days"
