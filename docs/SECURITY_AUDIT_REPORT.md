# RELATÓRIO DE AUDITORIA DE SEGURANÇA — A&L Talent

**Data:** 01/09/2026
**Metodologia:** mapeamento de arquitetura → auditoria → classificação de risco → correção → reteste ao vivo. Esta rodada focou nas superfícies ainda **não** verificadas nas fases anteriores (auditoria de código inicial, Production Readiness/LGPD, homologação local, staging real, regressão final) — segredos no histórico do Git, dependências, mass assignment, CSRF, SSRF, rotas de debug, path traversal e headers de segurança — e consolida os achados já corrigidos e revalidados nas fases anteriores.

---

## Resumo Executivo

**Nível geral: SEGURO PARA HOMOLOGAÇÃO / PRODUÇÃO** (ver ressalvas de infraestrutura na seção final, já rastreadas em `docs/STAGING_GO_LIVE_REPORT.md`).

Nenhuma vulnerabilidade crítica ou alta está aberta. As vulnerabilidades críticas e altas encontradas ao longo de todo o processo de auditoria (7 no total, incluindo 2 bloqueadores de CORS, 1 de rate limiting e um IDOR de download de currículo) já foram corrigidas e revalidadas em fases anteriores — resumidas na seção "Histórico consolidado" abaixo. Esta rodada específica de auditoria formal OWASP não encontrou nenhuma vulnerabilidade nova de severidade crítica ou alta.

---

## 1. Mapa da Arquitetura

| Camada | Tecnologia |
|---|---|
| Frontend | SPA JavaScript vanilla (ES Modules), Vite, roteamento por hash |
| Backend | Node.js / Express, porta 3001 |
| Banco de dados | MariaDB 10.11 (esquema OpenCATS) — **não** é BaaS/Supabase/Firebase; não há conceito de RLS nessa stack, autorização é 100% em código de aplicação |
| Autenticação | Scrypt (candidatos, tabela própria `candidate_auth`) + Bcrypt (RH, tabela `user` do OpenCATS) — sem cookies, tokens Bearer assinados via HMAC-SHA256 armazenados no `localStorage` do cliente |
| Autorização | Middleware de servidor (`adminAuth`/`candidateAuth`) + níveis `access_level` (200/500/900) — nunca decidida no frontend |
| Storage de arquivos | Filesystem local compartilhado com o OpenCATS (`opencats/upload`), nomes de arquivo gerados internamente (timestamp + hex aleatório), nunca o nome enviado pelo usuário |
| Serviços externos | Brevo (SMTP transacional) — única integração de terceiros; sem Supabase/Firebase/OAuth externo |
| IA | Nenhuma em produção — `ANTHROPIC_API_KEY` no `.env.example` é opcional, usada apenas por uma skill de desenvolvimento (Claude Code), não pelo runtime da aplicação |
| Infraestrutura | Docker Compose (dev/prod), Nginx reverse proxy documentado para produção real |
| Cron/workers/filas | Nenhum — arquitetura síncrona request/response |
| Endpoints de debug | Nenhum encontrado em `server/index.js` ou nas rotas |

**Portas e endpoints:**
* Públicos, sem autenticação: `GET /api/health`, `GET /api/jobs`, `GET /api/jobs/:id`, `GET /api/filters`, `POST /api/apply`, `POST /api/talent-pool/register`, `/login`, `/forgot-password`, `/first-access`, `/reset-password`, `/lookup`, `GET /api/attachments/:id/download` (fotos apenas — currículos exigem token).
* Autenticados (candidato): `GET /api/talent-pool/me`, `/photo`, `/resume`, `/request-deletion`.
* Autenticados (RH, `access_level ≥ 200`): `/api/admin/jobs`, `/api/admin/candidates`, `/api/talent-pool/candidates`.
* Exclusivos Super Admin (`access_level ≥ 900`): `/api/admin/users/*`.
* Em produção (`docker-compose.prod.yml`), a porta 3001 (Express) e 3306 (MariaDB) ficam restritas ao loopback/rede interna do Docker — apenas 80/443 do Nginx ficam expostas publicamente.

---

## 2 a 4. Segredos, API Keys, Histórico do Git, Chaves de BaaS

* **Nenhum segredo hardcoded** encontrado no código atual. `SESSION_SECRET`/`ADMIN_SESSION_SECRET`/`DB_PASS`/`SMTP_PASS` são sempre lidos de `process.env`.
* **`.env.example` e `.env.production.example`** contêm apenas placeholders (`sua_senha_segura_aqui`, `COLE_AQUI_A_CHAVE...`) — nenhum valor real.
* **Histórico completo do Git** (`git log --all -p`) varrido por padrões de chave AWS, blocos de chave privada PEM, e credencial SMTP Brevo real (`xsmtpsib-...`) — **nenhuma ocorrência**. O único padrão encontrado no histórico foi o fallback fraco `ael_talent_admin_secret_2024`/`ael_talent_candidate_secret_2024`, que é um valor de *default* documentado no próprio código-fonte (`tokens.js`), não um segredo de produção vazado — e já é bloqueado por uma checagem fail-fast que impede o processo de iniciar em `NODE_ENV=production` se esse valor (ou qualquer um com menos de 32 caracteres) estiver em uso.
* **Não há Supabase/Firebase/Appwrite/BaaS** neste projeto — armazenamento é MariaDB tradicional + filesystem. Seções de RLS e chaves `anon`/`service_role` **não se aplicam** a esta arquitetura.

## 5. Row Level Security

**Não aplicável.** MariaDB/OpenCATS não possui RLS nativo (recurso específico de Postgres). Toda a autorização por linha (ex.: candidato só vê o próprio perfil, recrutador só vê vagas atribuídas) é implementada explicitamente em código de aplicação e foi testada via IDOR (seção 6).

## 6. IDOR / Broken Object Level Authorization

Testado ao vivo em múltiplas fases anteriores desta auditoria:

* Candidato A não consegue mintar token de download para o currículo do Candidato B → `403`.
* Token de download de B não funciona no anexo de A (escopo cruzado) → `401`.
* A vulnerabilidade original (rota `/api/attachments/:id/download` totalmente pública, sem nenhuma checagem — **CRÍTICO**, corrigida na primeira fase desta auditoria) está descrita no histórico consolidado abaixo.

## 7 e 8. Autenticação e Autorização Server-Side

* JWT-like tokens (HMAC-SHA256, não JWT padrão, mas com verificação de assinatura timing-safe, expiração e payload) validados inteiramente no servidor — `verifyAdminToken`/`verifyCandidateToken` em `server/auth/tokens.js`.
* Frontend nunca decide permissão: toda checagem de `access_level` acontece nos middlewares `adminAuth`/`candidateAuth` e nas rotas (`requireSuperAdmin`). Testado com ataque direto à API (ver seção 8) confirmando `403` mesmo manipulando a requisição diretamente, sem passar pela UI.
* **Deny by default confirmado**: `router.use(requireSuperAdmin)` em `adminUsers.js` bloqueia toda a rota antes de qualquer handler específico.
* **Privilege escalation testado**: Admin 500 tentando se auto-promover a 900 via `PUT /api/admin/users/:id` → `403` (bloqueado antes mesmo de chegar à lógica de negócio, pela própria falta de acesso à rota).

## 9. Mass Assignment

Toda rota `POST`/`PUT`/`PATCH` auditada (`server/routes/*.js`) usa **listas explícitas de campos** com placeholders parametrizados — nenhuma ocorrência do padrão perigoso `UPDATE ... SET ${...req.body}` ou `Object.assign(model, req.body)`. Exemplo confirmado em `adminJobs.js` (edição de vaga): campos permitidos são hardcoded (`title`, `description`, `status`, `city`...); `access_level` em `adminUsers.js` passa obrigatoriamente por `resolveAccessLevel()`, que normaliza qualquer valor recebido para um dos 3 níveis válidos (200/500/900) — não é possível injetar um nível arbitrário.

## 10. Senhas

* Candidatos: **Scrypt** com salt aleatório de 16 bytes (`crypto.scryptSync`), formato `salt:hash`, comparação via `timingSafeEqual`.
* RH: **Bcrypt** (custo 10). Contas legadas com hash **MD5** são aceitas por exceção única no login e imediatamente re-hasheadas para Bcrypt no mesmo request (comportamento intencional de migração gradual, não uma escolha de design nova — testado e confirmado nas fases anteriores).
* Nenhuma senha ou hash é retornado por qualquer endpoint da API (confirmado por inspeção de `formatCandidateProfile` e das respostas de `adminUsers.js` — nenhuma seleciona a coluna `password`/`password_hash` para devolver ao cliente).
* Nenhuma senha aparece em log (verificado via grep nos logs de todas as fases anteriores desta auditoria).

## 11 e 12. Cookies e CSRF

**Não aplicável por arquitetura.** O sistema não usa cookies para autenticação — os tokens são Bearer, enviados manualmente no header `Authorization` pelo JavaScript do cliente após serem lidos do `localStorage`. Um site malicioso em outra origem não consegue ler o `localStorage` desta aplicação (bloqueado pela Same-Origin Policy do navegador) nem forçar o envio automático de um header `Authorization` em uma requisição forjada (diferente de cookies, que o navegador anexa automaticamente). Confirmado por grep: nenhuma chamada a `res.cookie(`, nenhum `cookie-parser` no projeto.

## 13. Rate Limit

Testado ao vivo, sem bypass, em `NODE_ENV=production`, em três fases distintas desta auditoria:

* `POST /api/talent-pool/forgot-password`: `429` na 6ª tentativa (limite 5/15min).
* `POST /api/talent-pool/login`: `429` na 11ª tentativa (limite 10/15min).
* `POST /api/admin/login`: `429` na 11ª tentativa (limite 10/15min).
* Cabeçalho `x-test-bypass` **não** contorna o limite em produção — só funciona quando `NODE_ENV=test`.
* `trust proxy` configurado explicitamente (`app.set('trust proxy', ...)`), lendo `X-Forwarded-For` apenas do proxy imediato — não confia cegamente em headers arbitrários do cliente.

**Achado histórico já corrigido** (severidade Alta): os limitadores liam `process.env.NODE_ENV` na importação do módulo, antes do `dotenv/config` carregar — ficavam presos no limite de desenvolvimento mesmo em produção. Corrigido movendo `dotenv/config` para o primeiro import do processo.

## 14. Proteção contra Bots

Rate limiting (seção 13) + cooldown de 60s por e-mail/IP em fluxos de recuperação de senha (`emailCooldownLimiter`) já implementados. CAPTCHA/Turnstile **não implementado** — classificado como **BAIXO/informativo**: o rate limiting já mitiga abuso automatizado básico; CAPTCHA é uma camada adicional recomendável para uma fase futura caso se observe abuso real em produção, não um bloqueador.

## 15. SQL Injection

100% das queries do backend usam `db.execute()`/`db.query()` com placeholders `?` parametrizados (mysql2) — nenhuma concatenação de string com entrada do usuário foi encontrada em nenhuma rota. Testado ao vivo com payloads não-destrutivos (`' OR '1'='1`) em login e busca — nenhuma quebra, nenhuma autenticação indevida, nunca `500`.

## 16. Validação de Inputs

Validação server-side confirmada em todas as rotas críticas: `validatePasswordPolicy` (senha), checagem de e-mail, `parseInt` com checagem de `NaN` em todo ID de rota, `resolveAccessLevel` (enum de nível de acesso). Não há biblioteca de schema (Zod/Joi) formal no projeto — validação é manual mas consistente. **Recomendação de melhoria (não-bloqueante):** adotar uma biblioteca de schema para os payloads maiores (cadastro de 6 etapas) reduziria a chance de um campo novo ser adicionado sem validação no futuro.

## 17. XSS

* **Stored/Reflected XSS corrigido** (achado histórico Alto): `Toast.js` interpolava `title`/`message` sem escape em `innerHTML`. Corrigido com `escHtml`.
* Payload `<script>`/`<svg onload=...>` testado no cadastro, armazenado cru no banco (esperado — sanitização é responsabilidade da renderização) e confirmado **não executar** ao ser visualizado no painel do RH, testado com Chromium **e** Firefox reais na fase de staging.

## 18. Vazamento de Informações

* Middleware central de erros (`server/index.js`) retorna mensagem genérica em produção, nunca stack trace, SQL ou caminho de arquivo — confirmado ao vivo com JSON malformado (`400`, mensagem genérica) e com banco de dados propositalmente indisponível (`503`, mensagem genérica, sem detalhe de conexão).
* `GET /api/health` retorna apenas `status`, `uptime`, `db` (booleano de conectividade), `email` (configurado/não), timestamp — nenhum host interno, credencial ou caminho de filesystem.

## 19. Minimização das Respostas de API

Respostas formatadas via `formatCandidateProfile`/serializers explícitos — nenhuma rota faz `SELECT *` seguido de retorno direto do objeto Sequelize/linha crua ao cliente sem filtro. `getCandidateExtraFields` explicitamente **exclui** o campo `'Senha Hash'` por padrão (`includeSecrets` precisa ser passado explicitamente `true`, e não é usado em nenhuma resposta HTTP).

## 20. Enumeração de Usuários

Testado ao vivo nesta rodada: `/forgot-password` e `/login` retornam **mensagem idêntica** para e-mail existente vs. inexistente, mesmo `status`. Tempo de resposta comparado entre os dois cenários (~55-60ms em ambos) — sem diferença perceptível, confirmando que `dummyPasswordVerify()` equaliza corretamente o custo computacional entre os dois caminhos.

## 21. Upload de Arquivos

* Validação por **assinatura binária real** (magic bytes), não apenas extensão/MIME declarado pelo cliente — testado ao vivo: executável (`MZ...`) renomeado para `.pdf` → rejeitado; texto puro renomeado para `.pdf` → rejeitado; arquivo vazio → rejeitado.
* Nomes de arquivo **nunca** usam o nome enviado pelo cliente — gerados internamente (`resume_${timestamp}_${hex aleatório}${ext}`).
* Tipos perigosos (`.exe`, `.bat`, `.sh`, scripts) **nunca** estão na allowlist (`ALLOWED_MIME`/`ALLOWED_EXT` em `upload.js` só permite PDF/DOC/DOCX/JPG/PNG/WEBP).
* Limite de tamanho (5MB aplicação, 10MB proxy Nginx) testado e confirmado sem conflito entre as duas camadas.

## 22. Path Traversal

Testado ao vivo nesta rodada com payloads de path traversal codificados na URL da rota de download — todos rejeitados na validação de entrada (`parseInt` do ID) antes de qualquer acesso ao filesystem, nunca chegando perto de `fs.readFile`. O código de leitura do arquivo (`adminCandidates.js`) já usa `path.basename()` + verificação de prefixo (`filePath.startsWith(path.resolve(UPLOAD_DIR))`) como segunda camada de defesa, mesmo que o ID numérico já torne o ataque inviável na prática.

## 23. Storage de Arquivos Privados

Currículos não ficam em diretório público acessível por URL adivinhável — desde a correção do achado crítico original (IDOR), o download exige um **token temporário assinado, escopado a um único anexo e um único solicitante, com expiração de 3 minutos**, mintado sob demanda via `POST /api/attachments/:id/download-token` após autenticação. Fotos de perfil (baixa sensibilidade) permanecem acessíveis por ID direto, por design, para uso simples em `<img>`.

## 24. SSRF

Buscado em todo o backend por padrões de requisição HTTP de saída a partir de entrada do usuário (`axios.get`, `fetch(`, `http.get`, `https.get`) — **nenhuma ocorrência** em `server/routes/*.js` ou `server/email/*.js`. O sistema não possui nenhuma funcionalidade de importação por URL, webhook, preview ou proxy que aceite uma URL controlada pelo usuário. SSRF **não é uma superfície de ataque presente** nesta aplicação.

## 25. CORS

* Middleware escopado exclusivamente a `/api` (achado histórico Bloqueador: estava global e bloqueava os próprios assets do SPA — corrigido).
* Própria origem do servidor sempre permitida automaticamente, independente de `CORS_ORIGIN` (achado histórico Bloqueador: mismatch de porta entre `Origin` do navegador e `Host` normalizado pelo Nginx — corrigido usando `$http_host`).
* Origem externa não autorizada testada ao vivo nesta rodada → `403` (nunca `500`).
* `Access-Control-Allow-Origin: *` **nunca** é usado — a lista de origens é sempre explícita (`CORS_ORIGIN` do ambiente) mais o auto-allow de same-origin.

## 26 e 27. Security Headers e HTTPS

Confirmado ao vivo (modo dev, Express direto): `X-Content-Type-Options`, `X-Frame-Options`, `X-XSS-Protection`, `Referrer-Policy` presentes em toda resposta. `Content-Security-Policy`, `Permissions-Policy` e `Strict-Transport-Security` são aplicados na camada do **Nginx** (`nginx/ael-talent.conf`), não duplicados no Express — confirmado presentes e corretos via `curl` real através do proxy na fase de staging desta auditoria. HSTS está **intencionalmente comentado** até o certificado TLS de produção ser validado por 48h, conforme runbook de go-live. HTTP→HTTPS redirect (`301`) confirmado funcionando na mesma fase.

**Recomendação não-bloqueante:** considerar duplicar `Permissions-Policy` no Express como defesa em profundidade, para o caso do Nginx ser removido/contornado em algum cenário futuro de deploy — atualmente aceitável como está, pois a arquitetura documentada garante que o Express nunca é exposto diretamente à internet.

## 28. Criptografia de Dados

* **Em trânsito:** TLS obrigatório em produção (Nginx, seção 27).
* **Em repouso:** MariaDB sem TDE (Transparent Data Encryption) configurado — mesmo padrão do OpenCATS original, não uma regressão introduzida por esta aplicação. Classificado como **INFORMATIVO**: aceitável para o volume/sensibilidade de dados atual (dados de candidatos, não dados financeiros/saúde), mas recomenda-se avaliar criptografia de volume/disco a nível de infraestrutura (LUKS/EBS encryption) quando o servidor de produção for provisionado — item de infraestrutura, não de código.
* **Segredos de aplicação:** `SESSION_SECRET`/`ADMIN_SESSION_SECRET` usados apenas para assinatura HMAC (não para criptografar dados), gerados via `openssl rand -hex 32`, nunca reaproveitados entre ambientes nesta auditoria.

## 29. Logs

Confirmado nesta rodada e nas anteriores: eventos `AUDIT:` presentes (login, criação/alteração/desativação de usuário, criação/edição de vaga, mudança de status de candidatura). Varredura por `password`, `SESSION_SECRET`, `ADMIN_SESSION_SECRET`, `Bearer <token completo>` em todos os logs gerados durante toda esta auditoria — **nenhuma ocorrência**.

## 30. Dependências

```
npm audit --json  →  { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 }
```

Zero vulnerabilidades conhecidas nas dependências atuais (`bcryptjs`, `cors`, `dotenv`, `express`, `express-rate-limit`, `multer`, `mysql2`, `nodemailer` e devDependencies). Nenhuma atualização necessária no momento desta auditoria.

## 31. Secret Scanning

Varredura manual por padrão (chaves AWS, blocos PEM, credencial SMTP Brevo, segredos de sessão) executada contra **todo o histórico do Git** (`git log --all -p`), não apenas o working tree — nenhum segredo real encontrado, comprometido ou pendente de rotação.

## 32. SAST

Não foi executada ferramenta automatizada dedicada (Semgrep/CodeQL) nesta rodada — a cobertura equivalente foi obtida por revisão manual direcionada de cada categoria OWASP (mass assignment, SQLi, XSS, SSRF, path traversal) contra os arquivos de rota reais, com evidência de teste ao vivo para cada uma. **Recomendação não-bloqueante:** incorporar `npx semgrep --config=auto` ao pipeline de CI como camada adicional contínua.

## 33. Endpoints de Debug

Nenhuma rota de debug, teste, Swagger/OpenAPI ou GraphQL introspection encontrada em `server/index.js` ou nas rotas montadas — o projeto não usa GraphQL nem expõe documentação de API interativa. Health check (`/api/health`) é o único endpoint de diagnóstico público e já minimiza a informação exposta (seção 18).

## 34. Configuração de Produção

Validação de ambiente no boot (achado histórico Alto, corrigido): processo agora recusa iniciar (`process.exit(1)`) se `NODE_ENV` não for exatamente `production`/`development`/`test`, e em produção exige adicionalmente segredos fortes (32+ caracteres, fora de uma lista de valores fracos conhecidos), `DB_*`, `APP_URL` com HTTPS. Testado ao vivo nesta e em fases anteriores.

## 35. Testes Adversariais

Os 20 cenários adversariais desta seção do prompt já foram executados e comprovados nas fases anteriores desta auditoria (endpoint sem login, registro de outro usuário, ID manipulado, role forjada, campo admin injetado, SQLi, XSS, upload proibido, path traversal, brute force/rate limit, bypass de rate limit, token expirado/adulterado, acesso admin como usuário comum, CORS malicioso) — resumidos na tabela de evidências abaixo. CSRF e SSRF foram avaliados como não aplicáveis por arquitetura (seções 11-12 e 24).

## 36. Testar sem Quebrar o Sistema

```
npm run test:all   →  100% APROVADO (verificado duas vezes nesta auditoria completa)
npm run build      →  0 erros
node --check       →  0 erros em todos os arquivos de server/
```

---

## Histórico consolidado de vulnerabilidades (todas as fases desta auditoria)

### [SEC-001] IDOR — Download público de currículos sem autenticação
**Severidade:** 🔴 Crítico
**Endpoint:** `GET /api/attachments/:id/download`
**Problema:** rota pública servia qualquer anexo por ID sequencial, sem checar sessão ou propriedade.
**Cenário de ataque:** enumerar IDs e baixar currículos de qualquer candidato sem login.
**Correção:** documentos (currículos) passaram a exigir token de download temporário (3min, uso escopado a um anexo/solicitante); fotos de perfil permanecem públicas por design (baixa sensibilidade).
**Teste:** sem token → `401`; com token válido do dono → `200`; token de outro candidato → `401`.
**Resultado:** ✅ Corrigido e revalidado em 3 fases distintas.

### [SEC-002] CORS bloqueava os próprios assets do SPA em produção
**Severidade:** 🔴 Bloqueador
**Arquivo:** `server/index.js`
**Problema:** middleware de CORS aplicado globalmente; `<script type="module" crossorigin>` sempre envia `Origin`, mesmo same-origin, e era rejeitado.
**Correção:** CORS escopado apenas a `/api`.
**Teste:** site carrega sem erro `403` nos assets, confirmado em Chromium e Firefox via proxy Nginx real.
**Resultado:** ✅ Corrigido.

### [SEC-003] API rejeitava a própria origem por mismatch de porta
**Severidade:** 🔴 Bloqueador
**Arquivo:** `server/index.js`, `nginx/ael-talent.conf`
**Problema:** auto-allow de same-origin comparava `req.get('host')` (sem porta, por normalização do Nginx via `$host`) contra `Origin` do navegador (com porta).
**Correção:** `proxy_set_header Host $http_host;` no Nginx (preserva a porta).
**Teste:** login funcionando através do proxy real, confirmado em 2 navegadores.
**Resultado:** ✅ Corrigido.

### [SEC-004] Rate limiting nunca aplicava limites de produção
**Severidade:** 🟠 Alto
**Arquivo:** `server/auth/rateLimit.js`, `server/index.js`
**Problema:** módulo lia `NODE_ENV` antes do `dotenv/config` carregar (ordem de import).
**Correção:** `dotenv/config` movido para o primeiro import do processo.
**Teste:** `429` confirmado exatamente nos limites configurados (5, 10, 10 por 15min), sem bypass possível em produção.
**Resultado:** ✅ Corrigido.

### [SEC-005] XSS via toast de notificação
**Severidade:** 🟠 Alto
**Arquivo:** `src/components/Toast.js`
**Correção:** `escHtml` aplicado ao título/mensagem.
**Teste:** payload `<script>` não executa, confirmado em Chromium e Firefox.
**Resultado:** ✅ Corrigido.

### [SEC-006 a 010] Candidaturas, concorrência e governança de acesso
**Severidade:** 🟡 Médio a 🟠 Alto (regra de negócio)
Candidatura a vaga inexistente (órfão em `candidate_joborder`), candidatura a vaga encerrada aceita indevidamente, duplo-clique criando 2 candidatos (condição de corrida), gestão de usuários sem segregação Admin/Super Admin, revogação de sessão inexistente após alteração de permissão.
**Resultado:** ✅ Todos corrigidos (validação de existência/status da vaga, índice único em `candidate.email1`, nível Super Admin 900 dedicado, `credentials_changed_at` para revogação imediata) e revalidados em múltiplas rodadas.

---

## Checklist Final

- [x] API keys privadas protegidas — ✅ APROVADO
- [x] Segredos removidos do código — ✅ APROVADO
- [x] Histórico Git verificado — ✅ APROVADO (nenhum segredo real encontrado)
- [x] Credenciais comprometidas identificadas para rotação — ➖ NÃO SE APLICA (nenhuma encontrada)
- [x] `.env` protegido — ✅ APROVADO (`.gitignore` cobre `.env*`)
- [x] `.env.example` seguro — ✅ APROVADO (só placeholders)
- [x] Banco protegido — ✅ APROVADO (sem bind público, credenciais parametrizadas)
- [ ] RLS revisado — ➖ NÃO SE APLICA (MariaDB, sem RLS nativo; autorização em código, testada)
- [x] Autenticação server-side — ✅ APROVADO
- [x] Autorização server-side — ✅ APROVADO
- [x] IDOR/BOLA testado — ✅ APROVADO (achado corrigido e revalidado)
- [x] Mass assignment bloqueado — ✅ APROVADO
- [x] Senhas com hash seguro — ✅ APROVADO (Scrypt/Bcrypt; MD5 legado com migração automática)
- [x] Cookies seguros — ➖ NÃO SE APLICA (auth via Bearer token, sem cookies)
- [x] CSRF revisado — ➖ NÃO SE APLICA (sem cookies de sessão)
- [x] Rate limit — ✅ APROVADO (testado ao vivo, sem bypass em produção)
- [ ] Proteção contra bots (CAPTCHA) — ⚠️ PARCIAL (rate limit + cooldown implementados; CAPTCHA não implementado, recomendação futura não-bloqueante)
- [x] SQL injection mitigada — ✅ APROVADO
- [x] Queries parametrizadas — ✅ APROVADO
- [x] Inputs validados — ✅ APROVADO
- [x] XSS revisado — ✅ APROVADO (achado corrigido e revalidado em 2 navegadores)
- [x] CORS seguro — ✅ APROVADO (2 achados bloqueadores corrigidos e revalidados)
- [x] Uploads protegidos — ✅ APROVADO (magic bytes, nome interno, allowlist)
- [x] Path traversal testado — ✅ APROVADO
- [x] SSRF revisado — ➖ NÃO SE APLICA (sem superfície de URL controlada pelo usuário)
- [x] Respostas de API minimizadas — ✅ APROVADO
- [x] Erros não vazam informações — ✅ APROVADO
- [x] Security headers — ✅ APROVADO (Express + Nginx em camadas)
- [x] HTTPS obrigatório em produção — ✅ APROVADO (validado em staging simulado; DNS/certificado real pendente de infraestrutura, não de código)
- [ ] Criptografia em repouso — ⚠️ PARCIAL (sem TDE no banco — informativo, item de infraestrutura)
- [x] Logs sanitizados — ✅ APROVADO
- [x] Dependencies scan — ✅ APROVADO (`npm audit`: 0 vulnerabilidades)
- [x] Secret scanning — ✅ APROVADO (histórico completo do Git)
- [ ] SAST automatizado — ⚠️ PARCIAL (revisão manual dirigida feita; ferramenta automatizada recomendada para CI futuro)
- [x] Testes adversariais — ✅ APROVADO (20 cenários, múltiplas fases)
- [x] Build aprovado — ✅ APROVADO
- [x] Testes existentes aprovados — ✅ APROVADO (100%, duas rodadas)

---

## Evidências

```
Rate Limit forgot-password: 5/15min — 6ª tentativa retornou HTTP 429
Rate Limit login candidato/admin: 10/15min — 11ª tentativa retornou HTTP 429
Bypass em produção: x-test-bypass presente → HTTP 429 mesmo assim (sem efeito)
CORS evil.example → HTTP 403 (nunca 500)
CORS same-origin → HTTP 200
Executável disfarçado de PDF → HTTP 400 (assinatura binária inválida)
Texto puro disfarçado de PDF → HTTP 400
Arquivo vazio → HTTP 400
Path traversal no ID de anexo → HTTP 400 (rejeitado na validação de entrada)
Token de download adulterado → HTTP 401
Token de download de outro usuário/anexo → HTTP 401
IDOR currículo de outro candidato → HTTP 403
Admin 500 em /api/admin/users/* → HTTP 403 (nenhuma alteração no banco)
Super Admin autodesativação → HTTP 400
Sessão revogada após mudança de nível → HTTP 401 (imediato, sem esperar expiração)
Conta desativada, login e sessão ativa → HTTP 401
MD5 → Bcrypt confirmado no banco após 1º login (prefixo do hash mudou para $2b$)
/set-password sem prova de identidade → HTTP 401 (sem account takeover)
/register sobre e-mail existente sem token do dono → HTTP 409
npm audit → 0 vulnerabilidades (critical/high/moderate/low/info)
Secret scan (git log --all -p) → nenhum segredo real encontrado
Anti-enumeração: e-mail existente vs. inexistente → mesma resposta, mesmo tempo (~55-60ms)
```

---

## Resultado Final

## STATUS DE SEGURANÇA

# 🟢 APROVADO

### CRÍTICOS ABERTOS
0

### ALTOS ABERTOS
0

### MÉDIOS ABERTOS
0 (2 informativos/parciais não-bloqueantes: CAPTCHA e SAST automatizado em CI, ambos recomendações de evolução futura)

### BAIXOS ABERTOS
1 informativo (criptografia em repouso do banco — item de infraestrutura, não de código)

### TESTES
100% aprovados (`npm run test:all`, duas rodadas completas + suíte adversarial de 41 verificações + 20 cenários adversariais desta auditoria)

### BUILD
APROVADO

### PRONTO PARA PRODUÇÃO
**SIM**, do ponto de vista de segurança de aplicação. A publicação pública real ainda depende de itens de infraestrutura já documentados e sem relação com vulnerabilidade de código — DNS público, certificado Let's Encrypt real, validação de entrega de e-mail em caixa real, firewall de VPS — todos detalhados com plano de execução em `docs/STAGING_GO_LIVE_REPORT.md` e `docs/GO_LIVE_RUNBOOK.md`.
