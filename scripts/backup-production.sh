#!/usr/bin/env bash
# ==============================================================================
# A&L Talent + OpenCATS — Backup de produção (banco + arquivos + configuração)
# ==============================================================================
# Uso:
#   bash scripts/backup-production.sh                 # cria um backup novo
#   bash scripts/backup-production.sh --verify <dir>  # reverifica um backup
#   bash scripts/backup-production.sh --help
#
# Cada execução cria um diretório NOVO em $BACKUP_ROOT:
#   ael_backup_AAAAMMDD_HHMMSS[_rotulo]/
#     db_<banco>.sql.gz          dump consistente (mariadb-dump --single-transaction)
#     uploads.tar.gz             volume de currículos/documentos (ael_uploads_data)
#     attachments.tar.gz         volume de anexos do OpenCATS (ael_attachments_data)
#     config.tar.gz              .env*, docker-compose.prod.yml, opencats/config.php
#     frontend_dist.tar.gz       build do frontend (se existir)
#     api_image.tar.gz           imagem Docker da API (só com SAVE_API_IMAGE=1)
#     manifest.txt               metadados (git SHA, imagem da API, contagens...)
#     SHA256SUMS                 checksums de todos os artefatos acima
#     BACKUP_COMPLETED           marcador de sucesso (só existe se tudo deu certo)
#     backup.log                 log da execução
# Se algo falhar, o diretório recebe o arquivo FAILED e é renomeado para
# <nome>.FAILED — um backup parcial nunca fica parecendo válido.
#
# Nada é apagado: não há rotação, a menos que RETENTION_DAYS seja definido.
#
# Configuração (variáveis de ambiente; padrões = produção):
#   BACKUP_ROOT            /opt/ael/backups
#   APP_DIR                diretório do repositório (padrão: pasta-pai deste script)
#   COMPOSE_FILE           $APP_DIR/docker-compose.prod.yml
#   ENV_FILE               arquivo(s) .env a copiar, separados por ':'
#                          (padrão: $APP_DIR/.env e $APP_DIR/.env.production que existirem)
#   FRONTEND_DIST_DIR      $APP_DIR/frontend/dist
#   OPENCATS_CONFIG        $APP_DIR/opencats/config.php
#   DB_CONTAINER           ael_db_prod
#   DB_NAME                (vazio = MYSQL_DATABASE do próprio container)
#   API_CONTAINER          ael_api_prod
#   UPLOADS_VOLUME         ael_uploads_data
#   ATTACHMENTS_VOLUME     ael_attachments_data
#   ATTACHMENTS_OPTIONAL   0  (1 = não falhar se o volume de anexos não existir)
#   API_UPLOAD_DEFAULT_DIR /opencats/upload (destino da API quando UPLOAD_PATH não está definido)
#   HELPER_IMAGE           (vazio = mesma imagem do container do banco; evita pull)
#   SAVE_API_IMAGE         0  (1 = incluir 'docker save' da imagem da API em execução)
#   BACKUP_LABEL           sufixo opcional do diretório, ex.: pre-deploy
#   BACKUP_TIMESTAMP       (vazio = agora) formato AAAAMMDD_HHMMSS
#   MIN_FREE_MB            1024 (espaço livre mínimo em BACKUP_ROOT)
#   RETENTION_DAYS         (vazio = DESLIGADO) apaga backups COMPLETOS mais antigos que N dias
#   RETENTION_MIN_KEEP     14 (com retenção ligada, mantém sempre os N backups completos mais recentes)
# ==============================================================================

# shellcheck disable=SC2016  # aspas simples intencionais: variáveis expandem DENTRO do container do banco
set -Eeuo pipefail
umask 077
export LC_ALL=C

SCRIPT_NAME="$(basename "$0")"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

BACKUP_ROOT="${BACKUP_ROOT:-/opt/ael/backups}"
APP_DIR="${APP_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
COMPOSE_FILE="${COMPOSE_FILE:-$APP_DIR/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-}"
FRONTEND_DIST_DIR="${FRONTEND_DIST_DIR:-$APP_DIR/frontend/dist}"
OPENCATS_CONFIG="${OPENCATS_CONFIG:-$APP_DIR/opencats/config.php}"
DB_CONTAINER="${DB_CONTAINER:-ael_db_prod}"
DB_NAME="${DB_NAME:-}"
API_CONTAINER="${API_CONTAINER:-ael_api_prod}"
UPLOADS_VOLUME="${UPLOADS_VOLUME:-ael_uploads_data}"
ATTACHMENTS_VOLUME="${ATTACHMENTS_VOLUME:-ael_attachments_data}"
ATTACHMENTS_OPTIONAL="${ATTACHMENTS_OPTIONAL:-0}"
API_UPLOAD_DEFAULT_DIR="${API_UPLOAD_DEFAULT_DIR:-/opencats/upload}"
HELPER_IMAGE="${HELPER_IMAGE:-}"
SAVE_API_IMAGE="${SAVE_API_IMAGE:-0}"
BACKUP_LABEL="${BACKUP_LABEL:-}"
BACKUP_TIMESTAMP="${BACKUP_TIMESTAMP:-}"
MIN_FREE_MB="${MIN_FREE_MB:-1024}"
RETENTION_DAYS="${RETENTION_DAYS:-}"
RETENTION_MIN_KEEP="${RETENTION_MIN_KEEP:-14}"

# Estado interno
DIR=""            # diretório do backup em andamento
LOG=""            # log dentro do diretório do backup
CREATED=0         # 1 = este processo criou $DIR (só então pode marcá-lo como FAILED)
COMPLETED=0       # 1 = backup concluído e verificado
WARNINGS=0
ARTIFACTS=()      # artefatos cobertos pelo SHA256SUMS (nomes relativos a $DIR)
MANIFEST=()       # linhas chave=valor do manifest.txt

# ------------------------------------------------------------------------------
# Log e tratamento de erro
# ------------------------------------------------------------------------------
ts() { date '+%Y-%m-%d %H:%M:%S%z'; }

log() {
  local line
  line="[$(ts)] $*"
  printf '%s\n' "$line"
  if [[ -n "$LOG" && -d "$(dirname "$LOG")" ]]; then printf '%s\n' "$line" >>"$LOG"; fi
}

warn() {
  local line
  WARNINGS=$((WARNINGS + 1))
  line="[$(ts)] AVISO: $*"
  printf '%s\n' "$line" >&2
  if [[ -n "$LOG" && -d "$(dirname "$LOG")" ]]; then printf '%s\n' "$line" >>"$LOG"; fi
}

err() {
  local line
  line="[$(ts)] ERRO: $*"
  printf '%s\n' "$line" >&2
  if [[ -n "$LOG" && -d "$(dirname "$LOG")" ]]; then printf '%s\n' "$line" >>"$LOG"; fi
}

die() {
  err "$*"
  exit 1
}

on_err() {
  local rc=$1 line=$2 cmd=$3
  # Em subshells ($(...), ( ... )) apenas propaga o código: o shell principal reporta.
  if ((BASH_SUBSHELL > 0)); then exit "$rc"; fi
  trap - ERR
  err "falha (código $rc) na linha $line de $SCRIPT_NAME: $cmd"
  if [[ -n "$LOG" && -f "$LOG" ]]; then
    printf '%s\n' "----- últimas linhas de $LOG -----" >&2
    tail -n 15 "$LOG" >&2 || true
  fi
  exit "$rc"
}

mark_failed() {
  local rc=$1
  [[ $CREATED == 1 && $COMPLETED != 1 && -n "$DIR" && -d "$DIR" ]] || return 0
  {
    printf 'status=FAILED\n'
    printf 'exit_code=%s\n' "$rc"
    printf 'failed_at=%s\n' "$(ts)"
    printf 'detalhes=ver backup.log\n'
  } >"$DIR/FAILED" 2>/dev/null || true
  chmod 600 "$DIR/FAILED" 2>/dev/null || true
  rm -rf -- "$DIR/.staging" 2>/dev/null || true
  local failed_dir="$DIR.FAILED"
  if [[ ! -e "$failed_dir" ]] && mv -- "$DIR" "$failed_dir" 2>/dev/null; then
    DIR="$failed_dir"
    LOG="$DIR/backup.log"
  fi
  err "BACKUP FALHOU — conteúdo parcial NÃO é utilizável: $DIR (log: $DIR/backup.log)"
}

on_exit() {
  local rc=$?
  if [[ $rc -ne 0 ]]; then mark_failed "$rc"; fi
}

trap 'on_err "$?" "$LINENO" "$BASH_COMMAND"' ERR
trap on_exit EXIT
trap 'err "interrompido por sinal"; exit 130' INT
trap 'err "interrompido por sinal"; exit 143' TERM

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
}

# ------------------------------------------------------------------------------
# Utilitários
# ------------------------------------------------------------------------------
require_cmd() {
  local c
  for c in "$@"; do
    command -v "$c" >/dev/null 2>&1 || die "comando obrigatório não encontrado: $c"
  done
}

is_true() { [[ "${1:-0}" == "1" || "${1:-}" == "true" || "${1:-}" == "yes" ]]; }

human_size() { du -h -- "$1" | cut -f1; }

add_artifact() {
  chmod 600 -- "$DIR/$1"
  ARTIFACTS+=("$1")
}

# Prelúdio executado DENTRO do container do banco: lê as credenciais do próprio
# ambiente do container, para que nenhuma senha apareça na lista de processos do
# host nem passe por este script. $1 = nome do banco (vazio = MYSQL_DATABASE).
# shellcheck disable=SC2016
DB_SH_PRELUDE='set -eu
pw="${MARIADB_ROOT_PASSWORD:-${MYSQL_ROOT_PASSWORD:-}}"
db="${1:-${MARIADB_DATABASE:-${MYSQL_DATABASE:-}}}"
if [ -z "$pw" ]; then echo "MYSQL_ROOT_PASSWORD/MARIADB_ROOT_PASSWORD ausente no ambiente do container" >&2; exit 97; fi
if [ -z "$db" ]; then echo "nome do banco ausente (DB_NAME/MYSQL_DATABASE)" >&2; exit 98; fi
case "$db" in *[!A-Za-z0-9_]*) echo "nome de banco inválido: $db" >&2; exit 96;; esac
export MYSQL_PWD="$pw"
client="$(command -v mariadb || command -v mysql)"
dumper="$(command -v mariadb-dump || command -v mysqldump)"
'

db_exec() { # db_exec <script-sh> [args...]  (sem stdin)
  local script=$1
  shift
  docker exec "$DB_CONTAINER" sh -c "$DB_SH_PRELUDE$script" sh "$DB_NAME" "$@"
}

container_running() {
  [[ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null || true)" == "true" ]]
}

# ------------------------------------------------------------------------------
# Verificação de um backup existente
# ------------------------------------------------------------------------------
verify_backup() {
  local d=$1 fails=0 f
  [[ -d "$d" ]] || { err "diretório de backup não encontrado: $d"; return 1; }
  d="$(cd "$d" && pwd)"
  log "Verificando backup: $d"

  if [[ "$d" == *.FAILED || -e "$d/FAILED" ]]; then
    err "backup marcado como FAILED — não utilizável"
    fails=$((fails + 1))
  fi
  if [[ ! -f "$d/BACKUP_COMPLETED" ]]; then
    err "marcador BACKUP_COMPLETED ausente (backup incompleto ou interrompido)"
    fails=$((fails + 1))
  fi
  if [[ ! -f "$d/SHA256SUMS" ]]; then
    err "SHA256SUMS ausente"
    return 1
  fi

  # 1) Checksums de todos os artefatos listados
  if (cd "$d" && sha256sum --strict -c SHA256SUMS); then
    log "OK  checksums SHA-256"
  else
    err "checksums SHA-256 NÃO conferem (arquivo alterado, corrompido ou ausente)"
    fails=$((fails + 1))
  fi

  # 2) O próprio SHA256SUMS confere com o hash gravado no marcador de sucesso
  if [[ -f "$d/BACKUP_COMPLETED" ]]; then
    local expected actual
    expected="$(sed -n 's/^sha256sums_sha256=//p' "$d/BACKUP_COMPLETED")"
    actual="$(sha256sum "$d/SHA256SUMS" | cut -d' ' -f1)"
    if [[ -n "$expected" && "$expected" == "$actual" ]]; then
      log "OK  SHA256SUMS confere com BACKUP_COMPLETED"
    else
      err "SHA256SUMS foi alterado depois da conclusão do backup"
      fails=$((fails + 1))
    fi
  fi

  # 3) Arquivos no diretório que não estão cobertos pelo SHA256SUMS
  while IFS= read -r -d '' f; do
    f="${f#"$d"/}"
    case "$f" in SHA256SUMS | BACKUP_COMPLETED | backup.log | FAILED) continue ;; esac
    if ! cut -c67- "$d/SHA256SUMS" | grep -qxF -- "$f"; then
      err "arquivo não listado no SHA256SUMS: $f"
      fails=$((fails + 1))
    fi
  done < <(find "$d" -mindepth 1 -maxdepth 1 -type f -print0)

  # 4) Dump do banco presente e completo
  local dumps=()
  while IFS= read -r -d '' f; do dumps+=("$f"); done < <(find "$d" -maxdepth 1 -type f -name 'db_*.sql.gz' -print0)
  if [[ ${#dumps[@]} -ne 1 ]]; then
    err "esperado exatamente 1 dump db_*.sql.gz, encontrados: ${#dumps[@]}"
    fails=$((fails + 1))
  else
    if gzip -t "${dumps[0]}" 2>/dev/null && gzip -dc "${dumps[0]}" | tail -n 1 | grep -q '^-- Dump completed'; then
      log "OK  dump do banco íntegro e completo ($(basename "${dumps[0]}"))"
    else
      err "dump do banco corrompido ou truncado (sem '-- Dump completed'): $(basename "${dumps[0]}")"
      fails=$((fails + 1))
    fi
  fi

  # 5) Arquivos tar.gz legíveis
  while IFS= read -r -d '' f; do
    if gzip -t "$f" 2>/dev/null && tar -tzf "$f" >/dev/null 2>&1; then
      log "OK  $(basename "$f") ($(tar -tzf "$f" | wc -l | tr -d ' ') entradas)"
    else
      err "arquivo tar.gz ilegível: $(basename "$f")"
      fails=$((fails + 1))
    fi
  done < <(find "$d" -maxdepth 1 -type f -name '*.tar.gz' -print0)

  # 6) Permissões (aviso apenas)
  local mode
  mode="$(stat -c '%a' "$d" 2>/dev/null || echo '?')"
  [[ "$mode" == "700" ]] || warn "permissão do diretório é $mode (esperado 700)"
  while IFS= read -r -d '' f; do
    mode="$(stat -c '%a' "$f" 2>/dev/null || echo '?')"
    [[ "$mode" == "600" ]] || warn "permissão de $(basename "$f") é $mode (esperado 600)"
  done < <(find "$d" -mindepth 1 -maxdepth 1 -type f -print0)

  if [[ $fails -gt 0 ]]; then
    err "VERIFICAÇÃO FALHOU: $fails problema(s) em $d"
    return 1
  fi
  log "VERIFICAÇÃO OK: $d"
  return 0
}

# ------------------------------------------------------------------------------
# Etapas do backup
# ------------------------------------------------------------------------------
preflight() {
  require_cmd docker sha256sum gzip tar date find stat du df sed grep awk tail
  docker info >/dev/null 2>&1 || die "Docker indisponível (daemon parado ou sem permissão no socket)"

  container_running "$DB_CONTAINER" || die "container do banco '$DB_CONTAINER' não está em execução"
  if [[ -z "$HELPER_IMAGE" ]]; then
    HELPER_IMAGE="$(docker inspect -f '{{.Image}}' "$DB_CONTAINER")"
  fi

  [[ -z "$BACKUP_LABEL" || "$BACKUP_LABEL" =~ ^[A-Za-z0-9-]{1,40}$ ]] ||
    die "BACKUP_LABEL inválido (use apenas letras, números e '-'): $BACKUP_LABEL"
  [[ -z "$BACKUP_TIMESTAMP" || "$BACKUP_TIMESTAMP" =~ ^[0-9]{8}_[0-9]{6}$ ]] ||
    die "BACKUP_TIMESTAMP inválido (formato AAAAMMDD_HHMMSS): $BACKUP_TIMESTAMP"
  [[ "$MIN_FREE_MB" =~ ^[0-9]+$ ]] || die "MIN_FREE_MB inválido: $MIN_FREE_MB"
  if [[ -n "$RETENTION_DAYS" ]]; then
    [[ "$RETENTION_DAYS" =~ ^[0-9]+$ && "$RETENTION_DAYS" -ge 1 ]] || die "RETENTION_DAYS inválido: $RETENTION_DAYS"
    [[ "$RETENTION_MIN_KEEP" =~ ^[0-9]+$ && "$RETENTION_MIN_KEEP" -ge 1 ]] || die "RETENTION_MIN_KEEP inválido: $RETENTION_MIN_KEEP"
  fi

  if [[ ! -d "$BACKUP_ROOT" ]]; then
    mkdir -p -- "$BACKUP_ROOT"
    chmod 700 -- "$BACKUP_ROOT"
  fi
  local mode
  mode="$(stat -c '%a' "$BACKUP_ROOT")"
  [[ "$mode" == "700" ]] || warn "BACKUP_ROOT ($BACKUP_ROOT) tem permissão $mode; recomendado: chmod 700"

  local free_mb
  free_mb="$(df -Pm -- "$BACKUP_ROOT" | awk 'NR==2 {print $4}')"
  [[ "$free_mb" =~ ^[0-9]+$ ]] || die "não foi possível medir o espaço livre em $BACKUP_ROOT"
  [[ "$free_mb" -ge "$MIN_FREE_MB" ]] || die "espaço livre insuficiente em $BACKUP_ROOT: ${free_mb}MB < ${MIN_FREE_MB}MB"
}

acquire_lock() {
  if command -v flock >/dev/null 2>&1; then
    exec 9>>"$BACKUP_ROOT/.backup.lock"
    flock -n 9 || die "outro backup já está em execução (lock: $BACKUP_ROOT/.backup.lock)"
  else
    warn "flock indisponível: sem proteção contra execuções simultâneas"
  fi
}

create_backup_dir() {
  local stamp name
  stamp="${BACKUP_TIMESTAMP:-$(date '+%Y%m%d_%H%M%S')}"
  name="ael_backup_${stamp}${BACKUP_LABEL:+_$BACKUP_LABEL}"
  DIR="$BACKUP_ROOT/$name"
  if [[ -e "$DIR" || -e "$DIR.FAILED" ]]; then
    die "já existe um backup com este nome; nada foi sobrescrito: $DIR"
  fi
  # mkdir sem -p é atômico: falha se outro processo criou o mesmo nome
  mkdir -m 700 -- "$DIR" || die "não foi possível criar $DIR (já existe?)"
  CREATED=1
  LOG="$DIR/backup.log"
  : >"$LOG"
  chmod 600 "$LOG"
  log "Backup iniciado em $DIR"
  MANIFEST+=("backup_name=$name" "started_at=$(ts)" "host=$(hostname 2>/dev/null || echo desconhecido)")
}

backup_database() {
  log "1/5 Dump do MariaDB (container $DB_CONTAINER)..."
  local db_name out charset_line charset collation version
  db_name="$(db_exec 'printf "%s" "$db"' 2>>"$LOG")"
  out="db_${db_name}.sql.gz"

  version="$(db_exec '"$client" -uroot -N -B -e "SELECT VERSION()"' 2>>"$LOG")"
  charset_line="$(db_exec '"$client" -uroot -N -B -e "SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE()" "$db"' 2>>"$LOG")"
  charset="$(printf '%s' "$charset_line" | cut -f1)"
  collation="$(printf '%s' "$charset_line" | cut -f2)"
  [[ -n "$charset" && -n "$collation" ]] || die "banco '$db_name' não encontrado no container $DB_CONTAINER"

  # stderr do mariadb-dump vai para o log; pipefail garante que falha do dump derruba o script
  db_exec 'exec "$dumper" -uroot --single-transaction --quick --routines --triggers --events \
      --hex-blob --default-character-set=utf8mb4 "$db"' 2>>"$LOG" | gzip -c >"$DIR/$out"
  add_artifact "$out"

  gzip -t "$DIR/$out" || die "dump gerado com gzip inválido"
  if ! gzip -dc "$DIR/$out" | tail -n 1 | grep -q '^-- Dump completed'; then
    die "dump incompleto: a última linha não é '-- Dump completed'"
  fi
  local tables
  tables="$(gzip -dc "$DIR/$out" | grep -c '^CREATE TABLE' || true)"
  [[ "$tables" -gt 0 ]] || die "dump não contém nenhuma tabela"
  log "    OK $out ($(human_size "$DIR/$out"), $tables tabelas, MariaDB $version)"
  MANIFEST+=("db_name=$db_name" "db_dump=$out" "db_tables=$tables" "db_server_version=$version"
    "db_charset=$charset" "db_collation=$collation")
}

backup_volume() { # backup_volume <nome-lógico> <volume> <opcional:0|1>
  local logical=$1 vol=$2 optional=$3 out="$1.tar.gz"
  if ! docker volume inspect "$vol" >/dev/null 2>>"$LOG"; then
    if is_true "$optional"; then
      warn "volume '$vol' não existe — ignorado por opção explícita (${logical^^}_OPTIONAL=1)"
      MANIFEST+=("volume_${logical}=$vol" "volume_${logical}_status=AUSENTE_IGNORADO")
      return 0
    fi
    die "volume Docker '$vol' não existe — backup de '$logical' impossível. Confira 'docker volume ls'."
  fi
  # Volume montado SOMENTE LEITURA num container descartável, sem rede e sem
  # driver de log (o conteúdo trafega apenas pelo stdout para este host).
  docker run --rm --network none --log-driver none \
    -v "$vol":/data:ro --entrypoint tar "$HELPER_IMAGE" \
    --numeric-owner -C /data -czf - . 2>>"$LOG" >"$DIR/$out"
  add_artifact "$out"
  gzip -t "$DIR/$out" || die "$out: gzip inválido"
  tar -tzf "$DIR/$out" >/dev/null || die "$out: tar ilegível"
  local files
  files="$(tar -tvzf "$DIR/$out" | grep -c '^-' || true)"
  [[ "$files" -gt 0 ]] || warn "volume '$vol' está vazio (0 arquivos)"
  log "    OK $out ($(human_size "$DIR/$out"), $files arquivos, volume $vol)"
  MANIFEST+=("volume_${logical}=$vol" "volume_${logical}_status=OK" "volume_${logical}_files=$files")
}

# Detecta uploads gravados FORA do volume dentro do container da API (camada
# efêmera, perdida em 'docker compose up --build'). Se existirem, são salvos à
# parte e um AVISO é emitido.
check_api_unmounted_uploads() {
  if ! container_running "$API_CONTAINER"; then
    warn "container da API '$API_CONTAINER' não está em execução: verificação de uploads fora do volume não realizada"
    MANIFEST+=("api_unmounted_uploads=NAO_VERIFICADO")
    return 0
  fi
  local upload_dir mounts m inside=0 count
  upload_dir="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$API_CONTAINER" | sed -n 's/^UPLOAD_PATH=//p' | head -n 1)"
  upload_dir="${upload_dir:-$API_UPLOAD_DEFAULT_DIR}"
  mounts="$(docker inspect -f '{{range .Mounts}}{{println .Destination}}{{end}}' "$API_CONTAINER")"
  while IFS= read -r m; do
    [[ -z "$m" ]] && continue
    if [[ "$upload_dir" == "$m" || "$upload_dir" == "$m"/* ]]; then inside=1; fi
  done <<<"$mounts"
  MANIFEST+=("api_upload_dir=$upload_dir")
  if [[ $inside == 1 ]]; then
    MANIFEST+=("api_unmounted_uploads=NAO (diretório de upload da API está em volume)")
    return 0
  fi
  count="$(docker exec "$API_CONTAINER" sh -c '[ -d "$1" ] && find "$1" -type f | wc -l || echo 0' sh "$upload_dir" 2>>"$LOG" | tr -d ' ')"
  if [[ "$count" =~ ^[0-9]+$ && "$count" -gt 0 ]]; then
    warn "a API grava uploads em '$upload_dir', que NÃO está em volume ($count arquivo(s)). Eles seriam perdidos ao recriar o container. Salvando em api_unmounted_uploads.tar.gz. Corrija UPLOAD_PATH no docker-compose.prod.yml."
    docker exec "$API_CONTAINER" tar -C "$upload_dir" -czf - . 2>>"$LOG" >"$DIR/api_unmounted_uploads.tar.gz"
    add_artifact api_unmounted_uploads.tar.gz
    gzip -t "$DIR/api_unmounted_uploads.tar.gz"
    tar -tzf "$DIR/api_unmounted_uploads.tar.gz" >/dev/null
    MANIFEST+=("api_unmounted_uploads=SIM ($count arquivos salvos em api_unmounted_uploads.tar.gz)")
  else
    warn "diretório de upload da API ('$upload_dir') não está em volume (vazio por enquanto). Corrija UPLOAD_PATH no docker-compose.prod.yml."
    MANIFEST+=("api_unmounted_uploads=NAO (diretório fora de volume, vazio)")
  fi
}

backup_config() {
  log "3/5 Configuração de recuperação..."
  local staging="$DIR/.staging" f n=0
  mkdir -m 700 -- "$staging"
  mkdir -m 700 -- "$staging/config"

  local env_files=()
  if [[ -n "$ENV_FILE" ]]; then
    IFS=':' read -r -a env_files <<<"$ENV_FILE"
    for f in "${env_files[@]}"; do [[ -f "$f" ]] || die "ENV_FILE não encontrado: $f"; done
  else
    for f in "$APP_DIR/.env" "$APP_DIR/.env.production"; do if [[ -f "$f" ]]; then env_files+=("$f"); fi; done
    [[ ${#env_files[@]} -gt 0 ]] || die "nenhum arquivo .env encontrado em $APP_DIR (defina ENV_FILE)"
  fi
  for f in "${env_files[@]}"; do
    cp -p -- "$f" "$staging/config/$(basename "$f")"
    n=$((n + 1))
  done
  MANIFEST+=("config_env_files=$(for f in "${env_files[@]}"; do printf '%s ' "$f"; done)")

  [[ -f "$COMPOSE_FILE" ]] || die "COMPOSE_FILE não encontrado: $COMPOSE_FILE"
  cp -p -- "$COMPOSE_FILE" "$staging/config/$(basename "$COMPOSE_FILE")"
  if [[ -f "$OPENCATS_CONFIG" ]]; then
    cp -p -- "$OPENCATS_CONFIG" "$staging/config/opencats-config.php"
  else
    warn "config do OpenCATS não encontrado: $OPENCATS_CONFIG"
  fi
  tar -C "$staging" -czf "$DIR/config.tar.gz" config
  add_artifact config.tar.gz
  rm -rf -- "$staging"
  log "    OK config.tar.gz ($n arquivo(s) .env + compose)"

  # Versão do código
  local sha="desconhecido" branch="desconhecido" dirty="desconhecido"
  if command -v git >/dev/null 2>&1 && git -c safe.directory="$APP_DIR" -C "$APP_DIR" rev-parse HEAD >/dev/null 2>&1; then
    sha="$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" rev-parse HEAD)"
    branch="$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" rev-parse --abbrev-ref HEAD)"
    if [[ -n "$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" status --porcelain --untracked-files=no)" ]]; then
      dirty="sim"
      git -c safe.directory="$APP_DIR" -C "$APP_DIR" diff --binary HEAD >"$DIR/git_local_changes.patch"
      add_artifact git_local_changes.patch
      warn "o repositório em $APP_DIR tem alterações locais não commitadas (salvas em git_local_changes.patch)"
    else
      dirty="nao"
    fi
  else
    warn "não foi possível obter o git SHA de $APP_DIR"
  fi
  MANIFEST+=("git_sha=$sha" "git_branch=$branch" "git_local_changes=$dirty")

  # Imagens em execução
  local api_image_id="AUSENTE" api_image_ref="AUSENTE"
  if docker inspect "$API_CONTAINER" >/dev/null 2>&1; then
    api_image_id="$(docker inspect -f '{{.Image}}' "$API_CONTAINER")"
    api_image_ref="$(docker inspect -f '{{.Config.Image}}' "$API_CONTAINER")"
  else
    warn "container da API '$API_CONTAINER' não encontrado: imagem não registrada"
  fi
  MANIFEST+=("api_container=$API_CONTAINER" "api_image_ref=$api_image_ref" "api_image_id=$api_image_id"
    "db_container=$DB_CONTAINER" "db_image_ref=$(docker inspect -f '{{.Config.Image}}' "$DB_CONTAINER")"
    "db_image_id=$(docker inspect -f '{{.Image}}' "$DB_CONTAINER")")

  if is_true "$SAVE_API_IMAGE"; then
    [[ "$api_image_id" != "AUSENTE" ]] || die "SAVE_API_IMAGE=1, mas o container da API não existe"
    docker save "$api_image_id" 2>>"$LOG" | gzip -c >"$DIR/api_image.tar.gz"
    add_artifact api_image.tar.gz
    gzip -t "$DIR/api_image.tar.gz"
    log "    OK api_image.tar.gz ($(human_size "$DIR/api_image.tar.gz"))"
  fi

  # Build do frontend servido pelo Nginx
  if [[ -d "$FRONTEND_DIST_DIR" ]]; then
    tar -C "$(dirname "$FRONTEND_DIST_DIR")" -czf "$DIR/frontend_dist.tar.gz" "$(basename "$FRONTEND_DIST_DIR")"
    add_artifact frontend_dist.tar.gz
    MANIFEST+=("frontend_dist=$FRONTEND_DIST_DIR")
    log "    OK frontend_dist.tar.gz ($(human_size "$DIR/frontend_dist.tar.gz"))"
  else
    warn "build do frontend não encontrado: $FRONTEND_DIST_DIR (defina FRONTEND_DIST_DIR)"
    MANIFEST+=("frontend_dist=AUSENTE")
  fi
}

finalize() {
  log "5/5 Checksums e verificação final..."
  local a
  MANIFEST+=("warnings=$WARNINGS" "finished_at=$(ts)")
  {
    printf '# A&L Talent — manifest do backup (sem segredos)\n'
    for a in "${MANIFEST[@]}"; do printf '%s\n' "$a"; done
    printf 'artifacts='
    for a in "${ARTIFACTS[@]}"; do printf '%s ' "$a"; done
    printf '\n'
  } >"$DIR/manifest.txt"
  add_artifact manifest.txt

  (cd "$DIR" && sha256sum -- "${ARTIFACTS[@]}" >SHA256SUMS)
  chmod 600 "$DIR/SHA256SUMS"
  {
    printf 'status=OK\n'
    printf 'completed_at=%s\n' "$(ts)"
    printf 'sha256sums_sha256=%s\n' "$(sha256sum "$DIR/SHA256SUMS" | cut -d' ' -f1)"
  } >"$DIR/BACKUP_COMPLETED"
  chmod 600 "$DIR/BACKUP_COMPLETED"

  # Reverifica tudo a partir do disco antes de declarar sucesso
  # shellcheck disable=SC2030,SC2031  # LOG vazio só no subshell, para não duplicar linhas no log
  (LOG="" && verify_backup "$DIR") >>"$LOG" 2>&1 || {
    rm -f -- "$DIR/BACKUP_COMPLETED"
    die "verificação pós-backup falhou (detalhes em $LOG)"
  }
  COMPLETED=1
}

apply_retention() {
  [[ -n "$RETENTION_DAYS" ]] || return 0
  log "Retenção ligada: removendo backups COMPLETOS com mais de $RETENTION_DAYS dias (mantendo sempre os $RETENTION_MIN_KEEP mais recentes)"
  local all=() d i=0
  # glob em ordem crescente de nome (= de data); percorrido do mais novo ao mais antigo
  for d in "$BACKUP_ROOT"/ael_backup_[0-9]*; do
    if [[ -d "$d" && "$d" != *.FAILED && -f "$d/BACKUP_COMPLETED" ]]; then all=("$d" "${all[@]}"); fi
  done
  for d in "${all[@]}"; do
    i=$((i + 1))
    [[ $i -le $RETENTION_MIN_KEEP ]] && continue
    [[ "$d" == "$DIR" ]] && continue
    [[ "$(basename "$d")" =~ ^ael_backup_[0-9]{8}_[0-9]{6} ]] || continue
    if [[ -n "$(find "$d" -maxdepth 0 -mtime +"$RETENTION_DAYS")" ]]; then
      log "    removendo backup antigo: $d"
      rm -rf -- "$d"
    fi
  done
}

# ------------------------------------------------------------------------------
# Main
# ------------------------------------------------------------------------------
main() {
  case "${1:-}" in
    -h | --help)
      usage
      exit 0
      ;;
    --verify)
      [[ $# -eq 2 ]] || die "uso: $SCRIPT_NAME --verify <diretório-do-backup>"
      require_cmd sha256sum gzip tar find stat grep sed tail
      if verify_backup "$2"; then exit 0; else exit 1; fi
      ;;
    --env-file)
      [[ $# -eq 2 ]] || die "uso: $SCRIPT_NAME --env-file <arquivo>"
      ENV_FILE="$2"
      ;;
    "") ;;
    *) die "argumento desconhecido: $1 (use --help). O formato antigo '$SCRIPT_NAME <arquivo.env>' foi substituído por --env-file." ;;
  esac

  preflight
  acquire_lock
  create_backup_dir
  MANIFEST+=("app_dir=$APP_DIR" "compose_file=$COMPOSE_FILE")

  backup_database
  log "2/5 Volumes de arquivos (currículos e anexos)..."
  backup_volume uploads "$UPLOADS_VOLUME" 0
  backup_volume attachments "$ATTACHMENTS_VOLUME" "$ATTACHMENTS_OPTIONAL"
  backup_config
  log "4/5 Verificando uploads gravados fora de volume no container da API..."
  check_api_unmounted_uploads
  finalize
  apply_retention

  log "======================================================================"
  log "BACKUP CONCLUÍDO: $DIR"
  log "Tamanho total: $(du -sh -- "$DIR" | cut -f1)   Avisos: $WARNINGS"
  log "Verificar depois: bash $SCRIPT_DIR/$SCRIPT_NAME --verify '$DIR'"
  log "Lembrete: copie este diretório para fora do servidor (backup off-site)."
  log "======================================================================"
}

main "$@"
