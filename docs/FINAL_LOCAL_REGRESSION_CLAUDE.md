# A&L Talent — Claude Technical Regression Report

**Data:** 31/08/2026
**Escopo:** Gate final de regressão local — backend, segurança, banco de dados, autenticação, autorização e integridade. Não inclui frontend visual, staging real ou novas funcionalidades.

---

## Ambiente

* **Branch:** `main` (working tree local, sem commits pendentes desta fase)
* **Último commit:** `15cb676 feat(auth): bloquear cadastro duplicado de e-mail e candidaturas repetidas na mesma vaga`
* **Alterações não commitadas no início desta fase:** ~52 arquivos (acumulado das fases anteriores: auditoria de segurança, Production Readiness/LGPD, homologação local, staging) — nenhuma alteração de escopo nesta fase além da correção do script de teste descrita abaixo.
* Testado em dois modos: `NODE_ENV=development` (suítes automatizadas) e `NODE_ENV=production` com segredos fortes gerados exclusivamente para esta sessão (`openssl rand -hex 32`, nunca reaproveitados de fases anteriores).

## Testes automatizados

`npm run test:all` executado **duas vezes** nesta fase (início e fim, Etapas 2 e 23) — **100% APROVADO** nas duas rodadas, incluindo a suíte de hardening completa. Nenhum teste foi alterado para forçar PASS.

Adicionalmente, a suíte adversarial dedicada (`test_homologacao_adversarial.js`, 41 verificações) foi reexecutada contra o servidor em `NODE_ENV=production`: **40/41 PASS** — a única não-marcação como PASS direto é uma checagem deliberadamente informativa (comportamento de vaga encerrada, já corrigido em fase anterior e aqui apenas registrado como "observado: bloqueou corretamente").

**Correção necessária antes de rodar:** o script `test_homologacao_adversarial.js` continha uma função `ensureHomologationIdentities()` já escrita mas **nunca chamada** em `run()`, e duas referências a `user_id` fixos (`37`, `38`) que dependiam de os registros terem exatamente esses IDs — frágil e potencialmente incorreto se as identidades de teste fossem recriadas com outros IDs. Corrigido: a função passou a ser chamada no início de `run()`, e os IDs de `recrutador.homolog`/`admin500.homolog` passaram a ser resolvidos dinamicamente via consulta ao banco antes de cada uso.

## Build

```
npm run build   → 0 erros, 29 módulos
node --check    → 0 erros em todos os arquivos de server/
```

Executado no início e no final da fase, com o mesmo resultado.

## CORS

| Cenário | Esperado | Obtido |
|---|---|---|
| Same-origin (`Origin` = `APP_URL`) | 200 | 200 |
| Origem externa não autorizada (`https://evil.example`) | Rejeitado, sem 500 | 403 |
| Requisição com JSON malformado | Sem stack trace ao cliente | 400, mensagem genérica |

Nenhuma regressão nas correções de CORS das fases anteriores (escopo em `/api`, auto-allow de same-origin, status 403 em vez de 500).

## Rate Limit

Validado em `NODE_ENV=production`, sem cabeçalho de bypass:

| Endpoint | Limite configurado | Resultado |
|---|---|---|
| `POST /api/talent-pool/forgot-password` | 5/15min | `429` na 6ª tentativa |
| `POST /api/talent-pool/login` | 10/15min | `429` na 11ª tentativa |
| `POST /api/admin/login` | 10/15min | `429` na 11ª tentativa |

Confirmado explicitamente: enviar o cabeçalho `x-test-bypass: ael-test-suite` em produção **não** contorna o limite (`429` mesmo com o cabeçalho presente) — o bypass só funciona quando `NODE_ENV=test`, nunca em produção.

## Banco e Migrações

`003_promote_super_admin.sql`, `004_admin_governance.sql` e `005_unique_candidate_email.sql` reexecutadas duas vezes cada nesta fase — nenhuma alterou dados na segunda execução, todas reportaram corretamente "já existe, nada a fazer". Confirmado em banco:

* Super Admin (`access_level = 900`) presente e funcional.
* Colunas `is_active` e `credentials_changed_at` presentes na tabela `user`.
* Índice único `idx_candidate_email1_unique` presente em `candidate.email1`.

## Candidaturas

| Cenário | Esperado | Obtido |
|---|---|---|
| Cadastro concorrente (2 requisições simultâneas, mesmo e-mail) | 1 candidato criado | 1 candidato (respostas `200`/`409`) |
| Candidatura para `job_id=999999999` | Rejeitado, sem órfão em `candidate_joborder` | Rejeitado (não-500, não-201), sem órfão |
| Candidatura para vaga encerrada | `409` | `409` |
| Candidatura duplicada à mesma vaga | Bloqueada | `409` |

## Autorização

Matriz completa testada por ataque direto à API (não pelo frontend):

| Perfil | `/api/admin/users/*` | Vagas/candidatos | Observação |
|---|---|---|---|
| Visitante | Bloqueado | Bloqueado (rotas privadas) | — |
| Candidato | Bloqueado | Só o próprio perfil | IDOR testado e bloqueado (ver Currículos) |
| Recrutador 200 | Bloqueado (403) | Permitido | — |
| Admin 500 | **Bloqueado (403)** em listar/criar/alterar/desativar usuário | Permitido normalmente | Nenhuma alteração ocorreu no banco após as tentativas |
| Super Admin 900 | Permitido | Permitido | Não consegue desativar/rebaixar a própria conta (`400`) |

## Sessões

* **Mudança de nível:** sessão antiga do Admin A recusada com `401` imediatamente após o Super Admin alterar seu nível — sem esperar a expiração natural do token.
* **Desativação:** sessão ativa e login futuro de uma conta recém-desativada, ambos recusados com `401`.
* **MD5 → Bcrypt:** conta de teste criada com hash MD5 legado; primeiro login aceito por exceção e migrado para Bcrypt no mesmo request (confirmado no banco: prefixo do hash mudou de MD5 para `$2b$`); segundo login já usa Bcrypt. Suporte a MD5 mantido intencionalmente (não removido) enquanto contas legadas migrarem organicamente.
* **Primeiro acesso / account takeover:** `POST /set-password` sem token válido e sem `current_password` correta → `401` (não permite redefinir senha de terceiro). `POST /register` para e-mail já cadastrado, sem token do dono → `409` (não permite sequestrar conta via recadastro). `POST /reset-password` com token/código falso → `400`, mensagem genérica.

## Currículos

* Candidato A envia currículo; Candidato B tenta mintar token de download para o anexo de A → `403`.
* Token de download: 1º uso funciona (`200`); token adulterado → `401`; token de B usado no anexo de A (escopo cruzado) → `401`.
* Upload malicioso testado via assinatura binária (magic bytes), não apenas extensão:
  * Executável (`MZ...`) renomeado para `.pdf` → rejeitado (`400`, assinatura inválida).
  * Texto puro renomeado para `.pdf` → rejeitado (`400`, assinatura inválida).
  * Arquivo vazio → rejeitado (`400`).

## Segurança

* **XSS:** payload `<script>`/`<svg onload=...>` aceito e armazenado cru no cadastro (esperado — a sanitização é responsabilidade da renderização no frontend, já coberta por `escHtml`/`escAttr`, validado em fases anteriores via navegador real).
* **SQL Injection:** payloads não-destrutivos (`' OR '1'='1`) em `/lookup` e `/login` não quebram a aplicação nem alteram a lógica da consulta — `500` nunca ocorreu, autenticação nunca foi concedida indevidamente. Queries parametrizadas confirmadas.
* **Anti-enumeração:** `/forgot-password` e `/login` retornam exatamente a mesma mensagem e status para e-mail existente vs. inexistente; nenhum campo (`candidate_id`, nome, `has_password`) vaza a existência da conta. Tempo de resposta comparado entre os dois cenários (~55-60ms em ambos) — sem diferença perceptível que permita enumeração por tempo, confirmando que `dummyPasswordVerify()` está de fato equalizando o custo computacional.
* **Logs:** eventos `AUDIT:` presentes (login administrativo confirmado nos logs desta fase). Varredura por `password`, `SESSION_SECRET`, `ADMIN_SESSION_SECRET`, `Bearer <token completo>` nos logs desta sessão — nenhuma ocorrência.

## Performance

Medido com o volume atual de dados (sem regenerar massa sintética nesta fase — já medido exaustivamente na fase de homologação anterior com ~1.000 candidatos, todos os endpoints abaixo de 100ms): `/api/admin/stats` 21ms, `/api/admin/jobs` 9ms, `/api/jobs` (público) 4ms. Nenhum endpoint testado se aproximou de 1 segundo.

## Backup / Restart

Backup real gerado via `mariadb-dump` (225KB, sem erros). Backend reiniciado em seguida; health check, login administrativo, login de candidato e listagem de vagas públicas confirmados funcionando imediatamente após o restart.

---

## Bugs encontrados

| ID | Severidade | Problema | Correção | Reteste |
|---|---|---|---|---|
| REG-001 | Baixa (ferramenta de teste, não produto) | `test_homologacao_adversarial.js` continha uma função de auto-provisionamento de identidades (`ensureHomologationIdentities`) escrita mas nunca invocada, e referências a `user_id` fixos (`37`/`38`) frágeis a reexecução. | Chamada da função adicionada no início de `run()`; IDs resolvidos dinamicamente via consulta ao banco. | PASS — suíte completa reexecutada com 40/41 (a 1 restante é uma marcação informativa, não uma falha) |

Nenhum bug de produto (backend/segurança/banco) foi encontrado nesta fase — todas as correções das fases anteriores (CORS, rate limiting, candidaturas, concorrência, MD5, revogação de sessão, IDOR, uploads) permanecem funcionando sem regressão.

## Pendências

Nenhuma pendência de backend/segurança/banco nesta fase. As pendências já conhecidas e documentadas em fases anteriores (DNS público, Let's Encrypt real, entrega de e-mail em caixa real, firewall de VPS, processo de inicialização gerenciado) continuam registradas em `docs/STAGING_GO_LIVE_REPORT.md` e não são reavaliadas aqui por serem itens de infraestrutura, fora do escopo desta fase (backend/banco/segurança local).

## Parecer

# BACKEND PASS

Nenhuma falha crítica ou alta permanece em aberto. Todas as suítes automatizadas passaram (100%, duas rodadas). Build limpo (duas rodadas). CORS, rate limiting, matriz de autorização, revogação de sessão e integridade do banco passaram em todas as verificações executadas ao vivo contra o servidor rodando em `NODE_ENV=production` com segredos fortes locais. O único achado da fase foi um defeito na própria ferramenta de teste (não no produto), já corrigido e reverificado.
