# Backup, verificação, restauração e rollback — A&L Talent + OpenCATS

Produção: código em `/opt/ael/Ael-talent`, compose `docker-compose.prod.yml`, containers `ael_api_prod`, `ael_db_prod` e `ael_web_prod`. Os backups ficam em `/opt/ael/backups` (padrão).

> **Ordem de preferência em incidentes:** 1) rollback da aplicação (código + imagem + `dist`), 2) hotfix, 3) restaurar arquivos, 4) **restaurar o banco: último recurso**, porque descarta tudo o que foi gravado depois do backup (candidaturas, cadastros, currículos).

---

## 1. O que o backup contém

Cada execução cria um diretório **novo** `ael_backup_AAAAMMDD_HHMMSS[_rótulo]/`. Execuções anteriores nunca são sobrescritas.

| Arquivo | Conteúdo |
|---|---|
| `db_cats.sql.gz` | Dump consistente do MariaDB (`--single-transaction --routines --triggers --events`, utf8mb4), gerado dentro de `ael_db_prod` com as credenciais do próprio container (nenhuma senha passa pelo host) |
| `uploads.tar.gz` | Volume `ael_uploads_data` (currículos/documentos; API e OpenCATS) |
| `attachments.tar.gz` | Volume `ael_attachments_data` (anexos do OpenCATS) |
| `config.tar.gz` | `.env` / `.env.production`, `docker-compose.prod.yml`, `opencats/config.php` (**contém segredos**) |
| `frontend_dist.tar.gz` | Build do frontend (`frontend/dist`) |
| `api_unmounted_uploads.tar.gz` | Só aparece se a API estiver gravando uploads fora do volume (ver seção 7) |
| `api_image.tar.gz` | Só com `SAVE_API_IMAGE=1`: imagem Docker da API em execução |
| `manifest.txt` | Git SHA, imagem da API (tag e ID), versão do MariaDB, charset, contagem de tabelas/arquivos. Sem segredos |
| `SHA256SUMS` | Checksums de todos os artefatos |
| `BACKUP_COMPLETED` | Marcador de sucesso (só existe se tudo passou na verificação) |
| `backup.log` | Log da execução |

Proteções: `umask 077`, diretórios `700`, arquivos `600`, lock contra execuções simultâneas, falha em qualquer etapa (volume ausente, dump incompleto, disco cheio...) gera saída diferente de zero, arquivo `FAILED` e renomeia o diretório para `*.FAILED`. **Um backup sem `BACKUP_COMPLETED` não é válido.**

Não fica no backup (guarde à parte): config do Nginx em `/etc/nginx/sites-available/`, certificados em `/etc/letsencrypt/`, crontab e chaves SSH.

## 2. Fazer backup

> **Instalação por releases (`/opt/ael/releases`, sem `.git`):** os exemplos abaixo usam `/opt/ael/Ael-talent`.
> Numa instalação por releases, rode o script de qualquer release, mas informe os arquivos **em uso**:
> `sudo APP_DIR=<release atual> ENV_FILE=<release atual>/.env.production COMPOSE_FILE=<compose em uso> OPENCATS_CONFIG=<origem do web>/config.php FRONTEND_DIST_DIR=<root do Nginx> bash <release>/scripts/backup-production.sh`.
> Sem `APP_DIR`, o script salva o `.env` e o compose da pasta onde ele está. Como descobrir cada valor: etapa 1 de `docs/ATUALIZACAO-VPS.md`.
> O manifest registra `git_sha=desconhecido` (sem `.git`); o SHA da release fica no arquivo `REVISION` dela.

```bash
cd /opt/ael/Ael-talent
sudo bash scripts/backup-production.sh                              # backup normal
sudo BACKUP_LABEL=pre-deploy bash scripts/backup-production.sh      # antes de cada deploy
sudo BACKUP_LABEL=pre-deploy SAVE_API_IMAGE=1 bash scripts/backup-production.sh   # + imagem da API
```

O script não lê o `.env` como código (só o copia). Variáveis úteis (todas opcionais; os padrões são os de produção): `BACKUP_ROOT`, `ENV_FILE` (lista separada por `:`), `FRONTEND_DIST_DIR` (se o Nginx servir o `dist` de outro caminho, ex. `/var/www/ael-talent/frontend/dist`), `DB_CONTAINER`, `API_CONTAINER`, `UPLOADS_VOLUME`, `ATTACHMENTS_VOLUME`, `ATTACHMENTS_OPTIONAL=1` (só se o volume de anexos realmente não existir), `MIN_FREE_MB`. Lista completa: `bash scripts/backup-production.sh --help`.

**Rotação fica DESLIGADA por padrão** (nada é apagado). Para ligar: `RETENTION_DAYS=30 RETENTION_MIN_KEEP=14` — apaga só backups completos com mais de 30 dias e mantém sempre os 14 mais recentes. Backups `*.FAILED` nunca são apagados automaticamente.

Agendamento (`/etc/cron.d/ael-backup`, como root):

```cron
15 3 * * * root cd /opt/ael/Ael-talent && /usr/bin/bash scripts/backup-production.sh >> /var/log/ael-backup.log 2>&1
```

Copie os backups para **fora do servidor** (outro host/storage, de preferência criptografado). Backup só na mesma VPS não protege contra perda do disco ou da máquina.

## 3. Verificar um backup

```bash
sudo bash scripts/backup-production.sh --verify /opt/ael/backups/ael_backup_20261218_031500
```

Confere checksums SHA-256, o marcador `BACKUP_COMPLETED`, a presença de arquivos não listados, se o dump termina em `-- Dump completed` e se todo `.tar.gz` é legível. Retorna 0 só se tudo estiver íntegro. Rode depois de cada cópia off-site.

## 4. Rollback de uma atualização da aplicação (preferencial)

O compose usa sempre a tag `ael-talent-api:1.0.0`; um `up --build` sobrescreve a imagem anterior. Por isso, **antes de cada deploy**:

```bash
cd /opt/ael/Ael-talent
sudo BACKUP_LABEL=pre-deploy bash scripts/backup-production.sh
PREV_SHA=$(git rev-parse HEAD)
docker tag ael-talent-api:1.0.0 "ael-talent-api:pre-${PREV_SHA:0:12}"
```

Para voltar (o `git_sha` e o `api_image_id` também estão no `manifest.txt` do backup pre-deploy):

```bash
cd /opt/ael/Ael-talent
git checkout "$PREV_SHA"                                        # código anterior
docker tag "ael-talent-api:pre-${PREV_SHA:0:12}" ael-talent-api:1.0.0
docker compose -f docker-compose.prod.yml up -d --no-build api  # sobe a imagem anterior
# frontend: restaura o dist do backup pre-deploy
B=/opt/ael/backups/ael_backup_AAAAMMDD_HHMMSS_pre-deploy
mv frontend/dist "frontend/dist.falho.$(date +%s)" && tar -xzf "$B/frontend_dist.tar.gz" -C frontend/
curl -fsS http://127.0.0.1:3001/api/health
```

Se a tag `pre-*` não existir mas o backup tiver `api_image.tar.gz`: `gunzip -c "$B/api_image.tar.gz" | docker load` e `docker tag <api_image_id do manifest> ael-talent-api:1.0.0`. Sem nenhum dos dois: recrie a imagem a partir da release anterior em `/opt/ael/releases` (sem `git`), como na etapa 9 de `docs/ATUALIZACAO-VPS.md`.

As migrações `003`–`007` são aditivas: o código anterior funciona com elas aplicadas. **Não restaure o banco para desfazer um deploy.**

> **Atenção ao restaurar um dump antigo:** um backup feito antes da migração `006` não tem a tabela `ael_admin_session_revocation`. Com a API nova, o painel do RH responde **503** até a `006` ser reaplicada (`scripts/006_admin_session_revocation.sql`, idempotente). Da mesma forma, reaplique a `007` se quiser manter Área de Interesse/CNH como campo de texto no OpenCATS. Depois de qualquer restauração do banco, confira e reaplique `003`–`007` conforme `docs/ATUALIZACAO-VPS.md`.

## 5. Restaurar a partir de um backup (último recurso)

Destrutivo: recria o banco e substitui o conteúdo dos volumes. Primeiro, veja o plano (nada é alterado sem `--yes`):

```bash
cd /opt/ael/Ael-talent
sudo bash scripts/restore-production.sh /opt/ael/backups/ael_backup_20261218_031500
```

Para executar:

```bash
sudo bash scripts/restore-production.sh /opt/ael/backups/ael_backup_20261218_031500 --yes --stop-app
```

O que acontece, nesta ordem:

1. `--verify` do backup. Se falhar, nada é alterado.
2. Exige `ael_db_prod` em execução. `ael_api_prod` e `ael_web_prod` precisam estar parados, ou são parados por `--stop-app`.
3. Backup de segurança do estado atual (`*_pre-restore`). Se ele falhar, a restauração é abortada. `--skip-pre-backup` só quando o estado atual for irrecuperável (ex.: servidor novo com banco vazio).
4. `DROP DATABASE` + `CREATE DATABASE` com o charset/collation originais e carga do dump. O usuário `ael_prod` e seus grants são preservados.
5. Apaga o conteúdo de `ael_uploads_data` e `ael_attachments_data` e extrai os arquivos do backup (donos e permissões preservados).
6. Confere se o número de tabelas e de arquivos bate com o `manifest.txt` e reinicia os containers parados.

Opções: `--skip-db` (só arquivos) e `--skip-files` (só banco). A configuração (`.env`, compose) **não** é restaurada automaticamente. Para comparar: `mkdir -m 700 /tmp/ael-cfg && tar -xzf <backup>/config.tar.gz -C /tmp/ael-cfg` (apague a pasta depois).

Log: `/opt/ael/backups/restore-logs/`. Se o script falhar no meio, ele informa onde ficou o backup `pre-restore` e deixa a aplicação parada para análise.

Servidor novo (desastre): clonar o repositório em `/opt/ael/Ael-talent` no `git_sha` do manifest, extrair `.env` e `opencats/config.php` de `config.tar.gz`, `docker compose -f docker-compose.prod.yml up -d db` (cria os volumes), restaurar com `--yes --skip-pre-backup`, extrair `frontend_dist.tar.gz`, subir `api`/`web` e reconfigurar Nginx/TLS.

### Checagem pós-restauração

- [ ] `curl -fsS http://127.0.0.1:3001/api/health` retorna `db: connected`
- [ ] Login do RH funciona e existe Super Admin (`SELECT COUNT(*) FROM user WHERE access_level >= 900` ≥ 1)
- [ ] Um currículo recente abre pelo painel do RH (arquivos de `upload/` batem com a tabela `attachment`)
- [ ] Vagas públicas aparecem no portal

## 6. Teste isolado de backup/restauração

`scripts/test-backup-restore.sh` sobe um MariaDB e volumes **descartáveis** (prefixo `ael_bkptest_`), carrega `opencats/db/cats_schema.sql` + dados fictícios, faz backup, adultera/apaga e restaura, e compara contagens, `CHECKSUM TABLE`, hash do dump e hash de cada arquivo. Também testa os caminhos de falha. Não toca em produção. Roda em Linux. Em Windows/macOS, rode dentro de um container (comando no cabeçalho do script).

## 7. Uploads gravados fora do volume (atenção)

Sem `UPLOAD_PATH`, a API grava em `/opencats/upload` **dentro do container**, fora do volume `ael_uploads_data` (montado em `/app/opencats/upload`), e esses arquivos se perdem quando o container é recriado. As versões do `docker-compose.prod.yml` que não repassam `UPLOAD_PATH` à API têm esse problema. O backup detecta a situação, emite AVISO e salva os arquivos em `api_unmounted_uploads.tar.gz`.

Ao publicar o compose que define `UPLOAD_PATH=/app/opencats/upload`, faça isto **antes** do `up -d`, que recria o container:

```bash
sudo BACKUP_LABEL=pre-upload-path bash scripts/backup-production.sh
docker exec ael_api_prod sh -c '[ -d /opencats/upload ] && cp -an /opencats/upload/. /app/opencats/upload/ || echo "nada fora do volume"'
```
