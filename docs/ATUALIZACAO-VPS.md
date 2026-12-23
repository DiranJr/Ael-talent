# Atualização manual da VPS por release (sem git)

A instalação de produção não usa Git: **não rode `git pull` na VPS**. Cada versão vira uma
release nova em `/opt/ael/releases`, montada a partir do tarball do SHA aprovado no CI.

Ele leva um SHA da `main` (já aprovado no CI) para a produção. Só o responsável
pela VPS o executa. Nenhum passo é automático: o push na `main` não dispara deploy,
porque o único workflow, `.github/workflows/ci.yml`, apenas testa.

**Premissas da instalação atual**

- A instalação não usa Git. As releases são preparadas em `/opt/ael/releases`, a
  configuração fica em `.env.production` e os volumes Docker são persistentes.
- A produção roda o SHA gravado em `REVISION` na release atual (`$CUR/REVISION`, etapa 1).
  Se a instalação ainda não veio deste procedimento, é `417da0e98d220458a254ba8f339ac50497b4c9ff`.
- Os containers são `ael_api_prod`, `ael_db_prod` e `ael_web_prod`, criados pelo
  `docker-compose.prod.yml`.
- Os volumes têm nome fixo no compose: `ael_mariadb_data`, `ael_uploads_data` e
  `ael_attachments_data`. A rede também: `ael_production_network`. Por isso eles
  **não** recebem o prefixo do nome do projeto. Os nomes dos containers também são
  fixos (`container_name`). Se o compose rodar com **outro** nome de projeto, ele
  tenta criar um segundo `ael_api_prod` e falha com *"container name already in use"*.
  Por isso todos os comandos usam `-p "$PROJ"`, o nome de projeto descoberto na etapa 1.

**O que esta versão muda na produção** (experiência profissional e resumo opcionais)

- **Nenhuma migração nova.** A declaração "Não possuo experiência profissional / Busco meu primeiro
  emprego" é gravada no campo extra "Tempo de Experiencia" com a opção que o OpenCATS já tem
  (`Sem experiência (Primeiro emprego)`, do seed 001). Nada é reclassificado nos cadastros existentes.
- **API e frontend (`dist`):** experiência e resumo deixam de ser obrigatórios na etapa 4 do
  cadastro, na candidatura e no perfil do candidato. Cartões de experiência em branco não são
  gravados; a última experiência pode ser removida; o perfil passa a guardar as atividades de cada
  experiência (antes eram apagadas ao salvar o perfil). A API deixa de preencher "1 a 3 anos" e de
  copiar o cargo desejado para "Ultimo Cargo"; uma lista de experiências malformada é recusada
  (400) sem gravar nada; campos não enviados numa atualização (candidatura em 1 clique) preservam
  o que está salvo. No painel do RH: "Não informada" × "Sem experiência profissional", bloco com
  as experiências no detalhe do candidato e filtro com "Menos de 1 ano" e "Não informada".
- **Compose e Nginx:** nada muda em relação à 74c7eaf (nem à b7bb0ee).

**Se a produção ainda roda uma versão anterior à 74c7eaf**, esta release também leva os níveis
básicos de escolaridade:

- **Migração 008 (recomendada, só configuração):** acrescenta Ensino Fundamental Incompleto,
  Ensino Fundamental Completo e Ensino Médio Incompleto à lista "Escolaridade" do OpenCATS
  (`extra_field_settings`). Não lê nem altera a escolaridade dos candidatos. É idempotente e
  funciona com a versão anterior, então pode ser aplicada antes da troca da API (etapa 4).
- **API e frontend (`dist`):** os níveis básicos no cadastro, na candidatura, no perfil do
  candidato e no painel do RH (exibição e filtro), com a mesma lista em todas as telas.
  Curso não é exigido para Ensino Fundamental e Médio; data de conclusão nunca é exigida;
  nenhum nível vem pré-selecionado. Valores já gravados continuam como estão.
**Se a produção ainda roda a 417da0e**, esta release também leva o hotfix anterior
(upload + auditoria de regressão):

- **API:** foto e currículo aceitos no mesmo envio do cadastro, além das correções da auditoria.
- **Frontend (`dist`):** Primeiro Acesso por código, validação do currículo antes do envio,
  aviso de vaga encerrada e sessão expirada.
- **Compose:** a API passa a montar o volume `ael_attachments_data` **somente leitura** em
  `/app/opencats/attachments`, com `ATTACHMENTS_PATH`. Assim o RH baixa pelo painel os anexos
  enviados pelo OpenCATS. Nenhum outro serviço muda.
- **Nginx:** nenhuma mudança obrigatória. O navegador limita foto + currículo a 9,5 MB, abaixo
  do `client_max_body_size 10M`. Subir para `12M` é opcional e decisão sua (etapa 1).

**Regras que valem para todas as etapas**

- Só o container `api` é recriado (`up -d --no-deps --no-build --force-recreate api`). Nunca rode
  `docker compose up -d` sem o nome do serviço. Nunca rode `down`, `rm -v` ou
  `volume rm`.
- O container `web` (OpenCATS) monta `./opencats` **da instalação em que foi criado**.
  O tarball do GitHub não contém `opencats/config.php`, `opencats/vendor/` nem
  `opencats/INSTALL_BLOCK`. Recriar o `web` a partir da release nova deixaria o
  OpenCATS quebrado e com o instalador liberado. Portanto **nunca apague o diretório
  de origem do `web`** (anotado em `WEB_SRC` na etapa 1).
- Todo `docker compose` recebe `-p "$PROJ"`, `--env-file <arquivo absoluto>` e
  `-f <compose absoluto>`. Sem `--env-file`, o compose procura `.env`, que não existe
  na release. Ele então interpola `APP_URL`, `DB_PASS` e os segredos como texto vazio,
  e a API se recusa a iniciar.
- `sudo` descarta variáveis exportadas. Passe-as na mesma linha
  (`sudo APP_DIR=... bash ...`).
- O `.env.production` da release fica com modo 600 e dono root. Por isso todo `docker compose`
  roda com `sudo`; sem ele o compose não consegue ler o arquivo e para com erro.
- Cada etapa termina com uma **verificação**. Se ela falhar, **PARE**. Até a etapa 6,
  nada muda em produção.

| Etapa | O que faz | Afeta o site? |
|---|---|---|
| 0 | Variáveis | Não |
| 1 | Descoberta e conferências | Não |
| 2 | Preparar a release nova | Não |
| 3 | Backup completo | Não |
| 4 | Migrações, se faltarem | Não (são idempotentes e compatíveis com a versão anterior) |
| 5 | Build do frontend e da imagem | Não |
| 6 | Trocar só a API | cerca de 20 s na API |
| 7 | Atualizar o `dist` servido pelo Nginx | Não |
| 8 | Verificação final | Não |
| 9 | Rollback, se necessário | cerca de 20 s na API |

---

## 0. Variáveis (abra um único shell e use-o até o fim)

```bash
set -u
NEW_SHA=<SHA de 40 caracteres da main aprovado no CI>
SHA7=${NEW_SHA:0:7}
# PREV_SHA (versão em produção) é definido na etapa 1, a partir da release atual
REL_ROOT=/opt/ael/releases
NEW="$REL_ROOT/$(date +%Y%m%d)-$SHA7"
LOGDIR=~/ael-deploy-$SHA7; mkdir -p "$LOGDIR"
echo "$NEW_SHA" | grep -Eq '^[0-9a-f]{40}$' && echo OK
```

**Pare se:** a saída não for `OK`, ou se o CI do `NEW_SHA` não estiver verde no GitHub.

## 1. Descoberta e conferências (somente leitura)

```bash
for c in ael_api_prod ael_db_prod ael_web_prod; do
  docker inspect -f '{{.Name}} | projeto={{index .Config.Labels "com.docker.compose.project"}} | dir={{index .Config.Labels "com.docker.compose.project.working_dir"}} | compose={{index .Config.Labels "com.docker.compose.project.config_files"}} | env={{index .Config.Labels "com.docker.compose.project.environment_file"}} | imagem={{.Config.Image}} {{.Image}} | {{.State.Status}}' "$c"
done | tee "$LOGDIR/01-containers.txt"
```

Preencha as variáveis com os valores exibidos:

```bash
PROJ=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' ael_api_prod)
CUR=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' ael_api_prod)
CUR_COMPOSE=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' ael_api_prod)
CUR_ENV=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.environment_file"}}' ael_api_prod)
[ -n "$CUR_ENV" ] || CUR_ENV="$CUR/.env.production"   # rótulo ausente em versões antigas do compose
CUR_IMG_ID=$(docker inspect -f '{{.Image}}' ael_api_prod)
WEB_SRC=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/www/html"}}{{.Source}}{{end}}{{end}}' ael_web_prod)
# Versão em produção: REVISION da release atual; sem ele, a instalação anterior às releases
PREV_SHA=$(cat "$CUR/REVISION" 2>/dev/null || echo 417da0e98d220458a254ba8f339ac50497b4c9ff)
printf 'PROJ=%s\nCUR=%s\nCUR_COMPOSE=%s\nCUR_ENV=%s\nCUR_IMG_ID=%s\nWEB_SRC=%s\nPREV_SHA=%s\n' \
  "$PROJ" "$CUR" "$CUR_COMPOSE" "$CUR_ENV" "$CUR_IMG_ID" "$WEB_SRC" "$PREV_SHA" | tee "$LOGDIR/01-vars.txt"
ls -l "$CUR_ENV" "$CUR_COMPOSE"; ls -1dt "$REL_ROOT"/* | head
```

**Pare se:**

- os três containers não tiverem o **mesmo** `projeto`;
- qualquer rótulo estiver vazio (o container não foi criado pelo `docker compose` v2);
- `CUR_COMPOSE` tiver mais de um arquivo, separados por vírgula: avalie antes de continuar;
- `CUR_ENV` não existir.

Anote `WEB_SRC`. Esse diretório nunca pode ser apagado nem movido.

```bash
# Volumes e diretório de upload da API
docker inspect -f '{{range .Mounts}}{{.Type}} {{.Name}} {{.Source}} -> {{.Destination}}{{println}}{{end}}' ael_api_prod ael_web_prod
docker exec ael_api_prod printenv NODE_ENV APP_URL UPLOAD_PATH
docker exec ael_api_prod sh -c 'ls -ld /app/opencats/upload; test -w /app/opencats/upload && echo UPLOAD_GRAVAVEL; echo "arquivos no volume: $(ls -1 /app/opencats/upload | wc -l)"; echo "fora do volume: $(ls -1 /opencats/upload 2>/dev/null | wc -l)"' | tee "$LOGDIR/01-uploads.txt"
curl -fsS http://127.0.0.1:3001/api/health; echo
# Onde o Nginx serve o frontend e o limite de corpo
sudo nginx -T 2>/dev/null | grep -nE '^\s*(server_name|root|client_max_body_size|location|proxy_pass)\s' | tee "$LOGDIR/01-nginx.txt"
df -h /opt/ael /var/lib/docker
node -v; npm -v
```

| Verificação | Esperado | Se não for |
|---|---|---|
| Mount da API | `volume ael_uploads_data ... -> /app/opencats/upload` | **Pare.** Os uploads não estão no volume. |
| `printenv` | `production`, `https://...` e `/app/opencats/upload` | **Pare.** Revise o `.env.production`. |
| `UPLOAD_GRAVAVEL` | aparece | **Pare.** O volume pertence a outro UID; a API roda como `node` (UID 1000). Corrija com `docker run --rm -v ael_uploads_data:/d alpine chown -R 1000:1000 /d` **somente** depois do backup e de avaliar o acesso de leitura do OpenCATS (www-data). |
| `fora do volume` | `0` | Antes da etapa 6, copie os arquivos: `docker exec ael_api_prod sh -c 'cp -an /opencats/upload/. /app/opencats/upload/'`. |
| `health` | `"status":"ok"`, `"db":"connected"` | **Pare.** |
| `root` do Nginx | um caminho de `dist` | Anote em `DIST_ROOT` (abaixo). Se `location /` tiver `proxy_pass`, o frontend vem da própria imagem da API: use `DIST_ROOT=` vazio e pule a etapa 7. |
| `client_max_body_size` | `12M` ou mais | Com `10M`, uma foto e um currículo perto de 5 MB cada, aceitos pela API, recebem **413** no Nginx. Avalie aumentar para `12M` (é decisão sua; não faz parte deste procedimento). |
| `df` | 2 GB ou mais livres | Libere espaço. |
| `node -v` | v20 ou superior | Use o build em container da etapa 5. |

```bash
DIST_ROOT=<valor de root do Nginx, ex.: /var/www/ael-talent/frontend/dist>
readlink -f "$DIST_ROOT"   # se cair dentro de $CUR, veja a nota da etapa 7
```

**Migrações** (somente leitura):

```bash
DBX='docker exec -i ael_db_prod sh -c "MYSQL_PWD=\"\$MYSQL_ROOT_PASSWORD\" mariadb --default-character-set=utf8mb4 -uroot \"\$MYSQL_DATABASE\""'
eval "$DBX" <<'SQL' | tee "$LOGDIR/01-migracoes.txt"
SELECT COUNT(*) AS m004 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME IN ('is_active','credentials_changed_at');
SELECT COUNT(*) AS m005 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME = 'idx_candidate_email1_unique';
SELECT COUNT(*) AS m006 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ael_admin_session_revocation';
SELECT field_name, extra_field_type AS m007 FROM extra_field_settings WHERE data_item_type = 100 AND field_name IN ('Area de Interesse','CNH');
SELECT FIND_IN_SET('Ensino+Fundamental+Incompleto', extra_field_options) AS m008, extra_field_type, extra_field_options FROM extra_field_settings WHERE data_item_type = 100 AND field_name = 'Escolaridade';
SQL
```

**Vagas ocultas pelo administrador** (somente leitura). Esta versão respeita a ocultação do
OpenCATS (`is_admin_hidden`) também em vagas `Active-Share`, que antes continuavam no portal:

```bash
eval "$DBX" <<'SQL' | tee "$LOGDIR/01-vagas-ocultas.txt"
SELECT joborder_id, title, status FROM joborder WHERE status = 'Active-Share' AND COALESCE(is_admin_hidden, 0) = 1;
SQL
```

As vagas listadas **saem do portal** depois da troca da API. Se alguma deve continuar visível,
reexiba-a no OpenCATS (é uma decisão sua; o painel do portal recusa publicar vaga oculta).

Esperado nas migrações: `m004=2`, `m005=1`, `m006=1` e `m007=1` nas duas linhas. Como a versão em
produção já roda, as 006 e 007 provavelmente já foram aplicadas. Se a produção já roda a 74c7eaf
com a 008 aplicada, `m008=1` e esta versão não precisa de nenhuma migração; antes da 008,
`m008=0`. Anote o resultado para a etapa 4.

**Opção "primeiro emprego" no OpenCATS** (somente leitura). A declaração usa uma opção que já
existe na lista "Tempo de Experiencia":

```bash
eval "$DBX" <<'SQL' | tee "$LOGDIR/01-tempo-experiencia.txt"
SELECT FIND_IN_SET('Sem+experiência+(Primeiro+emprego)', extra_field_options) AS primeiro_emprego, extra_field_options FROM extra_field_settings WHERE data_item_type = 100 AND field_name = 'Tempo de Experiencia';
SQL
```

Esperado: `primeiro_emprego=1`. Com 0 (lista alterada no OpenCATS), o portal funciona igual e o
filtro do RH também; só a tela de edição do OpenCATS mostra o valor como opção extra do
candidato. Se quiser, inclua a opção pela tela de configuração do OpenCATS. Não é preciso migração.

Confira também `extra_field_options` de "Escolaridade". A 008 não duplica um nível que já
exista, nem quando a tela de configuração do OpenCATS o gravou codificado (`Ensino+M%C3%A9dio+Completo`).
Se a lista tiver outro formato inesperado (por exemplo, `Ensino Médio Completo` com espaços em vez
de `+`), não aplique a 008 e inclua os três níveis novos pela própria tela do OpenCATS.

## 2. Preparar a release nova (não afeta produção)

```bash
TMP=$(mktemp -d)
curl -fsSL -o "$TMP/ael.tar.gz" "https://github.com/DiranJr/Ael-talent/archive/$NEW_SHA.tar.gz"
tar -tzf "$TMP/ael.tar.gz" | head -1          # esperado: Ael-talent-<NEW_SHA>/
sudo mkdir "$NEW"                              # falha se já existir: não sobrescreva
sudo tar -xzf "$TMP/ael.tar.gz" -C "$NEW" --strip-components=1
echo "$NEW_SHA" | sudo tee "$NEW/REVISION" >/dev/null
sudo install -m 600 "$CUR_ENV" "$NEW/.env.production"
sudo cmp "$CUR_ENV" "$NEW/.env.production" && echo ENV_IDENTICO
ls "$NEW"/docker-compose.prod.yml "$NEW"/docker/Dockerfile.api "$NEW"/scripts/backup-production.sh
grep -c talentPoolRegistrationUpload "$NEW/frontend/server/upload.js"   # marca do hotfix de upload: >= 1
grep -c installAsyncErrorHandling "$NEW/frontend/server/index.js"       # marca da auditoria: >= 1
grep -c "Ensino Fundamental Incompleto" "$NEW/frontend/src/utils/educationLevels.js"   # marca da escolaridade: >= 1
grep -c "NO_EXPERIENCE_VALUE" "$NEW/frontend/src/utils/experiences.js"                # marca da experiência opcional: >= 1
ls "$NEW/scripts/008_escolaridade_niveis_basicos.sql"
```

O repositório é público, então o `curl` não precisa de token. Sem saída para a internet na VPS,
baixe o tarball numa estação e copie-o com `scp`.

**Validar o compose da release com o mesmo projeto e o mesmo env:**

```bash
C="sudo docker compose -p $PROJ --env-file $NEW/.env.production -f $NEW/docker-compose.prod.yml"
APP_URL=$(sudo sed -n 's/^APP_URL=//p' "$NEW/.env.production" | tr -d '"'); echo "APP_URL=$APP_URL"   # usado nas etapas 7 e 8
$C config -q && echo COMPOSE_OK
$C config | grep -nE 'container_name|APP_URL|UPLOAD_PATH|NODE_ENV|name: ael_' | tee "$LOGDIR/02-compose.txt"
diff -u "$CUR_COMPOSE" "$NEW/docker-compose.prod.yml" | tee "$LOGDIR/02-compose.diff"
```

**Pare se:**

- não aparecer `COMPOSE_OK`;
- surgir algum aviso `variable is not set`;
- `APP_URL` não começar com `https://`;
- `UPLOAD_PATH` for diferente de `/app/opencats/upload`;
- os nomes dos volumes forem diferentes de `ael_mariadb_data`, `ael_uploads_data` e
  `ael_attachments_data`;
- o `diff` mostrar uma alteração local do compose antigo que você precisa manter.
  Nesse caso, reaplique-a no compose da release antes de seguir.

No `diff`, o esperado é: **nenhuma diferença** se a produção já roda a b7bb0ee; se ainda roda a
417da0e, só três mudanças no serviço `api`: o volume `attachments_data:/app/opencats/attachments:ro`,
a variável `ATTACHMENTS_PATH` e o comentário "Node.js 22".

## 3. Backup completo (não afeta produção)

Use o script da release nova, mas com `APP_DIR` apontando para a instalação **atual**,
para que o backup leve o `.env.production` e o compose que estão em uso.

```bash
sudo APP_DIR="$CUR" COMPOSE_FILE="$CUR_COMPOSE" ENV_FILE="$CUR_ENV" \
     OPENCATS_CONFIG="$WEB_SRC/config.php" FRONTEND_DIST_DIR="${DIST_ROOT:-$CUR/frontend/dist}" \
     BACKUP_LABEL="pre-deploy-$SHA7" SAVE_API_IMAGE=1 \
     bash "$NEW/scripts/backup-production.sh" | tee "$LOGDIR/03-backup.txt"
B=$(ls -1dt /opt/ael/backups/ael_backup_*_pre-deploy-"$SHA7" | head -1); echo "$B" | tee "$LOGDIR/03-backup-dir.txt"
sudo bash "$NEW/scripts/backup-production.sh" --verify "$B"
sudo grep -E '^(git_sha|config_env_files|frontend_dist|volume_|api_image_id|api_unmounted|warnings)' "$B/manifest.txt"
docker tag "$CUR_IMG_ID" "ael-talent-api:rollback-${PREV_SHA:0:7}"
```

**Esperado:**

- as duas execuções terminam com código 0;
- `$B/BACKUP_COMPLETED` existe;
- `volume_uploads_status=OK` e `volume_attachments_status=OK`;
- `config_env_files` lista o `.env.production`.

Sem `.git` na instalação, o manifest registra `git_sha=desconhecido` e conta um aviso.
Isso é esperado.

**Pare se:** o diretório terminar em `.FAILED`. O motivo está em `backup.log`, dentro dele.

Copie `$B` para fora da VPS antes de seguir. É o backup off-site.

## 4. Migrações, somente se faltarem (não afeta produção)

Aplique só o que a etapa 1 mostrou como ausente. As migrações são idempotentes e funcionam
com a versão anterior. **Esta versão não traz migração nova:** se a produção já roda a 74c7eaf
com `m006=1`, `m007=1` e `m008=1`, pule esta etapa.

```bash
# somente se m006 = 0 (obrigatória: sem ela o painel do RH responde 503)
eval "$DBX" < "$NEW/scripts/006_admin_session_revocation.sql"
# somente se m007 != 1 em alguma linha (recomendada)
eval "$DBX" < "$NEW/scripts/007_extra_fields_multivalor.sql"
# somente se m008 = 0 e a lista não tiver itens codificados (recomendada; só configuração)
eval "$DBX" < "$NEW/scripts/008_escolaridade_niveis_basicos.sql" | tee "$LOGDIR/04-m008.txt"
```

Repita a consulta da etapa 1. Depois da 008, `m008=1` e a lista começa por Ensino Fundamental
Incompleto, Ensino Fundamental Completo, Ensino Médio Incompleto e Ensino Médio Completo, sem
itens repetidos. **Pare se:** `m004` for diferente de 2 ou `m005` for
diferente de 1. Nesse caso, avalie a situação, porque a 005 falha quando há e-mails
duplicados.

## 5. Build do frontend e da imagem (não afeta produção)

O `dist` precisa existir **antes** do build da imagem, porque o `Dockerfile.api`
copia `frontend/dist`. Numa release nova não existe `dist` antigo: se o build do
frontend falhar, o build da imagem falha também, em vez de empacotar um `dist` velho.

```bash
# Build num container descartável: os scripts das dependências não rodam como root no host
sudo docker run --rm -v "$NEW/frontend:/w" -w /w node:22-alpine sh -c 'npm ci --no-audit --no-fund && npm run build'
test -f "$NEW/frontend/dist/index.html" && echo DIST_OK

cd "$NEW"
sudo docker build -f docker/Dockerfile.api -t "ael-talent-api:$SHA7" . | tee "$LOGDIR/05-build.txt"
docker image inspect -f '{{json .Config.Healthcheck}} user={{.Config.User}}' "ael-talent-api:$SHA7"
docker run --rm --network none --entrypoint grep "ael-talent-api:$SHA7" -c talentPoolRegistrationUpload /app/server/upload.js
```

**Esperado:**

- aparece `DIST_OK`;
- o build termina sem erro;
- o healthcheck da imagem é `wget -qO- http://127.0.0.1:3001/api/health`, com `user=node`;
- o `grep` retorna 1 ou mais.

**Se falhar:** nada mudou em produção. Investigue; a release pode ser apagada.

## 6. Trocar só a API (cerca de 20 s)

```bash
docker exec ael_api_prod sh -c 'ls -1 /app/opencats/upload | wc -l' | tee "$LOGDIR/06-uploads-antes.txt"
docker tag "ael-talent-api:$SHA7" ael-talent-api:1.0.0       # a tag fixa usada pelo compose
cd "$NEW"
sudo docker compose -p "$PROJ" --env-file "$NEW/.env.production" -f "$NEW/docker-compose.prod.yml" up -d --no-deps --no-build --force-recreate api
for i in $(seq 1 30); do curl -fsS http://127.0.0.1:3001/api/health && break; sleep 2; done; echo
sleep 25; docker inspect -f '{{.State.Health.Status}} {{.Image}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.project.working_dir"}}' ael_api_prod
docker inspect -f '{{range .Mounts}}{{.Name}} -> {{.Destination}}{{println}}{{end}}' ael_api_prod
docker exec ael_api_prod sh -c 'printenv APP_URL UPLOAD_PATH ATTACHMENTS_PATH; test -w /app/opencats/upload && echo UPLOAD_GRAVAVEL; ls -1 /app/opencats/upload | wc -l'
# Anexos do OpenCATS: leitura sim, gravação não (montagem :ro)
docker exec ael_api_prod sh -c 'test -r /app/opencats/attachments && echo ANEXOS_LEGIVEIS; touch /app/opencats/attachments/.t 2>/dev/null && echo ERRO_GRAVAVEL || echo ANEXOS_SOMENTE_LEITURA'
docker logs --since 5m ael_api_prod 2>&1 | grep -iE 'CRÍTICO|error' | head
docker ps --filter name=ael_ --format '{{.Names}}\t{{.Status}}'
```

**Esperado:**

- health `"status":"ok"` e container `healthy`;
- a imagem é o ID de `ael-talent-api:$SHA7`, o projeto é o mesmo `$PROJ` e
  `working_dir=$NEW`;
- os mounts `ael_uploads_data -> /app/opencats/upload` e `ael_attachments_data -> /app/opencats/attachments`;
- a contagem de arquivos é igual à de antes;
- nenhuma linha `CRÍTICO`;
- `ael_db_prod` e `ael_web_prod` com o mesmo uptime de antes, ou seja, não foram
  recriados.

**Se falhar** (inclusive *"container name already in use"*, que indica outro nome de
projeto): vá para a etapa 9.

## 7. Atualizar o `dist` servido pelo Nginx

Pule esta etapa se `DIST_ROOT` estiver vazio, ou seja, se o Nginx fizer proxy de `/`
para a API.

O backup da etapa 3 já guardou o `dist` atual (`frontend_dist.tar.gz`). Copie os assets
primeiro e o `index.html` por último, sem `--delete`. Assim, quem está com a página
aberta continua achando os chunks antigos.

```bash
sudo rsync -a --exclude index.html "$NEW/frontend/dist/" "$DIST_ROOT/"
sudo rsync -a "$NEW/frontend/dist/index.html" "$DIST_ROOT/index.html"
curl -fsS "$APP_URL/" | grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' | head -1 | xargs -I{} test -f "$DIST_ROOT/{}" && echo DIST_PUBLICADO
```

Se `DIST_ROOT` ficar **dentro** de uma release ou da instalação antiga, o rsync altera
aquele diretório. Funciona, mas a release antiga deixa de ser imutável; o rollback do
`dist` passa a vir do `frontend_dist.tar.gz` do backup. Quando quiser, você pode mudar
de uma vez o `root` do Nginx para um caminho estável, por exemplo um link
`/opt/ael/current -> releases/<release>` e `root /opt/ael/current/frontend/dist;`.
Essa mudança é sua e não faz parte deste procedimento.

## 8. Verificação final

**1. Teste do hotfix pelo Nginx, sem gravar nada no banco.** Duas fotos na mesma
requisição são recusadas pelo multer antes de qualquer acesso ao banco, e o upload
parcial é apagado:

```bash
printf '\xff\xd8\xff\xe0' > /tmp/a6.jpg; head -c 2048 /dev/zero >> /tmp/a6.jpg
curl -sS -w '\nHTTP %{http_code}\n' -H "Origin: $APP_URL" \
  -F first_name=Smoke -F last_name=Teste -F "email=smoke-$(date +%s)@teste.invalid" -F phone=11999990000 \
  -F city=Teste -F state=PA -F consent_lgpd=true \
  -F "photo=@/tmp/a6.jpg;type=image/jpeg" -F "photo=@/tmp/a6.jpg;type=image/jpeg" \
  "$APP_URL/api/talent-pool/register"
rm -f /tmp/a6.jpg
docker exec ael_api_prod sh -c 'ls -1 /app/opencats/upload | wc -l'   # igual à contagem anterior
```

A resposta esperada é `HTTP 400` com *"Envie no máximo uma foto e um currículo..."*.
A versão antiga respondia *"Envie apenas um arquivo por vez."*.

**2. No navegador, em aba anônima:**

- o portal abre, lista as vagas e o detalhe da vaga abre;
- no Banco de Talentos, o formulário de cadastro abre e mostra os campos de foto e de
  currículo. O cadastro completo com foto e currículo grava dados no banco de
  produção: faça-o só se quiser, com dados fictícios, e remova o registro pelo painel
  do RH depois;
- no painel do RH: login, abrir um candidato recente, a foto aparece e o currículo
  abre (o botão abre o currículo, não a foto); abrir um candidato com anexo enviado pelo
  OpenCATS e baixar o anexo; o histórico do candidato aparece; logout sem tela branca;
- no cadastro do Banco de Talentos, etapa 3: o nível começa em "Selecione o nível..." e a lista
  tem Ensino Fundamental Incompleto, Ensino Fundamental Completo, Ensino Médio Incompleto e
  Ensino Médio Completo antes dos níveis técnico, superior e pós. Não é preciso concluir o cadastro;
- no painel do RH, Banco de Talentos: o filtro de escolaridade tem "Por grupo" e "Nível específico",
  e filtrar por "Ensino Médio (todos)" responde sem erro;
- no OpenCATS, na edição de um candidato fictício (ou só abrindo a tela, sem salvar), a lista
  "Escolaridade" mostra os níveis novos;
- no cadastro do Banco de Talentos, etapa 4: o título diz "(opcional)", o resumo e os campos de
  cargo e empresa não têm asterisco, aparece a opção "Não possuo experiência profissional / Busco meu
  primeiro emprego" e o botão "Próximo" leva à etapa 5 com tudo em branco. Não é preciso concluir;
- no painel do RH, Banco de Talentos: o filtro de experiência tem "Primeiro emprego (sem
  experiência)", "Menos de 1 ano" e "Não informada", e filtrar por "Não informada" responde sem
  erro; um candidato sem tempo de experiência aparece como "Não informada" (antes, "Sem exp.");
  no detalhe de um candidato com histórico, o bloco "Experiência Profissional" lista cargo, empresa e
  período;
- no portal do candidato: login e logout. Em "Primeiro acesso?" aparece só o campo de
  e-mail e o botão "Enviar Código de Acesso". Não envie, para não gerar e-mail real.

**3. Registro do deploy:**

```bash
echo "$(date -Is) $NEW_SHA $NEW backup=$B" | sudo tee -a "$REL_ROOT/DEPLOYS.log"
```

Mantenha `$CUR`, `WEB_SRC`, `$B` e a imagem `ael-talent-api:rollback-${PREV_SHA:0:7}` por pelo
menos 7 dias.

## 9. Rollback para a release anterior

Use quando a etapa 6, 7 ou 8 falhar. **O banco não precisa voltar:** a 006, a 007 e a 008 são
compatíveis com as versões anteriores (a 008 só acrescenta itens à lista do OpenCATS; a
reversão opcional está no cabeçalho do arquivo). Os dados gravados por esta versão continuam
legíveis pela anterior: o "primeiro emprego" é uma opção já existente de "Tempo de Experiencia" e
os cadastros sem experiência simplesmente não têm "Historico Profissional". Se a versão anterior for a 417da0e, o compose
dela (`$CUR_COMPOSE`) não tem a montagem de anexos, e o rollback a remove junto.

```bash
docker tag "ael-talent-api:rollback-${PREV_SHA:0:7}" ael-talent-api:1.0.0
cd "$CUR"
sudo docker compose -p "$PROJ" --env-file "$CUR_ENV" -f "$CUR_COMPOSE" up -d --no-deps --no-build --force-recreate api
for i in $(seq 1 30); do curl -fsS http://127.0.0.1:3001/api/health && break; sleep 2; done; echo
docker inspect -f '{{.Image}} {{index .Config.Labels "com.docker.compose.project.working_dir"}}' ael_api_prod   # esperado: $CUR_IMG_ID e $CUR
```

**`dist`, se a etapa 7 já tiver rodado:**

```bash
T=$(mktemp -d); sudo tar -xzf "$B/frontend_dist.tar.gz" -C "$T"
sudo rsync -a "$T/$(basename "$DIST_ROOT")/" "$DIST_ROOT/"   # sem --delete: os chunks novos ficam, sem efeito
```

Se `ael-talent-api:rollback-${PREV_SHA:0:7}` tiver sumido, carregue a imagem do backup:
`gunzip -c "$B/api_image.tar.gz" | docker load` e depois
`docker tag "$CUR_IMG_ID" ael-talent-api:1.0.0`.

**Restaurar o banco é o último recurso**, porque descarta tudo o que foi gravado
depois do backup:

```bash
sudo APP_DIR="$CUR" ENV_FILE="$CUR_ENV" COMPOSE_FILE="$CUR_COMPOSE" OPENCATS_CONFIG="$WEB_SRC/config.php" \
     bash "$NEW/scripts/restore-production.sh" "$B"          # só mostra o plano
# depois, com --yes --stop-app (ver docs/BACKUP-RESTAURACAO.md)
```

Passe essas variáveis para que o backup *pre-restore*, que o restore faz
automaticamente, leve o `.env.production` e o compose em uso.

## Observações

- **"Último Cargo" igual ao cargo desejado em cadastros antigos.** Até a 74c7eaf, a API gravava o
  cargo desejado em "Ultimo Cargo" quando o cadastro chegava sem experiência. Esta versão não faz
  mais isso e **não altera** os registros existentes. Para o RH avaliar (somente leitura):

  ```bash
  eval "$DBX" <<'SQL'
  SELECT COUNT(*) AS ultimo_cargo_igual_ao_desejado FROM extra_field u JOIN extra_field d
    ON d.data_item_id = u.data_item_id AND d.data_item_type = 100 AND d.field_name = 'Cargo Desejado'
  WHERE u.data_item_type = 100 AND u.field_name = 'Ultimo Cargo' AND u.value = d.value;
  SQL
  ```

  O número inclui candidatos em que os dois valores coincidem de verdade. Qualquer correção é uma
  decisão do RH, caso a caso.

- **Anexos do OpenCATS que não abrem pelo painel.** Se os arquivos do volume de anexos
  só puderem ser lidos pelo dono (`www-data`, modo 600), a API, que roda como `node`,
  responde 404 ao baixar. A API continua no ar. O anexo continua abrindo pelo OpenCATS.
- **Variáveis não repassadas pelo compose.** `SMTP_SECURE`, `SMTP_FROM_NAME`,
  `SMTP_REPLY_TO` e `TZ` estão no `.env.production.example`, mas o compose não as repassa
  à API. Valem os valores padrão, como já acontece hoje. Repassá-las é uma mudança futura,
  que precisa ser conferida com o SMTP em uso.
