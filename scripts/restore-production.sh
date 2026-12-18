#!/usr/bin/env bash
# ==============================================================================
# A&L Talent + OpenCATS — Restauração a partir de um backup de produção
# ==============================================================================
# OPERAÇÃO DESTRUTIVA: substitui o banco e o conteúdo dos volumes de arquivos.
# Use apenas como último recurso (ver docs/BACKUP-RESTAURACAO.md). Para desfazer
# uma atualização de aplicação, prefira o rollback de código/imagem/dist.
#
# Uso:
#   bash scripts/restore-production.sh <dir-do-backup>            # só mostra o plano
#   bash scripts/restore-production.sh <dir-do-backup> --yes [opções]
#
# Opções:
#   --yes               confirma a execução (obrigatório; sem ele nada é alterado)
#   --stop-app          para os containers da API e do OpenCATS antes e os inicia
#                       de novo ao final (sem esta opção, eles precisam já estar parados)
#   --skip-db           não restaura o banco
#   --skip-files        não restaura os volumes de arquivos
#   --skip-pre-backup   não faz o backup de segurança do estado atual antes de restaurar
#                       (use só se o estado atual estiver irrecuperável)
#
# Passos: (1) verifica checksums/integridade do backup; (2) confere containers;
# (3) backup de segurança do estado atual (rótulo pre-restore); (4) recria o
# banco e carrega o dump; (5) substitui o conteúdo dos volumes; (6) confere
# contagens de tabelas/arquivos contra o manifest; (7) reinicia a aplicação.
#
# Variáveis (padrões = produção): DB_CONTAINER=ael_db_prod, API_CONTAINER=ael_api_prod,
# WEB_CONTAINER=ael_web_prod, UPLOADS_VOLUME=ael_uploads_data,
# ATTACHMENTS_VOLUME=ael_attachments_data, DB_NAME (padrão: o do manifest),
# BACKUP_ROOT=/opt/ael/backups (backup pre-restore e logs em restore-logs/),
# HELPER_IMAGE (padrão: imagem do container do banco).
# ==============================================================================

set -Eeuo pipefail
umask 077
export LC_ALL=C

SCRIPT_NAME="$(basename "$0")"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_SCRIPT="$SCRIPT_DIR/backup-production.sh"

BACKUP_ROOT="${BACKUP_ROOT:-/opt/ael/backups}"
DB_CONTAINER="${DB_CONTAINER:-ael_db_prod}"
API_CONTAINER="${API_CONTAINER:-ael_api_prod}"
WEB_CONTAINER="${WEB_CONTAINER:-ael_web_prod}"
UPLOADS_VOLUME="${UPLOADS_VOLUME:-ael_uploads_data}"
ATTACHMENTS_VOLUME="${ATTACHMENTS_VOLUME:-ael_attachments_data}"
DB_NAME="${DB_NAME:-}"
HELPER_IMAGE="${HELPER_IMAGE:-}"
RESTORE_LOG_DIR="${RESTORE_LOG_DIR:-$BACKUP_ROOT/restore-logs}"

SRC=""
CONFIRM=0
STOP_APP=0
SKIP_DB=0
SKIP_FILES=0
SKIP_PRE_BACKUP=0
LOG=""
STOPPED=()       # containers parados por este script
PRE_BACKUP_DIR=""
CHANGED=0        # 1 = algo já foi alterado no destino

ts() { date '+%Y-%m-%d %H:%M:%S%z'; }
log() {
  local line
  line="[$(ts)] $*"
  printf '%s\n' "$line"
  if [[ -n "$LOG" ]]; then printf '%s\n' "$line" >>"$LOG"; fi
}
warn() {
  local line
  line="[$(ts)] AVISO: $*"
  printf '%s\n' "$line" >&2
  if [[ -n "$LOG" ]]; then printf '%s\n' "$line" >>"$LOG"; fi
}
err() {
  local line
  line="[$(ts)] ERRO: $*"
  printf '%s\n' "$line" >&2
  if [[ -n "$LOG" ]]; then printf '%s\n' "$line" >>"$LOG"; fi
}
die() {
  err "$*"
  exit 1
}

on_err() {
  local rc=$1 line=$2 cmd=$3
  if ((BASH_SUBSHELL > 0)); then exit "$rc"; fi
  trap - ERR
  err "falha (código $rc) na linha $line de $SCRIPT_NAME: $cmd"
  exit "$rc"
}

on_exit() {
  local rc=$?
  [[ $rc -eq 0 ]] && return 0
  if [[ $CHANGED == 1 ]]; then
    err "RESTAURAÇÃO INTERROMPIDA NO MEIO — o banco/volumes podem estar em estado inconsistente."
    if [[ -n "$PRE_BACKUP_DIR" ]]; then err "Estado anterior salvo em: $PRE_BACKUP_DIR"; fi
    if [[ ${#STOPPED[@]} -gt 0 ]]; then
      err "Os containers ${STOPPED[*]} foram deixados PARADOS de propósito. Investigue antes de iniciá-los."
    fi
  elif [[ ${#STOPPED[@]} -gt 0 ]]; then
    warn "Nada foi alterado; reiniciando os containers parados: ${STOPPED[*]}"
    docker start "${STOPPED[@]}" >/dev/null || err "falha ao reiniciar ${STOPPED[*]}"
  fi
  if [[ -n "$LOG" ]]; then err "Log: $LOG"; fi
}

trap 'on_err "$?" "$LINENO" "$BASH_COMMAND"' ERR
trap on_exit EXIT
trap 'err "interrompido por sinal"; exit 130' INT
trap 'err "interrompido por sinal"; exit 143' TERM

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
}

# Executado DENTRO do container do banco: credenciais vêm do ambiente do container.
# shellcheck disable=SC2016
DB_SH_PRELUDE='set -eu
pw="${MARIADB_ROOT_PASSWORD:-${MYSQL_ROOT_PASSWORD:-}}"
db="${1:-${MARIADB_DATABASE:-${MYSQL_DATABASE:-}}}"
if [ -z "$pw" ]; then echo "MYSQL_ROOT_PASSWORD/MARIADB_ROOT_PASSWORD ausente no ambiente do container" >&2; exit 97; fi
if [ -z "$db" ]; then echo "nome do banco ausente" >&2; exit 98; fi
case "$db" in *[!A-Za-z0-9_]*) echo "nome de banco inválido: $db" >&2; exit 96;; esac
export MYSQL_PWD="$pw"
client="$(command -v mariadb || command -v mysql)"
'

db_exec() {
  local script=$1
  shift
  docker exec "$DB_CONTAINER" sh -c "$DB_SH_PRELUDE$script" sh "$DB_NAME" "$@"
}

container_running() {
  [[ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || true)" == "true" ]]
}

manifest_get() { # manifest_get <chave>
  sed -n "s/^$1=//p" "$SRC/manifest.txt" | head -n 1
}

parse_args() {
  [[ $# -ge 1 ]] || {
    usage
    exit 2
  }
  case "$1" in -h | --help)
    usage
    exit 0
    ;;
  esac
  SRC="$1"
  shift
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --yes) CONFIRM=1 ;;
      --stop-app) STOP_APP=1 ;;
      --skip-db) SKIP_DB=1 ;;
      --skip-files) SKIP_FILES=1 ;;
      --skip-pre-backup) SKIP_PRE_BACKUP=1 ;;
      *) die "opção desconhecida: $1 (use --help)" ;;
    esac
    shift
  done
  [[ $SKIP_DB == 1 && $SKIP_FILES == 1 ]] && die "--skip-db e --skip-files juntos: nada a restaurar"
  return 0
}

print_plan() {
  printf '\n'
  printf '======================================================================\n'
  printf ' PLANO DE RESTAURAÇÃO (A&L Talent)\n'
  printf '======================================================================\n'
  printf ' Backup de origem : %s\n' "$SRC"
  printf ' Criado em        : %s  (git %s, imagem API %s)\n' "$(manifest_get started_at)" "$(manifest_get git_sha)" "$(manifest_get api_image_ref)"
  if [[ $SKIP_DB == 0 ]]; then
    printf ' Banco            : DROP + CREATE do banco "%s" em %s e carga de %s\n' "$DB_NAME" "$DB_CONTAINER" "$(manifest_get db_dump)"
  fi
  if [[ $SKIP_FILES == 0 ]]; then
    printf ' Volumes          : conteúdo ATUAL apagado e substituído em %s e %s\n' "$UPLOADS_VOLUME" "$ATTACHMENTS_VOLUME"
  fi
  if [[ $SKIP_PRE_BACKUP == 0 ]]; then
    printf ' Antes de alterar : backup de segurança do estado atual em %s (rótulo pre-restore)\n' "$BACKUP_ROOT"
  else
    printf ' Antes de alterar : SEM backup de segurança (--skip-pre-backup)\n'
  fi
  if [[ $STOP_APP == 1 ]]; then
    printf ' Aplicação        : %s e %s serão parados e reiniciados ao final\n' "$API_CONTAINER" "$WEB_CONTAINER"
  else
    printf ' Aplicação        : %s e %s precisam estar PARADOS (ou use --stop-app)\n' "$API_CONTAINER" "$WEB_CONTAINER"
  fi
  printf ' Configuração     : NÃO é restaurada automaticamente (ver config.tar.gz)\n'
  printf '======================================================================\n\n'
}

restore_db() {
  local dump charset collation expected_tables tables
  dump="$SRC/$(manifest_get db_dump)"
  charset="$(manifest_get db_charset)"
  collation="$(manifest_get db_collation)"
  expected_tables="$(manifest_get db_tables)"
  [[ "$charset" =~ ^[a-z0-9_]+$ && "$collation" =~ ^[a-z0-9_]+$ ]] || die "charset/collation inválidos no manifest"
  log "4/6 Restaurando banco '$DB_NAME' ($charset/$collation) a partir de $(basename "$dump")..."
  CHANGED=1
  # shellcheck disable=SC2016
  gzip -dc "$dump" | docker exec -i "$DB_CONTAINER" sh -c "$DB_SH_PRELUDE"'
cs="$2"; co="$3"
"$client" -uroot -e "DROP DATABASE IF EXISTS \`$db\`; CREATE DATABASE \`$db\` CHARACTER SET $cs COLLATE $co;"
exec "$client" -uroot --default-character-set=utf8mb4 "$db"' sh "$DB_NAME" "$charset" "$collation" 2>>"$LOG"

  # shellcheck disable=SC2016
  tables="$(db_exec '"$client" -uroot -N -B -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = '"'"'BASE TABLE'"'"'" "$db"' 2>>"$LOG")"
  if [[ -n "$expected_tables" && "$tables" != "$expected_tables" ]]; then
    die "banco restaurado tem $tables tabelas; o manifest indica $expected_tables"
  fi
  log "    OK banco restaurado ($tables tabelas)"
  local t c
  for t in candidate joborder candidate_joborder attachment user candidate_auth; do
    # shellcheck disable=SC2016
    c="$(db_exec '"$client" -uroot -N -B -e "SELECT COUNT(*) FROM \`$2\`" "$db"' "$t" 2>/dev/null || echo 'n/d')"
    log "       $t: $c registro(s)"
  done
}

restore_volume() { # restore_volume <nome-lógico> <volume>
  local logical=$1 vol=$2 file="$SRC/$1.tar.gz" status expected files
  status="$(manifest_get "volume_${logical}_status")"
  if [[ ! -f "$file" ]]; then
    if [[ "$status" == "AUSENTE_IGNORADO" ]]; then
      warn "$logical: o backup não contém este volume (estava ausente na origem) — ignorado"
      return 0
    fi
    die "$logical: arquivo $file ausente no backup"
  fi
  docker volume inspect "$vol" >/dev/null 2>&1 ||
    die "volume '$vol' não existe. Crie-o subindo o banco com o compose (docker compose -f docker-compose.prod.yml up -d db) e rode de novo."
  log "5/6 Restaurando volume $vol a partir de $(basename "$file")..."
  CHANGED=1
  docker run --rm -i --network none --log-driver none -v "$vol":/data --entrypoint sh "$HELPER_IMAGE" \
    -c 'set -e; find /data -mindepth 1 -delete; tar --numeric-owner -C /data -xzf -' <"$file" 2>>"$LOG"
  expected="$(manifest_get "volume_${logical}_files")"
  files="$(docker run --rm --network none --log-driver none -v "$vol":/data:ro --entrypoint sh "$HELPER_IMAGE" \
    -c 'find /data -type f | wc -l' 2>>"$LOG" | tr -d ' ')"
  if [[ -n "$expected" && "$files" != "$expected" ]]; then
    die "volume $vol tem $files arquivos após restaurar; o manifest indica $expected"
  fi
  log "    OK $vol ($files arquivos)"
}

main() {
  parse_args "$@"
  command -v docker >/dev/null 2>&1 || die "docker não encontrado"
  [[ -f "$BACKUP_SCRIPT" ]] || die "script de backup não encontrado: $BACKUP_SCRIPT"
  [[ -d "$SRC" ]] || die "diretório de backup não encontrado: $SRC"
  SRC="$(cd "$SRC" && pwd)"
  [[ -f "$SRC/manifest.txt" ]] || die "manifest.txt ausente em $SRC"
  DB_NAME="${DB_NAME:-$(manifest_get db_name)}"
  [[ "$DB_NAME" =~ ^[A-Za-z0-9_]+$ ]] || die "nome de banco inválido: '$DB_NAME'"

  print_plan
  if [[ $CONFIRM != 1 ]]; then
    printf 'Nenhuma alteração foi feita. Para executar, repita o comando com --yes.\n'
    exit 2
  fi

  mkdir -p -- "$RESTORE_LOG_DIR"
  chmod 700 -- "$RESTORE_LOG_DIR"
  LOG="$RESTORE_LOG_DIR/restore_$(date '+%Y%m%d_%H%M%S')_$$.log"
  : >"$LOG"
  chmod 600 "$LOG"
  log "Restauração iniciada a partir de $SRC"

  log "1/6 Verificando integridade do backup..."
  bash "$BACKUP_SCRIPT" --verify "$SRC" >>"$LOG" 2>&1 ||
    die "o backup NÃO passou na verificação (checksums/integridade). Nada foi alterado. Detalhes: $LOG"
  log "    OK backup íntegro"

  log "2/6 Conferindo containers..."
  container_running "$DB_CONTAINER" || die "container do banco '$DB_CONTAINER' não está em execução"
  [[ -n "$HELPER_IMAGE" ]] || HELPER_IMAGE="$(docker inspect -f '{{.Image}}' "$DB_CONTAINER")"
  local c
  for c in "$API_CONTAINER" "$WEB_CONTAINER"; do
    if container_running "$c"; then
      [[ $STOP_APP == 1 ]] || die "o container '$c' está em execução. Pare a aplicação antes (ou use --stop-app). Nada foi alterado."
      log "    parando $c"
      docker stop "$c" >/dev/null
      STOPPED+=("$c")
    fi
  done

  if [[ $SKIP_PRE_BACKUP == 0 ]]; then
    log "3/6 Backup de segurança do estado atual (pre-restore)..."
    local out
    # shellcheck disable=SC2094  # o log só recebe appends (>> e tee -a), nunca é lido aqui
    out="$(BACKUP_ROOT="$BACKUP_ROOT" DB_CONTAINER="$DB_CONTAINER" API_CONTAINER="$API_CONTAINER" \
      UPLOADS_VOLUME="$UPLOADS_VOLUME" ATTACHMENTS_VOLUME="$ATTACHMENTS_VOLUME" DB_NAME="$DB_NAME" \
      BACKUP_LABEL=pre-restore bash "$BACKUP_SCRIPT" 2>>"$LOG" | tee -a "$LOG")" ||
      die "backup de segurança falhou; restauração abortada sem alterar nada. Se o estado atual for irrecuperável, use --skip-pre-backup."
    PRE_BACKUP_DIR="$(printf '%s\n' "$out" | sed -n 's/.*BACKUP CONCLUÍDO: //p' | tail -n 1)"
    log "    OK estado anterior salvo em $PRE_BACKUP_DIR"
  else
    warn "3/6 backup de segurança PULADO (--skip-pre-backup)"
  fi

  if [[ $SKIP_DB == 0 ]]; then restore_db; fi
  if [[ $SKIP_FILES == 0 ]]; then
    restore_volume uploads "$UPLOADS_VOLUME"
    restore_volume attachments "$ATTACHMENTS_VOLUME"
  fi

  log "6/6 Finalizando..."
  if [[ ${#STOPPED[@]} -gt 0 ]]; then
    log "    iniciando ${STOPPED[*]}"
    docker start "${STOPPED[@]}" >/dev/null
    STOPPED=()
  fi

  log "======================================================================"
  log "RESTAURAÇÃO CONCLUÍDA a partir de $SRC"
  if [[ -n "$PRE_BACKUP_DIR" ]]; then log "Estado anterior preservado em: $PRE_BACKUP_DIR"; fi
  log "Próximos passos:"
  log "  1. curl -fsS http://127.0.0.1:3001/api/health  (esperado: db connected)"
  log "  2. Login do RH, abrir um currículo recente, conferir vagas públicas."
  log "  3. Configuração (.env, compose) NÃO foi alterada. Para comparar:"
  log "     mkdir -m 700 /tmp/ael-cfg && tar -xzf '$SRC/config.tar.gz' -C /tmp/ael-cfg"
  if [[ -f "$SRC/api_unmounted_uploads.tar.gz" ]]; then
    log "  4. O backup contém api_unmounted_uploads.tar.gz (uploads que estavam fora do volume)."
    log "     Ver docs/BACKUP-RESTAURACAO.md, seção 'uploads fora do volume'."
  fi
  log "Log: $LOG"
  log "======================================================================"
}

main "$@"
