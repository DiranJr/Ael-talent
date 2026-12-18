# Atualização manual da VPS — sprint de estabilização (dez/2026)

Procedimento para levar a `main` desta sprint à produção (`/opt/ael/Ael-talent`).
Executado **somente pelo responsável pela VPS**. Nenhum passo é automático: o
push na `main` não dispara deploy (o único workflow, `.github/workflows/ci.yml`,
só testa).

Cada etapa termina com uma **verificação**. Se ela falhar, **pare** e siga a
coluna "Se falhar". Até a etapa 6 nada em produção muda de comportamento.

| Etapa | O que faz | Para o site? |
|---|---|---|
| 1 | Conferências | Não |
| 2 | Backup completo | Não |
| 3 | Baixar o código novo | Não |
| 4 | Migrações 006 e 007 (compatíveis com a versão atual) | Não |
| 5 | Build do frontend e da imagem | Não |
| 6 | Recriar só o container da API | ~20 s na API |
| 7 | Verificação final | Não |

---

## 1. Conferências

```bash
cd /opt/ael/Ael-talent
git status --short
git rev-parse HEAD | tee ~/ael_sha_anterior.txt
docker inspect -f '{{.Image}}' ael_api_prod | tee ~/ael_imagem_anterior.txt
docker exec ael_api_prod printenv APP_URL UPLOAD_PATH
docker exec ael_api_prod sh -c 'echo "volume: $(ls -1 /app/opencats/upload 2>/dev/null | wc -l)"; echo "fora do volume: $(ls -1 /opencats/upload 2>/dev/null | wc -l)"'
grep -cE '^APP_URL=https://' .env
grep -E '^(SESSION_SECRET|ADMIN_SESSION_SECRET)=' .env | grep -ciE 'cole_aqui|gere_|exemplo|change_?me'
sudo nginx -T 2>/dev/null | grep -E '^\s*root '
df -h /opt/ael
```

| Verificação | Esperado | Se falhar |
|---|---|---|
| `git status --short` | vazio | Há alterações locais (provavelmente no `docker-compose.prod.yml`). Guarde-as: `git diff > ~/ael_alteracoes_locais.patch && git stash`. A versão nova do compose já repassa `APP_URL` e `UPLOAD_PATH` à API; compare o patch com ela antes de reaplicar qualquer coisa. |
| `grep -c APP_URL` | `1` | O compose novo lê `APP_URL` do `.env`. Acrescente `APP_URL=https://carreiras.grupoaelengenharia.com.br` (o domínio real) ao `.env`. Sem isso a API **não inicia**. Se você usa outro arquivo (`--env-file .env.production`), confira nele e use o mesmo `--env-file` em todos os comandos `docker compose` abaixo. |
| segredos de exemplo | `0` | A API nova recusa iniciar com os textos de exemplo dos `.env.*.example`. Gere novos valores (`openssl rand -hex 32`) antes de continuar. Isso encerra as sessões abertas. |
| `fora do volume` | `0` | Há currículos gravados fora do volume (somem ao recriar o container). Antes da etapa 6: `docker exec ael_api_prod sh -c 'cp -an /opencats/upload/. /app/opencats/upload/'` e confira a contagem de novo. |
| `root` do Nginx | caminho do `dist` | Anote. Se não for `/opt/ael/Ael-talent/frontend/dist`, use `FRONTEND_DIST_DIR=<caminho>` no backup e copie o `dist` novo para lá na etapa 6. |
| `df -h` | ≥ 2 GB livres | Libere espaço antes do backup. |

## 2. Backup completo

O script de backup novo vem do commit que será implantado (o antigo deixava os currículos de fora).

```bash
cd /opt/ael/Ael-talent
git fetch origin
git show origin/main:scripts/backup-production.sh > /tmp/ael-backup-production.sh
sudo APP_DIR=/opt/ael/Ael-talent BACKUP_LABEL=pre-deploy SAVE_API_IMAGE=1 bash /tmp/ael-backup-production.sh
B=$(ls -1dt /opt/ael/backups/ael_backup_*_pre-deploy | head -1); echo "$B" | tee ~/ael_backup_dir.txt
sudo APP_DIR=/opt/ael/Ael-talent bash /tmp/ael-backup-production.sh --verify "$B"
docker tag "$(cat ~/ael_imagem_anterior.txt)" ael-talent-api:rollback
```

**Esperado:** as duas execuções terminam com código 0 e o diretório contém `BACKUP_COMPLETED`.
**Se falhar:** não continue. O diretório vira `*.FAILED` e o motivo está em `backup.log` dentro dele.

## 3. Baixar o código novo

```bash
cd /opt/ael/Ael-talent
git switch main
git pull --ff-only origin main
git rev-parse HEAD
```

**Esperado:** o SHA informado no relatório da sprint.
**Se falhar** (não é fast-forward): não force. Volte ao SHA anotado (`git switch --detach $(cat ~/ael_sha_anterior.txt)`) e avalie a divergência.

## 4. Migrações do banco

As duas são idempotentes, não apagam dados e funcionam com a versão atual da API. Por isso rodam **antes** da troca do código.

```bash
cd /opt/ael/Ael-talent
DBX='docker exec -i ael_db_prod sh -c "MYSQL_PWD=\"\$MYSQL_ROOT_PASSWORD\" mariadb --default-character-set=utf8mb4 -uroot \"\$MYSQL_DATABASE\""'

# Pré-requisito: 004 e 005 já aplicadas (esperado: 2 e 1)
eval "$DBX" <<'SQL'
SELECT COUNT(*) AS colunas_004 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME IN ('is_active','credentials_changed_at');
SELECT COUNT(*) AS indice_005 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND INDEX_NAME = 'idx_candidate_email1_unique';
SQL

eval "$DBX" < scripts/006_admin_session_revocation.sql      # OBRIGATÓRIA
eval "$DBX" < scripts/007_extra_fields_multivalor.sql       # recomendada

eval "$DBX" <<'SQL'
SHOW TABLES LIKE 'ael_admin_session_revocation';
SELECT field_name, extra_field_type FROM extra_field_settings WHERE data_item_type = 100 AND field_name IN ('Area de Interesse','CNH');
SQL
```

**Esperado:** a tabela `ael_admin_session_revocation` existe, e os dois campos aparecem com `extra_field_type = 1`.
**Se falhar:**
- Pré-requisito diferente de `2` e `1`: pare. A 004 é idempotente e pode ser aplicada. A 005 falha se houver e-mails duplicados, que precisam ser resolvidos antes.
- Sem a 006, o painel do RH responde 503 depois da etapa 6. O portal do candidato não é afetado.

## 5. Build do frontend e da imagem

O `dist` precisa ser gerado **antes** da imagem, que o copia.

```bash
cd /opt/ael/Ael-talent/frontend && npm ci && npm run build && cd ..
docker compose -f docker-compose.prod.yml build api
```

**Esperado:** as duas etapas terminam sem erro. A imagem agora usa Node 22.
**Se falhar:** nada mudou em produção. Volte o código (`git switch --detach $(cat ~/ael_sha_anterior.txt)`) e investigue.

## 6. Trocar a API

```bash
cd /opt/ael/Ael-talent
docker compose -f docker-compose.prod.yml up -d --no-deps api
for i in $(seq 1 30); do curl -fsS http://127.0.0.1:3001/api/health && break; sleep 2; done; echo
docker ps --filter name=ael_api_prod --format '{{.Status}}'
docker logs --since 5m ael_api_prod 2>&1 | grep -iE 'CRÍTICO|error' | head
```

Se o `root` do Nginx (etapa 1) não for este repositório, copie o `dist` novo: `sudo rsync -a --delete frontend/dist/ <root do Nginx>/`.

**Esperado:** health `"status":"ok"`, container `healthy`, sem linhas `CRÍTICO`.
**Se falhar:** faça o rollback (seção 8).

## 7. Verificação final (navegador, aba anônima)

1. O portal abre, lista vagas e o detalhe da vaga abre.
2. No painel do RH: login, editar uma vaga publicada, salvar e conferir a mudança no portal.
3. Logout, novo login com outro perfil (recrutador e Super Admin), sem tela branca.
4. No Banco de Talentos: a foto de um candidato aparece, e o currículo abre.
5. No portal do candidato: login, marcar mais de uma área e CNH, salvar, recarregar a página e conferir.
6. Teste da revogação: faça login no painel, copie o token (`localStorage.ael_admin_token` no console), faça logout e rode `curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer <token>" http://127.0.0.1:3001/api/admin/stats`. **Esperado: `401`**, inclusive depois de `docker restart ael_api_prod`.

## 8. Rollback da aplicação

Use quando a etapa 6 ou 7 falhar. **O banco não precisa voltar**: a 006 só cria uma tabela nova, e a 007 só troca o tipo de dois campos na tela do OpenCATS. A versão anterior funciona com as duas.

```bash
cd /opt/ael/Ael-talent
B=$(cat ~/ael_backup_dir.txt)
git switch --detach "$(cat ~/ael_sha_anterior.txt)"
mv frontend/dist "frontend/dist.falho.$(date +%s)" && sudo tar -xzf "$B/frontend_dist.tar.gz" -C frontend/
ls frontend/dist/index.html
docker tag ael-talent-api:rollback ael-talent-api:1.0.0
docker compose -f docker-compose.prod.yml up -d --no-deps --no-build api
curl -fsS http://127.0.0.1:3001/api/health; echo
```

O `dist` com falha fica guardado como `frontend/dist.falho.<data>` (nada é apagado). Se o Nginx servir o `dist` de outro caminho, extraia o arquivo no diretório-pai desse caminho.

Se você reaplicou alterações locais do compose (etapa 1), restaure-as também (`git stash pop` ou o patch salvo).

**Opcional:** desfazer a 007 (volta a lista suspensa no OpenCATS, sem perda de dados):

```bash
eval "$DBX" <<'SQL'
UPDATE extra_field_settings SET extra_field_type = 5 WHERE data_item_type = 100 AND field_name IN ('Area de Interesse','CNH') AND extra_field_type = 1;
SQL
```

**Restaurar o banco é o último recurso:** descarta tudo o que foi gravado depois do backup. Veja `docs/BACKUP-RESTAURACAO.md`, que cobre `scripts/restore-production.sh <dir> --yes --stop-app`.
