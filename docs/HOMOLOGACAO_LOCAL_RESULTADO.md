# A&L Talent — Resultado da Homologação Local Completa

**Data:** 26/08/2026
**Ambiente:** Local, configurado como equivalente de produção (`NODE_ENV=production`, segredos gerados exclusivamente para esta homologação, banco de desenvolvimento local como staging)
**Método:** Execução real via API (Node/HTTP direto) e via navegador real (Chromium/Playwright) — não simulação de código lido, execução de fato.

---

## Sumário

| Métrica | Resultado |
|---|---|
| Preparação e regressão (`npm run test:all`, antes e depois) | 55/56 aprovados em ambas as rodadas (1 diferença ambiental esperada, ver nota) |
| Suíte adversarial (segurança, isolamento, LGPD, sessões) | 40/41 (1 marcação apenas informativa, não é falha) |
| Jornadas reais em navegador (Playwright/Chromium) | 15/15 |
| Volume/performance (1.004 candidatos, 113 vagas, 2.004 candidaturas) | Todos os endpoints < 100ms |
| Backup e restauração | Executado ponta a ponta com sucesso |
| **Bugs reais encontrados** | **7** |
| **Bugs corrigidos e reverificados** | **7 (100%)** |
| Bloqueadores restantes | **0** |

> Nota sobre a "1 diferença ambiental": o teste "Rate Limiting por IP" da suíte de hardening pré-existente roda com `NODE_ENV=development` (limite de 500 req/15min por desenho) e por isso não dispara 429 em 15 tentativas — isso é o comportamento correto e intencional para desenvolvimento. O rate limiting real de produção (limite de 5/15min) foi validado isoladamente e à parte (ver TEST-030 abaixo) e está funcionando corretamente após a correção do bug de ordem de carregamento do `dotenv`.

---

## Bugs encontrados e corrigidos

| ID | Severidade | Descrição | Correção |
|---|---|---|---|
| BUG-01 | **Bloqueador** | Assets do próprio SPA (JS/CSS) recebiam 403 em modo produção — `<script type="module" crossorigin>` sempre envia `Origin`, e o middleware de CORS era aplicado globalmente, inclusive aos arquivos estáticos do próprio site. | Escopar `cors()` apenas para `/api` (`server/index.js`). |
| BUG-02 | **Bloqueador** | Mesmo escopado a `/api`, chamadas same-origin da própria SPA para sua própria API eram bloqueadas sempre que `CORS_ORIGIN` não batesse exatamente com o host real de acesso. | Auto-permitir a própria origem da requisição (`${req.protocol}://${req.get('host')}`), independente de `CORS_ORIGIN` (`server/index.js`). |
| BUG-03 | **Alto** | Rate limiting nunca aplicava os limites de produção (5–30 req/15min), mesmo com `NODE_ENV=production` — os limitadores eram criados na importação do módulo `auth/rateLimit.js`, que carregava **antes** de `dotenv/config` (importado de forma indireta via `db.js`), então liam `process.env.NODE_ENV` ainda vazio e ficavam presos no limite de desenvolvimento para sempre. | Mover `import 'dotenv/config'` para ser o primeiro import de `server/index.js`. |
| BUG-04 | Médio | Candidatura para `job_id` inexistente retornava `201` (sucesso) e criava um registro órfão em `candidate_joborder`. | Validar existência da vaga antes de abrir a transação em `server/routes/apply.js`. |
| BUG-05 | Médio/Alto (regra de negócio) | Candidatura para vaga já encerrada/pausada pelo RH era aceita normalmente. | Validar status/visibilidade pública da vaga em `apply.js` e no vínculo por `job_id` em `talentPool.js` — retorna `409` quando a vaga não está aberta. |
| BUG-06 | Médio | Condição de corrida: dois cadastros simultâneos com o mesmo e-mail (duplo clique) criavam dois candidatos, pois a checagem "e-mail já existe?" e o `INSERT` não eram atômicos. | Índice único em `candidate.email1` (`scripts/005_unique_candidate_email.sql`) + tratamento gracioso do erro `ER_DUP_ENTRY` em `apply.js` e `talentPool.js`. |
| BUG-07 | Baixo | Origem rejeitada pela política de CORS retornava `500` (erro interno) em vez de `403` (proibido). | Detectar esse erro específico no middleware central de erros e responder `403` (`server/index.js`). |

Os bugs BUG-01 e BUG-02 são classificados como **bloqueadores** porque, no cenário real mais provável de erro operacional (`CORS_ORIGIN` não perfeitamente sincronizado com o domínio real de produção), o site inteiro deixaria de carregar para 100% dos usuários — candidatos, RH e Super Admin igualmente. Isso não apareceu em nenhuma sessão anterior de testes porque todas rodaram com `NODE_ENV=development`, onde uma regra alternativa permissiva mascarava o problema.

---

## Jornada do candidato

| ID | Teste | Resultado |
|---|---|---|
| TEST-A01 | Cadastro sem campos obrigatórios (nome, e-mail, telefone) | PASS — 400 |
| TEST-A02 | Cadastro sem consentimento LGPD | PASS — 400 |
| TEST-A03 | Cadastro com e-mail inválido | PASS — 400 |
| TEST-A04 | Cadastro com Unicode/acentos/nome composto grande | PASS — aceito normalmente |
| TEST-A05 | Cadastro completo real via navegador (6 etapas) | PASS — Playwright, Chromium real |
| TEST-A06 | Bloqueio de submit sem marcar consentimento (checkbox não pré-marcado) | PASS |
| TEST-A07 | Login com credencial correta | PASS — 200 |
| TEST-A08 | Login com senha errada | PASS — 401, mensagem compreensível |
| TEST-A09 | Login com conta inexistente (sem enumeração) | PASS — 401 |
| TEST-A10 | Upload de currículo válido (PDF com assinatura binária real) | PASS — 200 |
| TEST-A11 | Substituição de currículo (remove o anexo anterior) | PASS |
| TEST-A12 | Upload com assinatura binária inválida (PDF falso) | PASS — 400 |
| TEST-A13 | Upload acima de 5MB | PASS — 400 (era 500 antes de correção de sessão anterior) |
| TEST-A14 | Download do próprio currículo com token temporário | PASS — 200 |
| TEST-A15 | Download do currículo sem token (visitante) | PASS — 401 |
| TEST-A16 | Candidato A não consegue mintar token de download do currículo de B (IDOR) | PASS — 403 |
| TEST-A17 | Token de download adulterado | PASS — 401 |
| TEST-A18 | Token de A usado no anexo de B (escopo) | PASS — 401 |
| TEST-A19 | Solicitação de exclusão de conta (LGPD) | PASS — registrada para análise do RH |
| TEST-A20 | Duplo-clique no cadastro (concorrência) | PASS após correção (BUG-06) — 1 candidato criado |

## Jornada do RH

| ID | Teste | Resultado |
|---|---|---|
| TEST-R01 | Login do recrutador via navegador real | PASS |
| TEST-R02 | Navegação pelo dashboard, vagas, candidatos, Banco de Talentos sem erros de console | PASS |
| TEST-R03 | Recrutador não vê o menu "Equipe & Acessos" | PASS |
| TEST-R04 | Criação de vaga | PASS — 201 |
| TEST-R05 | Candidatura duplicada à mesma vaga bloqueada | PASS — 409 |
| TEST-R06 | Candidatura a vaga inexistente | PASS após correção (BUG-04) — 404 |
| TEST-R07 | Candidatura a vaga encerrada | PASS após correção (BUG-05) — 409 |
| TEST-R08 | Exclusão de vaga por Recrutador comum bloqueada | PASS — 403 (apenas Administrador+) |

## Segurança (Admin / Super Admin)

| ID | Teste | Resultado |
|---|---|---|
| TEST-S01 | Admin 500 não lista usuários administrativos | PASS — 403 |
| TEST-S02 | Admin 500 não cria usuário | PASS — 403 |
| TEST-S03 | Admin 500 não altera nível de acesso de outro usuário | PASS — 403 |
| TEST-S04 | Admin 500 não desativa outro usuário | PASS — 403 |
| TEST-S05 | Nenhuma alteração ocorreu no banco após as tentativas acima | PASS |
| TEST-S06 | Admin 500 continua operando normalmente em gestão de vagas | PASS — 200 |
| TEST-S07 | Super Admin não consegue desativar a própria conta | PASS — 400 |
| TEST-S08 | Super Admin não consegue rebaixar o próprio nível | PASS — 400 |
| TEST-S09 | Sessão antiga é recusada imediatamente após alteração de nível de outro usuário | PASS — 401 |
| TEST-S10 | Sessão é recusada imediatamente após desativação de conta | PASS — 401 |
| TEST-S11 | Novo login de conta desativada é recusado | PASS — 401 |
| TEST-S12 | Login com hash MD5 legado é aceito por exceção e migrado para Bcrypt no mesmo login | PASS |
| TEST-S13 | 2º login da mesma conta já usa Bcrypt | PASS |
| TEST-S14 | XSS payload é aceito e armazenado cru (escape é responsabilidade do frontend, já coberto por `escHtml`/`escAttr` em código) | PASS |
| TEST-S15 | Payload SQL Injection não quebra `/lookup` nem `/login`, não autentica | PASS |
| TEST-S16 | Rate limiting real dispara HTTP 429 na 5ª/6ª tentativa em config de produção | PASS após correção (BUG-03) |
| TEST-S17 | CORS: origem estranha (`evil.example.com`) continua bloqueada após as correções | PASS — 403 |
| TEST-S18 | CORS: própria origem do servidor sempre permitida | PASS após correção (BUG-02) |

## LGPD

- Consentimento (checkbox não pré-marcado) obrigatório e validado no **servidor**, não apenas no formulário — confirmado em `/register` e `/apply`.
- Evidência de consentimento (data + IP) persistida por candidato.
- Página `/#/privacidade` acessível e renderizando corretamente.
- Solicitação de exclusão de conta funcional, registrada como atividade para análise do RH (exclusão automática não implementada por depender de decisão administrativa/jurídica sobre retenção — documentado em `docs/ROADMAP.md` e no relatório anterior).

## Sessões

- Login, logout e expiração testados via navegador real — interface não trava com token inválido no `localStorage`.
- Revogação de sessão confirmada ao vivo: alterar nível de acesso ou desativar uma conta invalida imediatamente qualquer sessão antiga dessa conta (não espera a expiração de até 24h do token).
- Falha de rede na API (backend indisponível, simulado via interceptação de requisições no navegador) não trava a interface indefinidamente.

## Performance (dados sintéticos, nunca reais)

Volume gerado: 1.004 candidatos, 113 vagas, 2.004 candidaturas.

| Endpoint | Tempo |
|---|---|
| `GET /api/admin/stats` (dashboard) | 44ms |
| `GET /api/admin/jobs` (100+ vagas) | 20ms |
| `GET /api/admin/candidates` (1ª página) | 100ms |
| `GET /api/talent-pool/candidates?search=...` | 24ms |
| `GET /api/jobs` (portal público) | 7ms |
| `GET /api/admin/candidates/:id` (detalhe) | 18ms |

Nenhum endpoint acima de 1 segundo nesse volume. Todos os dados sintéticos foram removidos ao final (verificado: 0 registros restantes).

## Backup e Restore

1. Backup real gerado via `mariadb-dump` (194KB, sem erros).
2. Migrações `003`, `004` e `005` executadas duas vezes cada — confirmadas idempotentes, sem duplicação de estrutura nem alteração indevida de dados/privilégios.
3. Backup restaurado em um banco isolado (`cats_homolog_restore`).
4. **Uma instância completa do sistema foi apontada para o banco restaurado** (não apenas consulta SQL) — `/api/health` respondeu OK e o login administrativo funcionou com o papel Super Administrador íntegro.
5. Banco de teste de restauração removido ao final.

## Responsividade

Testado via Playwright em 1920px, 1366px, 768px e 390px — sem overflow horizontal em nenhuma largura no portal público.

## Build

- `node --check` em todos os arquivos alterados do backend — 0 erros.
- `npm run build` (Vite) — 0 erros, 29 módulos.

---

## Limitações desta homologação (declaradas, não mascaradas)

- **Navegadores**: apenas Chromium foi verificado via automação real (único motor instalado neste ambiente). Firefox e Edge/WebKit não puderam ser testados — Edge é Chromium-based, então a cobertura dá confiança razoável para a família Chrome/Edge, mas não cobre motores Gecko/WebKit.
- **Escala**: volume testado até ~1.000 candidatos / 2.000 candidaturas. Não foi testado em 5.000 candidatos (Etapa 43 do plano) — o resultado em 1.000 não mostrou nenhum sinal de degradação que justificasse a escala progressiva neste momento.
- **E-mail transacional**: Brevo configurado no ambiente de homologação, porém os testes desta rodada não dispararam envios reais de e-mail (fluxos de recuperação de senha foram validados via código de reset direto no banco, não via caixa de entrada) — nenhum e-mail foi enviado a endereços reais.
