#!/usr/bin/env bash
# ==============================================================================
# A&L Talent — Teste ponta a ponta ISOLADO de backup-production.sh e
# restore-production.sh. NÃO usa nenhum recurso de produção.
# ==============================================================================
# Cria apenas recursos Docker com prefixo "ael_bkptest_" (containers e volumes),
# recusa rodar se algum deles já existir e remove todos ao final.
# Requer Linux (permissões reais) com bash, docker CLI, GNU coreutils/tar/find.
#
# Uso:  TEST_WORK=/caminho/vazio bash scripts/test-backup-restore.sh
# Em Windows/macOS, rode dentro de um container Linux com o socket Docker, ex.:
#   docker run --rm --name ael_bkptest_runner \
#     -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:/repo:ro" \
#     -v ael_bkptest_work:/work -e TEST_WORK=/work docker:cli sh -c \
#     'apk add --no-cache bash coreutils tar gzip findutils git util-linux grep sed && bash /repo/scripts/test-backup-restore.sh'
# ==============================================================================

set -uo pipefail
umask 077
export LC_ALL=C

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BK="$REPO/scripts/backup-production.sh"
RS="$REPO/scripts/restore-production.sh"
IMG="${TEST_DB_IMAGE:-mariadb:10.11}"
WORK="${TEST_WORK:-$(mktemp -d)}"

P=ael_bkptest
DB="${P}_db"
API="${P}_api"
WEB="${P}_web"
VOL_DB="${P}_mariadb_data"
VOL_UP="${P}_uploads_data"
VOL_AT="${P}_attachments_data"
VOL_MISSING="${P}_volume_inexistente"
NET="${P}_net"
CONTAINERS=("$DB" "$API" "$WEB")
VOLUMES=("$VOL_DB" "$VOL_UP" "$VOL_AT" "$VOL_MISSING")

PASS=0
FAIL=0
ok() {
  PASS=$((PASS + 1))
  printf 'PASS  %s\n' "$*"
}
ko() {
  FAIL=$((FAIL + 1))
  printf 'FAIL  %s\n' "$*"
}
check() { # check <descrição> <comando...>
  local d=$1
  shift
  if "$@"; then ok "$d"; else ko "$d"; fi
}
fatal() {
  printf 'FATAL %s\n' "$*"
  exit 1
}
section() { printf '\n=== %s ===\n' "$*"; }

cleanup() {
  section "Limpeza (somente recursos ${P}_*)"
  local c v
  for c in "${CONTAINERS[@]}"; do docker rm -f "$c" >/dev/null 2>&1 && echo "removido container $c"; done
  for v in "${VOLUMES[@]}"; do docker volume rm "$v" >/dev/null 2>&1 && echo "removido volume $v"; done
  docker network rm "$NET" >/dev/null 2>&1 && echo "removida rede $NET"
  return 0
}

# --- Segurança: nunca tocar em nada que não foi criado aqui --------------------
for c in "${CONTAINERS[@]}"; do
  [[ "$c" == ${P}_* ]] || fatal "nome fora do prefixo: $c"
  docker container inspect "$c" >/dev/null 2>&1 && fatal "container $c já existe; remova-o manualmente antes do teste"
done
for v in "${VOLUMES[@]}"; do
  [[ "$v" == ${P}_* ]] || fatal "nome fora do prefixo: $v"
  docker volume inspect "$v" >/dev/null 2>&1 && fatal "volume $v já existe; remova-o manualmente antes do teste"
done
docker network inspect "$NET" >/dev/null 2>&1 && fatal "rede $NET já existe"
trap cleanup EXIT

# --- Helpers -----------------------------------------------------------------
sql() { # sql "<SQL>"  (root, banco cats)
  docker exec -i "$DB" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mariadb -uroot --default-character-set=utf8mb4 -N -B "$MYSQL_DATABASE"' <<<"$1"
}

start_db() {
  docker run -d --name "$DB" --network "$NET" \
    -e MYSQL_ROOT_PASSWORD='Raiz Teste $(id) "aspas" `crase`' \
    -e MYSQL_DATABASE=cats -e MYSQL_USER=ael_prod -e MYSQL_PASSWORD='usuario teste' \
    -v "$VOL_DB":/var/lib/mysql "$IMG" >/dev/null || fatal "não subiu $DB"

  local _
  for _ in $(seq 1 90); do
    if docker exec "$DB" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  docker logs "$DB" | tail -n 30
  fatal "$DB não ficou saudável"
}

start_app_containers() {
  # Simula a API (volume de uploads montado onde o compose monta) e o OpenCATS.
  docker run -d --name "$API" --network none -v "$VOL_UP":/app/opencats/upload \
    --entrypoint sleep "$IMG" infinity >/dev/null || fatal "não subiu $API"
  docker run -d --name "$WEB" --network none -v "$VOL_UP":/var/www/html/upload \
    -v "$VOL_AT":/var/www/html/attachments --entrypoint sleep "$IMG" infinity >/dev/null || fatal "não subiu $WEB"
}

db_fingerprint() { # contagens de todas as tabelas + hash de um dump determinístico + CHECKSUM TABLE
  docker exec "$DB" sh -c '
    export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"
    db="$MYSQL_DATABASE"
    for t in $(mariadb -uroot -N -B -e "SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type=\"BASE TABLE\" ORDER BY table_name" "$db"); do
      printf "count %s %s\n" "$t" "$(mariadb -uroot -N -B -e "SELECT COUNT(*) FROM \`$t\`" "$db")"
    done
    printf "checksum %s\n" "$(mariadb -uroot -N -B -e "CHECKSUM TABLE candidate, attachment, joborder EXTENDED" "$db" | tr "\t\n" "  ")"
    printf "dump_sha256 %s\n" "$(mariadb-dump -uroot --skip-dump-date --skip-comments --order-by-primary --routines --triggers --events --hex-blob "$db" | sha256sum | cut -d" " -f1)"
  '
}

vol_fingerprint() { # hash de conteúdo + nomes + dono/modo de cada arquivo/diretório
  docker run --rm --network none -v "$1":/data:ro --entrypoint sh "$IMG" -c '
    cd /data && find . -type f -print0 | sort -z | xargs -0 -r sha256sum
    find . -printf "%M %U:%G %p\n" | sort'
}

latest_backup() { find "$WORK/backups" -mindepth 1 -maxdepth 1 -type d -name 'ael_backup_*' ! -name '*.FAILED' | sort | tail -n 1; }

run_backup() { # run_backup <arquivo-de-saída> [VAR=valor...]
  local out=$1
  shift
  env BACKUP_ROOT="$WORK/backups" APP_DIR="$WORK/app" DB_CONTAINER="$DB" API_CONTAINER="$API" \
    UPLOADS_VOLUME="$VOL_UP" ATTACHMENTS_VOLUME="$VOL_AT" MIN_FREE_MB=50 "$@" \
    bash "$BK" >"$out" 2>&1
}

run_restore() { # run_restore <arquivo-de-saída> <dir> [opções]
  local out=$1
  shift
  env BACKUP_ROOT="$WORK/backups" APP_DIR="$WORK/app" DB_CONTAINER="$DB" API_CONTAINER="$API" WEB_CONTAINER="$WEB" \
    UPLOADS_VOLUME="$VOL_UP" ATTACHMENTS_VOLUME="$VOL_AT" MIN_FREE_MB=50 \
    bash "$RS" "$@" >"$out" 2>&1
}

# ==============================================================================
section "Preparação do ambiente fictício"
mkdir -p "$WORK/out"
[[ -z "$(find "$WORK" -mindepth 1 -maxdepth 1 ! -name out)" ]] || fatal "TEST_WORK ($WORK) precisa estar vazio"
docker network create "$NET" >/dev/null || fatal "rede"
for v in "$VOL_DB" "$VOL_UP" "$VOL_AT"; do docker volume create "$v" >/dev/null || fatal "volume $v"; done
start_db
echo "MariaDB pronto ($IMG)"

{
  cat "$REPO/opencats/db/cats_schema.sql"
  cat "$REPO/scripts/002_create_candidate_auth.sql"
} | docker exec -i "$DB" sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mariadb -uroot "$MYSQL_DATABASE"' || fatal "schema"

sql "SET SESSION sql_mode='';
INSERT INTO candidate (candidate_id, first_name, last_name, email1, city, notes, date_created, date_modified) VALUES
 (1001,'José','Conceição','jose@exemplo.invalid','São Paulo','Currículo — engenharia civil 🚧', NOW(), NOW()),
 (1002,'Ana Luíza','D''Ávila','ana@exemplo.invalid','Belém','Aspas \"duplas\" e barra \\\\ invertida', NOW(), NOW()),
 (1003,'Zoë','Müller-Ñúñez','zoe@exemplo.invalid','Curitiba',REPEAT('texto longo ', 500), NOW(), NOW());
INSERT INTO candidate_auth (candidate_id, password_hash) VALUES (1001,'00ff:aa11'), (1002,'11ee:bb22');
INSERT INTO joborder (joborder_id, title, city, state, description, date_created, date_modified) VALUES
 (501,'Engenheiro(a) Civil Pleno','Manaus','AM','Vaga fictícia — teste de backup', NOW(), NOW());
INSERT INTO candidate_joborder (candidate_id, joborder_id, status, date_created, date_modified) VALUES (1001,501,100,NOW(),NOW());
INSERT INTO attachment (attachment_id, data_item_id, data_item_type, title, original_filename, stored_filename, resume, date_created, date_modified) VALUES
 (9001,1001,100,'CV José','Currículo José.pdf','cv josé conceição.pdf',1,NOW(),NOW()),
 (9002,1002,100,'CV Ana','cv-ana.docx','sub dir/cv ana luíza.docx',1,NOW(),NOW());
CREATE TABLE bkptest_blob (id INT PRIMARY KEY, b LONGBLOB) ENGINE=InnoDB;
INSERT INTO bkptest_blob VALUES (1, RANDOM_BYTES(1024)), (2, UNHEX('00FF0D0A1A27225C'));
CREATE PROCEDURE bkptest_proc() SELECT COUNT(*) FROM candidate;
CREATE TRIGGER bkptest_trg BEFORE UPDATE ON joborder FOR EACH ROW SET NEW.date_modified = NOW();
CREATE EVENT bkptest_evt ON SCHEDULE EVERY 1 DAY STARTS '2030-01-01 00:00:00' DISABLE DO DELETE FROM bkptest_blob WHERE id < 0;" ||
  fatal "dados fictícios"

docker run --rm --network none -v "$VOL_UP":/up -v "$VOL_AT":/at --entrypoint sh "$IMG" -c '
  set -e
  printf "%%PDF-1.4 currículo fictício\n" > "/up/cv josé conceição.pdf"
  mkdir -p "/up/sub dir/ação & cia"
  printf "docx fictício" > "/up/sub dir/cv ana luíza.docx"
  head -c 200000 /dev/urandom > "/up/sub dir/ação & cia/binário aleatório.bin"
  printf "x" > "/up/nome com '"'"'aspas'"'"' e \$dolar.txt"
  touch "/up/vazio.txt"
  chown -R 33:33 "/up/sub dir"; chmod 640 "/up/cv josé conceição.pdf"
  printf "anexo opencats" > "/at/anexo çãõ 1.txt"
  mkdir -p /at/1/2; printf "z" > /at/1/2/arquivo.txt; chown 33:33 /at/1/2/arquivo.txt
' || fatal "arquivos fictícios"

start_app_containers
# arquivo gravado FORA do volume (camada efêmera) — simula UPLOAD_PATH ausente no compose
docker exec "$API" sh -c 'mkdir -p /opencats/upload && printf "perdido" > "/opencats/upload/cv fora do volume.pdf"'

# APP_DIR fictício (repositório, .env com valores "perigosos", compose, dist)
mkdir -p "$WORK/app/frontend/dist" "$WORK/app/opencats"
cp "$REPO/docker-compose.prod.yml" "$WORK/app/"
cat >"$WORK/app/.env" <<'EOF'
# .env FICTÍCIO de teste — valores que quebrariam "export $(grep | xargs)"
DB_PASS='senha com espaço $(touch /tmp/ael_bkptest_pwned) `id`'
SMTP_FROM_NAME="A&L Talent"
APP_URL=https://exemplo.invalid
EOF
printf 'NODE_ENV=production\n' >"$WORK/app/.env.production"
printf '<?php // config fictício\n' >"$WORK/app/opencats/config.php"
printf '<!doctype html><title>dist</title>\n' >"$WORK/app/frontend/dist/index.html"
{ git -C "$WORK/app" init -q && git -C "$WORK/app" -c user.email=t@t -c user.name=t add -A &&
  git -C "$WORK/app" -c user.email=t@t -c user.name=t commit -qm "fixture"; } || fatal "git fixture"
APP_SHA="$(git -C "$WORK/app" rev-parse HEAD)"

db_fingerprint >"$WORK/out/db_ref.txt"
vol_fingerprint "$VOL_UP" >"$WORK/out/up_ref.txt"
vol_fingerprint "$VOL_AT" >"$WORK/out/at_ref.txt"
echo "Referência: $(grep -c '^count' "$WORK/out/db_ref.txt") tabelas; $(grep -c '^[0-9a-f]\{64\}' "$WORK/out/up_ref.txt") arquivos em uploads; $(grep -c '^[0-9a-f]\{64\}' "$WORK/out/at_ref.txt") em anexos"
grep -E '^count (candidate|candidate_auth|attachment|joborder|bkptest_blob) ' "$WORK/out/db_ref.txt"

# ==============================================================================
section "1. Backup completo"
run_backup "$WORK/out/backup1.txt"
rc=$?
cat "$WORK/out/backup1.txt"
check "backup retorna 0 (rc=$rc)" test "$rc" -eq 0
B1="$(latest_backup)"
check "diretório do backup criado ($B1)" test -d "$B1"
check "BACKUP_COMPLETED presente" test -f "$B1/BACKUP_COMPLETED"
check "dump contém '-- Dump completed'" bash -c "gzip -dc '$B1'/db_cats.sql.gz | tail -n1 | grep -q '^-- Dump completed'"
check "dump contém procedure/trigger/event" bash -c "gzip -dc '$B1'/db_cats.sql.gz | grep -q 'bkptest_proc' && gzip -dc '$B1'/db_cats.sql.gz | grep -q 'bkptest_trg' && gzip -dc '$B1'/db_cats.sql.gz | grep -q 'bkptest_evt'"
check "manifest registra git SHA do APP_DIR" grep -qx "git_sha=$APP_SHA" "$B1/manifest.txt"
check "manifest registra image ID da API" grep -q '^api_image_id=sha256:' "$B1/manifest.txt"
check "manifest não contém senhas" bash -c "! grep -qiE 'senha|Raiz Teste|MYSQL_PWD' '$B1/manifest.txt'"
check "uploads fora do volume detectados e salvos" bash -c "grep -q '^api_unmounted_uploads=SIM' '$B1/manifest.txt' && tar -tzf '$B1/api_unmounted_uploads.tar.gz' | grep -q 'cv fora do volume.pdf'"
check "config.tar.gz contém .env idêntico (byte a byte)" bash -c "tar -xzOf '$B1/config.tar.gz' config/.env | cmp -s - '$WORK/app/.env'"
check "config.tar.gz contém compose, .env.production e config do OpenCATS" bash -c "tar -tzf '$B1/config.tar.gz' | grep -qx 'config/docker-compose.prod.yml' && tar -tzf '$B1/config.tar.gz' | grep -qx 'config/.env.production' && tar -tzf '$B1/config.tar.gz' | grep -qx 'config/opencats-config.php'"
check ".env NÃO foi executado/interpretado" test ! -e /tmp/ael_bkptest_pwned
check "nome com acento/espaço no tar de uploads" bash -c "tar --quoting-style=literal -tzf '$B1/uploads.tar.gz' | grep -qF 'ação & cia/binário aleatório.bin'"
check "senha root não aparece no log" bash -c "! grep -q 'Raiz Teste' '$B1/backup.log'"

section "2. Permissões"
check "BACKUP_ROOT 700 ($(stat -c %a "$WORK/backups"))" test "$(stat -c %a "$WORK/backups")" = 700
check "diretório do backup 700 ($(stat -c %a "$B1"))" test "$(stat -c %a "$B1")" = 700
bad="$(find "$B1" -type f ! -perm 600 -printf '%m %p\n')"
check "todos os arquivos 600 ${bad:+(exceções: $bad)}" test -z "$bad"
stat -c '%a %n' "$B1" "$B1"/* | sed "s|$WORK/||"

section "3. --verify"
bash "$BK" --verify "$B1" >"$WORK/out/verify1.txt" 2>&1
rc=$?
cat "$WORK/out/verify1.txt"
check "--verify de backup íntegro retorna 0 (rc=$rc)" test "$rc" -eq 0

section "4. Segunda execução não sobrescreve a primeira"
sums_before="$(sha256sum "$B1"/* | sha256sum)"
sleep 1
run_backup "$WORK/out/backup2.txt"
rc=$?
B2="$(latest_backup)"
check "segunda execução retorna 0 (rc=$rc)" test "$rc" -eq 0
check "segunda execução criou diretório NOVO ($(basename "$B2"))" test "$B2" != "$B1"
check "primeiro backup inalterado" test "$(sha256sum "$B1"/* | sha256sum)" = "$sums_before"
stamp="$(basename "$B1" | sed 's/^ael_backup_//')"
run_backup "$WORK/out/backup_collision.txt" BACKUP_TIMESTAMP="$stamp"
rc=$?
cat "$WORK/out/backup_collision.txt"
check "colisão de nome recusada com rc!=0 (rc=$rc)" test "$rc" -ne 0
check "colisão não marcou o backup existente como FAILED" bash -c "test -d '$B1' && test ! -e '$B1.FAILED' && test ! -e '$B1/FAILED'"
check "primeiro backup continua inalterado após colisão" test "$(sha256sum "$B1"/* | sha256sum)" = "$sums_before"

section "5. Falha: volume inexistente"
run_backup "$WORK/out/backup_missing.txt" ATTACHMENTS_VOLUME="$VOL_MISSING"
rc=$?
cat "$WORK/out/backup_missing.txt"
F1="$(find "$WORK/backups" -maxdepth 1 -name '*.FAILED' | sort | tail -n 1)"
check "volume ausente => rc!=0 (rc=$rc)" test "$rc" -ne 0
check "diretório renomeado para .FAILED ($(basename "$F1"))" test -d "$F1"
check "marcador FAILED presente" test -f "$F1/FAILED"
check "sem BACKUP_COMPLETED no backup falho" test ! -e "$F1/BACKUP_COMPLETED"
check "log do backup falho explica o erro" grep -q "não existe" "$F1/backup.log"
check "o docker NÃO criou o volume ausente" bash -c "! docker volume inspect '$VOL_MISSING' >/dev/null 2>&1"
bash "$BK" --verify "$F1" >/dev/null 2>&1
rc=$?
check "--verify rejeita backup FAILED (rc=$rc)" test "$rc" -ne 0
run_backup "$WORK/out/backup_optional.txt" ATTACHMENTS_VOLUME="$VOL_MISSING" ATTACHMENTS_OPTIONAL=1
rc=$?
B3="$(latest_backup)"
check "ATTACHMENTS_OPTIONAL=1 aceita ausência explicitamente (rc=$rc)" test "$rc" -eq 0
check "manifest registra anexos AUSENTE_IGNORADO" grep -q '^volume_attachments_status=AUSENTE_IGNORADO' "$B3/manifest.txt"
check "o docker NÃO criou o volume ausente (opcional)" bash -c "! docker volume inspect '$VOL_MISSING' >/dev/null 2>&1"

section "6. Falha: banco inexistente (falha no meio do dump)"
run_backup "$WORK/out/backup_baddb.txt" DB_NAME=banco_que_nao_existe
rc=$?
tail -n 5 "$WORK/out/backup_baddb.txt"
check "banco inexistente => rc!=0 (rc=$rc)" test "$rc" -ne 0
check "falha gerou novo .FAILED" test "$(find "$WORK/backups" -maxdepth 1 -name '*.FAILED' | wc -l)" -ge 2

section "7. Adulteração detectada pelo --verify"
T1="$WORK/tamper1"
cp -a "$B1" "$T1"
printf 'X' | dd of="$T1/uploads.tar.gz" bs=1 seek=100 conv=notrunc 2>/dev/null
bash "$BK" --verify "$T1" >"$WORK/out/verify_tamper1.txt" 2>&1
rc=$?
grep -E 'ERRO|FAILED|FALHOU' "$WORK/out/verify_tamper1.txt" | head -n 5
check "byte alterado em uploads.tar.gz => --verify rc!=0 (rc=$rc)" test "$rc" -ne 0
T2="$WORK/tamper2"
cp -a "$B1" "$T2"
gzip -dc "$T2/db_cats.sql.gz" | head -n -5 | gzip -c >"$T2/db_cats.sql.gz.new" && mv "$T2/db_cats.sql.gz.new" "$T2/db_cats.sql.gz"
# shellcheck disable=SC2046  # nomes de artefatos não têm espaços; lista lida antes de gravar
(cd "$T2" && sha256sum -- $(cut -c67- SHA256SUMS) >SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
sed -i "s/^sha256sums_sha256=.*/sha256sums_sha256=$(sha256sum "$T2/SHA256SUMS" | cut -d" " -f1)/" "$T2/BACKUP_COMPLETED"
bash "$BK" --verify "$T2" >"$WORK/out/verify_tamper2.txt" 2>&1
rc=$?
grep -E 'ERRO' "$WORK/out/verify_tamper2.txt" | head -n 5
check "dump truncado com SHA256SUMS e marcador regenerados => --verify rc!=0 (rc=$rc)" test "$rc" -ne 0
check "... detectado especificamente pela falta de -- Dump completed" grep -q "Dump completed" "$WORK/out/verify_tamper2.txt"
T3="$WORK/tamper3"
cp -a "$B1" "$T3"
printf 'intruso' >"$T3/extra.sh"
bash "$BK" --verify "$T3" >/dev/null 2>&1
rc=$?
check "arquivo estranho no diretório => --verify rc!=0 (rc=$rc)" test "$rc" -ne 0

section "8. Restore recusa execução implícita / insegura"
run_restore "$WORK/out/restore_noyes.txt" "$B1"
rc=$?
cat "$WORK/out/restore_noyes.txt"
check "sem --yes => rc=2 e nada alterado (rc=$rc)" test "$rc" -eq 2
run_restore "$WORK/out/restore_running.txt" "$B1" --yes
rc=$?
tail -n 3 "$WORK/out/restore_running.txt"
check "com app rodando e sem --stop-app => rc!=0 (rc=$rc)" test "$rc" -ne 0
run_restore "$WORK/out/restore_tampered.txt" "$T1" --yes --stop-app
rc=$?
tail -n 3 "$WORK/out/restore_tampered.txt"
check "backup adulterado => restore recusa (rc=$rc)" test "$rc" -ne 0
check "após recusa, containers da app continuam rodando" bash -c "test \"\$(docker inspect -f '{{.State.Running}}' '$API')\" = true && test \"\$(docker inspect -f '{{.State.Running}}' '$WEB')\" = true"
db_fingerprint >"$WORK/out/db_after_refusals.txt"
check "banco idêntico à referência após recusas" cmp -s "$WORK/out/db_ref.txt" "$WORK/out/db_after_refusals.txt"

section "9. Cenário A: dados corrompidos/alterados -> restore com backup de segurança"
sql "SET FOREIGN_KEY_CHECKS=0; DELETE FROM candidate WHERE candidate_id=1002; UPDATE joborder SET title='ALTERADO'; CREATE TABLE lixo_pos_backup (x INT); DROP PROCEDURE bkptest_proc;"
docker run --rm --network none -v "$VOL_UP":/up -v "$VOL_AT":/at --entrypoint sh "$IMG" -c \
  'rm -f "/up/cv josé conceição.pdf"; printf lixo > "/up/novo lixo.txt"; printf mudou > "/at/anexo çãõ 1.txt"'
run_restore "$WORK/out/restoreA.txt" "$B1" --yes --stop-app
rc=$?
cat "$WORK/out/restoreA.txt"
check "restore A retorna 0 (rc=$rc)" test "$rc" -eq 0
db_fingerprint >"$WORK/out/db_A.txt"
vol_fingerprint "$VOL_UP" >"$WORK/out/up_A.txt"
vol_fingerprint "$VOL_AT" >"$WORK/out/at_A.txt"
check "A: contagens + CHECKSUM TABLE + hash do dump idênticos à referência" cmp -s "$WORK/out/db_ref.txt" "$WORK/out/db_A.txt"
check "A: tabela criada após o backup foi removida" bash -c "! grep -q 'lixo_pos_backup' '$WORK/out/db_A.txt'"
check "A: uploads idênticos (conteúdo, nomes, dono e modo)" cmp -s "$WORK/out/up_ref.txt" "$WORK/out/up_A.txt"
check "A: anexos idênticos (conteúdo, nomes, dono e modo)" cmp -s "$WORK/out/at_ref.txt" "$WORK/out/at_A.txt"
PRE="$(find "$WORK/backups" -maxdepth 1 -type d -name '*_pre-restore' | sort | tail -n 1)"
check "A: backup de segurança pre-restore criado ($(basename "$PRE"))" test -d "$PRE"
bash "$BK" --verify "$PRE" >/dev/null 2>&1
rc=$?
check "A: backup pre-restore passa no --verify (rc=$rc)" test "$rc" -eq 0
check "A: pre-restore guardou o estado alterado (tabela lixo)" bash -c "gzip -dc '$PRE'/db_cats.sql.gz | grep -q 'lixo_pos_backup'"
check "A: containers da app reiniciados" bash -c "test \"\$(docker inspect -f '{{.State.Running}}' '$API')\" = true && test \"\$(docker inspect -f '{{.State.Running}}' '$WEB')\" = true"
check "A: log do restore criado com permissão 600" bash -c "f=\$(ls '$WORK/backups/restore-logs'/restore_*.log | tail -n1); test \"\$(stat -c %a \"\$f\")\" = 600"

section "10. Cenário B: desastre (container e volumes apagados) -> restore em ambiente novo"
docker rm -f "$DB" "$API" "$WEB" >/dev/null
docker volume rm "$VOL_DB" "$VOL_UP" "$VOL_AT" >/dev/null
for v in "$VOL_DB" "$VOL_UP" "$VOL_AT"; do docker volume create "$v" >/dev/null; done
start_db
start_app_containers
check "B: banco novo está vazio" test "$(sql 'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()')" = 0
run_restore "$WORK/out/restoreB.txt" "$B1" --yes --stop-app --skip-pre-backup
rc=$?
cat "$WORK/out/restoreB.txt"
check "restore B retorna 0 (rc=$rc)" test "$rc" -eq 0
db_fingerprint >"$WORK/out/db_B.txt"
vol_fingerprint "$VOL_UP" >"$WORK/out/up_B.txt"
vol_fingerprint "$VOL_AT" >"$WORK/out/at_B.txt"
check "B: contagens + CHECKSUM TABLE + hash do dump idênticos à referência" cmp -s "$WORK/out/db_ref.txt" "$WORK/out/db_B.txt"
check "B: uploads idênticos" cmp -s "$WORK/out/up_ref.txt" "$WORK/out/up_B.txt"
check "B: anexos idênticos" cmp -s "$WORK/out/at_ref.txt" "$WORK/out/at_B.txt"
check "B: utf8mb4 preservado (emoji e acentos)" bash -c "test \"\$(printf '%s' \"SELECT CONCAT(first_name,' ',last_name,' ',notes) FROM candidate WHERE candidate_id=1001\" | docker exec -i '$DB' sh -c 'MYSQL_PWD=\"\$MYSQL_ROOT_PASSWORD\" exec mariadb -uroot --default-character-set=utf8mb4 -N -B \"\$MYSQL_DATABASE\"')\" = 'José Conceição Currículo — engenharia civil 🚧'"
check "B: usuário da aplicação (ael_prod) acessa o banco restaurado" bash -c "docker exec '$DB' sh -c 'MYSQL_PWD=\"\$MYSQL_PASSWORD\" mariadb -uael_prod -N -B -e \"SELECT COUNT(*) FROM candidate\" cats' | grep -qx 3"

section "11. Retenção: desligada por padrão; quando ligada, só apaga backups completos antigos"
n_before="$(find "$WORK/backups" -mindepth 1 -maxdepth 1 -type d -name 'ael_backup_*' | wc -l)"
run_backup "$WORK/out/backup_noret.txt"
n_after="$(find "$WORK/backups" -mindepth 1 -maxdepth 1 -type d -name 'ael_backup_*' | wc -l)"
check "sem RETENTION_DAYS nada é apagado ($n_before -> $n_after)" test "$n_after" -eq $((n_before + 1))
touch -d '40 days ago' "$B1" "$F1"
run_backup "$WORK/out/backup_ret.txt" RETENTION_DAYS=30 RETENTION_MIN_KEEP=2
rc=$?
check "backup com retenção retorna 0 (rc=$rc)" test "$rc" -eq 0
check "retenção apagou backup completo com mais de 30 dias" test ! -e "$B1"
check "retenção NÃO apagou backup .FAILED antigo" test -d "$F1"
check "retenção NÃO apagou backups recentes ($(basename "$B2"))" test -d "$B2"

printf '\n======================================================================\n'
printf 'RESULTADO: %d PASS, %d FAIL\n' "$PASS" "$FAIL"
printf '======================================================================\n'
[[ $FAIL -eq 0 ]]
