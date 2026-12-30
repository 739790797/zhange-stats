#!/usr/bin/env bash
# 备份：config/ + data/runtime + data/uploads + data/models + manifest.json（VERSION、迁移版本）。
# MySQL 另打 zhange.sql（utf8mb4）；SQLite 用在线备份 API 取一致副本。不打包更新暂存、锁与缓存。
# 默认写入本安装树 data/backups/。覆盖：ZHANGE_BACKUP_DIR  ZHANGE_BACKUP_KEEP_DAYS=14
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export ZHANGE_LOG_TAG="${ZHANGE_LOG_TAG:-backup}"
# shellcheck source=./_lib.sh
source "${SCRIPT_DIR}/_lib.sh"

BACKUP_ROOT="${ZHANGE_BACKUP_DIR:-${REPO_ROOT}/data/backups}"
KEEP_DAYS="${ZHANGE_BACKUP_KEEP_DAYS:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"

need_cmd python3
[[ "${KEEP_DAYS}" =~ ^[0-9]+$ ]] || die "ZHANGE_BACKUP_KEEP_DAYS 须为非负整数"

mkdir -p "${TMP_DIR}" "${BACKUP_ROOT}"
chmod 700 "${BACKUP_ROOT}"
if [[ "${EUID}" -eq 0 ]] && id -u "${SERVICE_USER}" >/dev/null 2>&1; then
  SVC_GROUP="$(id -gn "${SERVICE_USER}")"
  chown "${SERVICE_USER}:${SVC_GROUP}" "${TMP_DIR}"
  if [[ "${BACKUP_ROOT}" == "${REPO_ROOT}/"* ]]; then
    chown "${SERVICE_USER}:${SVC_GROUP}" "${BACKUP_ROOT}"
  fi
fi

umask 077
# root 跑脚本时也以服务用户身份创建暂存目录并执行 backup_util.py，避免 SQLite 回退读写时留下 root 属主 -wal/-shm
WORKDIR="$(as_service_user mktemp -d "${TMP_DIR}/zhange-backup.XXXXXX")"
trap 'rm -rf "${WORKDIR}"' EXIT

PREFIX=zhange
OPTIONS=()
if [[ "${ZHANGE_BACKUP_FILES_ONLY:-0}" == "1" ]]; then
  PREFIX=files-zhange
  OPTIONS+=(--files-only)
fi
STAGE_ARCHIVE="${WORKDIR}/${PREFIX}-${STAMP}.tar.gz"
ARCHIVE="${BACKUP_ROOT}/${PREFIX}-${STAMP}.tar.gz"
as_service_user python3 "${REPO_ROOT}/scripts/common/backup_util.py" backup \
  --root "${REPO_ROOT}" --out "${STAGE_ARCHIVE}" --work "${WORKDIR}/work" "${OPTIONS[@]}"

mv "${STAGE_ARCHIVE}" "${ARCHIVE}"
chmod 600 "${ARCHIVE}"
if [[ "${EUID}" -eq 0 ]] && id -u "${SERVICE_USER}" >/dev/null 2>&1 && [[ "${BACKUP_ROOT}" == "${REPO_ROOT}/"* ]]; then
  chown "${SERVICE_USER}:${SVC_GROUP}" "${ARCHIVE}"
fi

if (( KEEP_DAYS > 0 )); then
  log "保留 ${KEEP_DAYS} 天"
  find "${BACKUP_ROOT}" -maxdepth 1 -name "${PREFIX}-*.tar.gz" -mtime "+${KEEP_DAYS}" -delete || true
else
  log "ZHANGE_BACKUP_KEEP_DAYS=0，不自动清理旧备份"
fi
log "完成 ${ARCHIVE}"
