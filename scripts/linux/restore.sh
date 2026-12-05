#!/usr/bin/env bash
# 从 backup.sh 的 tar.gz 恢复：核对版本 → 停服务 → 可选导库 → 换 config/ 与 data/ → 修属主 → 启动
# 用法：ZHANGE_RESTORE_CONFIRM=YES ZHANGE_RESTORE_ARCHIVE=/path/zhange-*.tar.gz ./scripts/linux/restore.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export ZHANGE_LOG_TAG="${ZHANGE_LOG_TAG:-restore}"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

ARCHIVE="${ZHANGE_RESTORE_ARCHIVE:-}"
BACKUP_UTIL="${REPO_ROOT}/scripts/common/backup_util.py"

[[ -n "${ARCHIVE}" && -f "${ARCHIVE}" ]] || die "设置 ZHANGE_RESTORE_ARCHIVE 为 backup.sh 产出的 tar.gz"
need_cmd python3

if [[ "${ZHANGE_RESTORE_CONFIRM:-}" != "YES" ]]; then
  die "将覆盖当前库与 data/、config/。确认后：ZHANGE_RESTORE_CONFIRM=YES ZHANGE_RESTORE_ARCHIVE=... $0"
fi

mkdir -p "${TMP_DIR}"
umask 077
WORKDIR="$(mktemp -d "${TMP_DIR}/zhange-restore.XXXXXX")"
STAGE_TAG="pre-restore.$$"
SWAPPED_DESTS=()
STAGED_NEW=()
RESTORE_COMMITTED=0

rollback_staged() {
  local idx dest backup staged
  for staged in "${STAGED_NEW[@]+"${STAGED_NEW[@]}"}"; do
    rm -rf "${staged}" 2>/dev/null || true
  done
  if [[ "${RESTORE_COMMITTED}" -eq 0 && "${#SWAPPED_DESTS[@]}" -gt 0 ]]; then
    log "WARN: 恢复中断，正在回滚已替换目录/文件"
    for ((idx = ${#SWAPPED_DESTS[@]} - 1; idx >= 0; idx--)); do
      dest="${SWAPPED_DESTS[idx]}"
      backup="${dest}.${STAGE_TAG}"
      rm -rf "${dest}" 2>/dev/null || true
      if [[ -e "${backup}" || -L "${backup}" ]]; then
        mv "${backup}" "${dest}" 2>/dev/null || true
      fi
    done
  fi
}

cleanup_restore() {
  local rc=$?
  if [[ "${rc}" -ne 0 && "${RESTORE_COMMITTED}" -eq 0 ]]; then
    rollback_staged
  fi
  rm -rf "${WORKDIR}"
  fix_tree_owner
}
trap cleanup_restore EXIT

python3 "${BACKUP_UTIL}" unpack --archive "${ARCHIVE}" --dest "${WORKDIR}"
python3 "${BACKUP_UTIL}" inspect --root "${REPO_ROOT}" --dir "${WORKDIR}"

HOST_DB_CONFIG="${REPO_ROOT}/config/database.json"
HAD_HOST_DB_CONFIG=0
if [[ -f "${HOST_DB_CONFIG}" ]]; then
  HAD_HOST_DB_CONFIG=1
fi
USE_ARCHIVE_DB_CONFIG="${ZHANGE_RESTORE_USE_ARCHIVE_DB_CONFIG:-0}"

log "停止应用"
stop_app

if ! python3 "${BACKUP_UTIL}" load-db --root "${REPO_ROOT}" --dir "${WORKDIR}"; then
  die "导库失败：config/ 与 data/ 未改动，应用保持停止；处理后重跑 restore"
fi

# 保留目标机 config/database.json（避免演练/跨机恢复把归档里的生产 DB 配置覆写上来并连回线上库）
if [[ -d "${WORKDIR}/config" && "${USE_ARCHIVE_DB_CONFIG}" != "1" ]]; then
  if [[ "${HAD_HOST_DB_CONFIG}" -eq 1 ]]; then
    log "保留本机 config/database.json（如需采用归档内数据库配置请设 ZHANGE_RESTORE_USE_ARCHIVE_DB_CONFIG=1）"
    cp -a "${HOST_DB_CONFIG}" "${WORKDIR}/config/database.json"
  elif [[ -n "${DATABASE_URL:-}" && -f "${WORKDIR}/config/database.json" ]]; then
    log "已通过 DATABASE_URL 指定目标库，跳过写入归档内的 config/database.json"
    rm -f "${WORKDIR}/config/database.json"
  fi
fi

swap_path() {
  local src="$1" dest="$2"
  local parent staged backup
  [[ -e "${src}" ]] || return 0
  parent="$(dirname "${dest}")"
  mkdir -p "${parent}"
  staged="${dest}.restore-new.$$"
  backup="${dest}.${STAGE_TAG}"
  rm -rf "${staged}" "${backup}"
  STAGED_NEW+=("${staged}")
  cp -a "${src}" "${staged}"
  if [[ -e "${dest}" || -L "${dest}" ]]; then
    mv "${dest}" "${backup}"
  fi
  SWAPPED_DESTS+=("${dest}")
  mv "${staged}" "${dest}"
}

if [[ -d "${WORKDIR}/config" ]]; then
  log "恢复 config/"
  swap_path "${WORKDIR}/config" "${REPO_ROOT}/config"
fi
if [[ -f "${WORKDIR}/.env" ]]; then
  swap_path "${WORKDIR}/.env" "${REPO_ROOT}/.env"
  chmod 600 "${REPO_ROOT}/.env"
fi

mkdir -p "${REPO_ROOT}/data"
swap_path "${WORKDIR}/data/runtime" "${REPO_ROOT}/data/runtime"
swap_path "${WORKDIR}/data/uploads" "${REPO_ROOT}/data/uploads"
swap_path "${WORKDIR}/data/models" "${REPO_ROOT}/data/models"
# 旧归档：var/data、var/uploads（权重仍在 runtime 里，启动时 migrate 会拆到 models/）
if [[ ! -d "${WORKDIR}/data/runtime" ]]; then
  swap_path "${WORKDIR}/var/data" "${REPO_ROOT}/data/runtime"
fi
if [[ ! -d "${WORKDIR}/data/uploads" ]]; then
  swap_path "${WORKDIR}/var/uploads" "${REPO_ROOT}/data/uploads"
fi

RESTORE_COMMITTED=1
for dest in "${SWAPPED_DESTS[@]+"${SWAPPED_DESTS[@]}"}"; do
  rm -rf "${dest}.${STAGE_TAG}" 2>/dev/null || true
done

fix_tree_owner
tighten_runtime_perms

if [[ "${ZHANGE_RESTORE_NO_START:-0}" == "1" ]]; then
  log "已设置 ZHANGE_RESTORE_NO_START=1，跳过自动启动。请核对配置后手动启动。"
else
  log "启动应用"
  start_app
  log "恢复完成。请登录验证。"
fi
