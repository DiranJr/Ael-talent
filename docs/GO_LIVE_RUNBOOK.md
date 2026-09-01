# A&L Talent — Runbook de Go-Live

Ordem exata para publicar o A&L Talent em produção, a partir do estado **GO COM RESSALVAS** registrado em `docs/STAGING_GO_LIVE_REPORT.md`. Segue a mesma sequência já documentada em `docs/IMPLANTACAO.md`, consolidada aqui como checklist de execução único.

Pré-requisito: as pendências da seção 13 do relatório de staging (DNS, Let's Encrypt, e-mail real, firewall, systemd) são fechadas *durante* estes passos, não antes.

---

## 1. Backup pré-deploy

```bash
bash scripts/backup-production.sh
```

Confirmar que o arquivo gerado existe e tem tamanho não-trivial antes de prosseguir. Se este for o primeiro deploy (banco ainda vazio/inicial), este passo pode ser pulado — não há dado de produção para perder ainda.

## 2. Manutenção (se aplicável)

Se o sistema já estiver em uso, avisar os usuários (RH) com antecedência e considerar uma janela curta de manutenção. Em um primeiro deploy, não é necessário.

## 3. Aplicar as migrações

Nesta ordem exata:

```bash
mysql -u <usuario> -p cats < scripts/003_promote_super_admin.sql
mysql -u <usuario> -p cats < scripts/004_admin_governance.sql
mysql -u <usuario> -p cats < scripts/005_unique_candidate_email.sql
```

Verificar após cada uma:

```sql
SELECT user_id, user_name, access_level, is_active, credentials_changed_at FROM user ORDER BY access_level DESC;
SHOW INDEX FROM candidate WHERE Key_name = 'idx_candidate_email1_unique';
```

Confirmar que existe pelo menos uma conta com `access_level >= 900` (Super Administrador) — sem isso, ninguém terá acesso ao módulo de gestão de usuários após o deploy.

## 4. Deploy do backend

Seguir `docs/IMPLANTACAO.md` para provisionar o servidor (Node 20, dependências do sistema, diretórios de upload compartilhados com o OpenCATS).

Configurar `.env` de produção a partir de `.env.production.example`, com atenção especial a:

* `NODE_ENV=production` (obrigatório — o processo recusa iniciar sem isso)
* `SESSION_SECRET` e `ADMIN_SESSION_SECRET` gerados via `openssl rand -hex 32`, únicos para produção (nunca reaproveitar os de staging/homologação)
* `APP_URL` e `CORS_ORIGIN` apontando para o domínio público real, **incluindo a porta apenas se não for 80/443** (ver STG-001 no relatório de staging — evitar rodar atrás do proxy em porta não-padrão sem necessidade)
* `DB_*` apontando para o banco de produção
* `SMTP_*` (Brevo) com as credenciais de produção

Iniciar o processo sob um gerenciador real (não `node server/index.js` direto):

```bash
# Exemplo com PM2 (ou usar systemd conforme docs/IMPLANTACAO.md)
pm2 start server/index.js --name ael-talent-api --time
pm2 save
pm2 startup
```

## 5. Build e deploy do frontend

```bash
cd frontend
npm ci
npm run build
```

Publicar o conteúdo de `frontend/dist/` no diretório servido pelo Nginx (`/var/www/ael-talent/frontend/dist`, conforme `nginx/ael-talent.conf`).

## 6. Configurar Nginx + TLS real

```bash
sudo cp nginx/ael-talent.conf /etc/nginx/sites-available/ael-talent.conf
sudo sed -i 's/<DOMAIN>/carreiras.aelengenharia.com.br/g' /etc/nginx/sites-available/ael-talent.conf
sudo ln -s /etc/nginx/sites-available/ael-talent.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

sudo certbot --nginx -d carreiras.aelengenharia.com.br --non-interactive --agree-tos -m admin@aelengenharia.com.br
```

Após validar o certificado por 48h estável, descomentar o header HSTS em `nginx/ael-talent.conf` e recarregar o Nginx.

## 7. Restart dos serviços

```bash
pm2 restart ael-talent-api
sudo systemctl reload nginx
```

## 8. Health check

```bash
curl https://carreiras.aelengenharia.com.br/api/health
```

Confirmar `"status":"ok"` e `"db":"connected"`, sem nenhum campo sensível na resposta.

## 9. Smoke test

```bash
node scripts/smoke-production.js https://carreiras.aelengenharia.com.br
```

Complementar manualmente: login do RH, uma candidatura de teste (com dado sintético, nunca real), verificação de que o e-mail transacional chega numa caixa de teste real.

## 10. Validação de logs

Acompanhar os logs do backend (`pm2 logs ael-talent-api`) e do Nginx durante os primeiros minutos de uso real. Confirmar ausência de erros 500 e de qualquer segredo/senha em texto puro nos logs.

## 11. Liberação

Anunciar a liberação ao RH. Monitorar de perto nas primeiras horas.

## 12. Plano de rollback

**Se o deploy falhar antes da liberação** (health check ou smoke test falhando):

1. Reverter o frontend: restaurar o `dist/` da versão anterior (manter sempre o build anterior arquivado antes de sobrescrever).
2. Reverter o backend: `pm2 restart ael-talent-api` apontando para o commit/tag anterior (`git checkout <commit-anterior> && npm ci && pm2 restart ael-talent-api`).
3. **Migrações não são revertidas automaticamente.** As migrações `003`–`005` são aditivas (novas colunas/índices, não removem nem alteram dados existentes) — reverter o código para uma versão anterior é seguro mesmo com essas migrações já aplicadas, pois o código antigo simplesmente não usa as colunas novas.

**Se a falha for descoberta *depois* da liberação, com dados novos já criados** (candidatos, candidaturas):

* Não restaurar o backup pré-deploy cegamente — isso descartaria os dados criados após o deploy.
* Avaliar caso a caso: se o bug for isolado a uma funcionalidade específica, prefira um hotfix pontual em vez de rollback completo.
* Só restaurar o backup completo se houver corrupção de dados confirmada, e mesmo assim, primeiro exportar/preservar os registros criados após o deploy que ainda sejam válidos, quando possível.

## 13. Pós Go-Live

A partir da liberação, nenhuma funcionalidade nova entra antes de:

* confirmar estabilidade por alguns dias de uso real;
* fechar as pendências restantes do checklist (e-mail real já confirmado em produção, HSTS habilitado após 48h).

Qualquer evolução (incluindo os itens do `docs/BACKLOG.md`, como IA de triagem — **explicitamente fora de escopo até segunda ordem**) entra em uma sprint separada, após o go-live.
