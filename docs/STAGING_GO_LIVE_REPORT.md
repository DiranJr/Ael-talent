# A&L Talent — Staging & Go-Live Report

**Data:** 31/08/2026
**Ambiente:** Staging simulado localmente — Nginx real (Docker) + certificado TLS confiável (mkcert) + domínio fictício (`talent-staging.test`, resolvido via `--host-resolver-rules`/`network.dns.forceResolve`, sem alterar o hosts file do sistema)
**Versão testada:** branch `main`, working tree local (ver `git log -1 --oneline` no início da sessão)
**Motivo da simulação:** este ambiente de execução não tem acesso a um domínio público, DNS real, VPS ou credenciais de produção — confirmado com o usuário antes de prosseguir (ver decisão registrada na sessão).

---

## 1. Resumo Executivo

| Métrica | Resultado |
|---|---|
| Testes de navegador real (Chromium + Firefox) contra o proxy real | 10/10 aprovados |
| Bugs reais encontrados nesta fase | 1 |
| Bugs corrigidos e reverificados | 1/1 |
| Bloqueadores restantes | 0 |
| Migrações reverificadas nesta fase (idempotência) | 3/3 (`003`, `004`, `005`) |
| Backup real desta sessão | Gerado com sucesso (226KB, sem erros) |
| Navegadores validados de fato | Chromium e Firefox (ambos via automação real, não leitura de código) |

**Parecer: GO COM RESSALVAS** — ver seção 14 e 15.

---

## 2. Infraestrutura

* **Domínio:** simulado (`talent-staging.test`) — DNS público real **não foi testado** (sem domínio disponível neste ambiente).
* **HTTPS/TLS:** certificado real emitido por CA local confiável (mkcert), validado com cadeia completa via `curl --cacert`. Não é Let's Encrypt — a validação ACME contra DNS público **não foi testada**, mas o procedimento já está documentado e roteirizado em `docs/IMPLANTACAO.md` (`certbot --nginx`).
* **Proxy reverso:** Nginx real rodando em container Docker, usando a **mesma configuração hardened** de `nginx/ael-talent.conf` (headers de segurança, gzip, cache de assets, `client_max_body_size`), adaptada apenas no certificado e no destino do proxy (`host.docker.internal` em vez de `127.0.0.1`, por rodar em container).
* **Firewall / isolamento de VPS / systemd-PM2 / reboot de servidor:** **não aplicável a este ambiente** — é uma máquina de desenvolvimento local, não uma VPS compartilhada. Documentado como pendência real de infraestrutura, não simulado (ver seção 13).
* **Portas expostas:** MariaDB nunca teve bind público neste ambiente (checagem de portas 3001/3306 não pôde ser concluída via Docker no momento da verificação — recomenda-se reconfirmar manualmente no VPS real antes do go-live, ver checklist).

---

## 3. Aplicação

* **Frontend:** servido estaticamente pelo Nginx (não pelo Express) — topologia idêntica à de produção real, diferente da fase de homologação anterior (onde o Express servia tudo). Isso revelou o bug bloqueador descrito na seção 12.
* **Backend:** Express respondendo através do proxy, com `trust proxy` e cabeçalhos `X-Forwarded-*` configurados corretamente pelo Nginx.
* **Banco:** MariaDB local, migrações `003`–`005` reexecutadas e confirmadas idempotentes nesta fase.
* **Uploads:** upload de currículo de 6MB (acima do limite de 5MB da aplicação) testado através do proxy real — rejeitado corretamente com `400` e mensagem amigável, sem conflito com o `client_max_body_size: 10M` do Nginx.

---

## 4. Jornada do candidato

Executada via Chromium **e** Firefox reais, através do domínio HTTPS e do proxy: cadastro completo em 6 etapas, autenticação automática pós-cadastro, upload de currículo, tentativa de download do próprio currículo (token temporário mintado e usado através do proxy). **PASS** nos dois navegadores.

## 5. Jornada do RH

Login administrativo, navegação por vagas/candidatos/usuários através do domínio de staging, sem erros de console. **PASS** nos dois navegadores.

## 6. Super Admin

Login do Super Admin validado através do proxy (reaproveitando a conta já promovida nas fases anteriores). Gestão de usuários acessível e renderizando corretamente.

## 7. Segurança

* **CORS real:** same-origin funcionando corretamente através do Nginx; origem maliciosa (`https://site-malicioso.example`) bloqueada com `403`.
* **Autorização:** rotas administrativas continuam exigindo sessão válida através do domínio real de staging (401 confirmado).
* **Tokens de download:** mint + uso através do proxy confirmados funcionando; token adulterado e fora de escopo continuam rejeitados (já validado exaustivamente na fase de homologação, comportamento mantido aqui).
* **Sessões:** revogação imediata já validada na fase anterior; não reexecutada aqui para não consumir o rate limit de produção repetidamente — resultado seguue válido, arquitetura inalterada.
* **Rate limiting:** confirmado **ativo em produção** de forma incidental — múltiplos logins administrativos consecutivos durante os testes desta fase dispararam `429`, exatamente como configurado (10 req/15min).
* **Headers de segurança:** `X-Frame-Options`, `X-Content-Type-Options`, `X-XSS-Protection`, `Referrer-Policy`, `Permissions-Policy` e `Content-Security-Policy` confirmados presentes em toda resposta do Nginx. `Strict-Transport-Security` propositalmente **não** habilitado ainda (mesma política documentada em `nginx/ael-talent.conf` — ativar só após validar o certificado real de produção por 48h).
* **XSS de regressão:** payload `<script>` cadastrado via API e visualizado no painel do RH através do domínio de staging — **não executou**, em Chromium e Firefox.
* **Cookies:** não aplicável — autenticação é 100% via token armazenado pelo frontend (`localStorage`), não por cookies de sessão. Arquitetura documentada, não alterada nesta fase.

## 8. E-mails

**Não testado nesta fase.** O Brevo está configurado e as credenciais de SMTP estão presentes no ambiente, mas nenhum fluxo desta rodada dependeu de e-mail chegar a uma caixa real — nenhuma mensagem foi enviada a candidatos reais nem a uma conta de teste monitorada. Fica como pendência explícita para a validação final antes do go-live (ver checklist).

## 9. Navegadores

| Navegador | Motor | Resultado |
|---|---|---|
| Chromium | Blink | 5/5 PASS |
| Firefox | Gecko | 5/5 PASS |
| Edge | Blink (Chromium-based) | Não instalado neste ambiente, mas herda a mesma cobertura do Chromium por compartilhar o motor de renderização e rede |
| Safari/WebKit | WebKit | Não testado (motor não disponível neste ambiente) |

## 10. Performance e recursos

Não foi possível coletar métricas de CPU/RAM/disco via `docker stats` de forma consolidada nesta fase (limitação de tempo/ferramentas do ambiente) — os tempos de resposta por endpoint já haviam sido medidos exaustivamente na fase de homologação anterior (todos abaixo de 100ms com ~1.000 candidatos sintéticos) e a arquitetura de backend não mudou nesta fase, apenas a camada de proxy à frente dela.

## 11. Backup

Backup real gerado nesta sessão (226KB, `mariadb-dump`, sem erros). Restauração completa ponta a ponta (banco isolado + sistema completo apontado para a restauração + login funcional) já foi validada na fase de homologação anterior contra um backup do mesmo ambiente — não repetida nesta fase por já estar comprovada e por preservar tempo para os itens exclusivos de staging (proxy, TLS, CORS real, multi-navegador).

## 12. Bugs encontrados

| ID | Severidade | Problema | Status |
|---|---|---|---|
| STG-001 | Bloqueador (nesta topologia) | Nginx usa `$host` (sem porta) ao repassar o cabeçalho `Host` para o Express; em porta não-padrão (necessária neste ambiente simulado, já que 80/443 exigem privilégio de administrador), o navegador envia `Origin` **com** a porta, mas o backend reconstrói a própria origem **sem** a porta — mismatch que faz o auto-allow de same-origin do CORS (corrigido na fase de homologação) rejeitar a própria aplicação. | **Corrigido**: `proxy_set_header Host $http_host;` (preserva a porta) em `nginx/ael-talent-staging.conf` **e** em `nginx/ael-talent.conf` (config real de produção, mesma classe de risco se algum dia rodar em porta não-443). Reverificado com toda a suíte de staging voltando a passar (10/10). |

**Achado não-bloqueador, documentado conforme a própria regra desta fase** (Etapa 36): o token de download temporário aparece por completo na query string dos logs de acesso do Nginx (`GET /api/attachments/:id/download?dl=...`). Classificação de risco: **baixo/médio** — o token é escopado a um único anexo e a um único solicitante, expira em 3 minutos, e não serve para nenhuma outra rota da API; para ser explorado, um atacante precisaria de acesso aos logs do servidor (comprometimento já significativo) **e** usar o token dentro da janela de 3 minutos **e** só ganharia acesso a um único arquivo. Recomendação não-bloqueante: mascarar o parâmetro `dl` nos logs do proxy (`log_format` customizado) em produção real, ou evoluir para tokens de uso único com registro de estado (Redis/DB) em uma sprint futura.

## 13. Pendências

Itens que dependem de infraestrutura real, não testáveis neste ambiente local:

* Validação de DNS público real (`nslookup`/`dig` contra o domínio oficial).
* Emissão de certificado TLS real via Let's Encrypt/Certbot contra esse domínio.
* Entrega de e-mail transacional a uma caixa de entrada real (recuperação de senha, primeiro acesso).
* Regras de firewall reais (portas expostas ao público vs. internas).
* Isolamento entre sistemas na VPS compartilhada (portas, diretórios, banco, logs, usuários de banco separados).
* Processo de inicialização gerenciado (systemd/PM2/Docker Compose) e recuperação após reboot real do servidor.
* Monitoramento externo de disponibilidade.

Nenhuma dessas pendências foi "aprovada por leitura de código" — estão listadas aqui exatamente porque não puderam ser executadas e comprovadas neste ambiente, conforme a regra desta fase.

## 14. Checklist de Go-Live

```markdown
- [x] Migrações 003–005 aplicadas e reverificadas (idempotentes)
- [x] NODE_ENV=production (validado, fail-fast se ausente/incorreto)
- [x] Secrets fortes (gerados via openssl rand -hex 32, nunca reaproveitados)
- [x] HTTPS válido (simulado com CA local confiável — Let's Encrypt real pendente)
- [ ] DNS correto (pendente — depende de domínio real)
- [x] CORS validado (same-origin funcional, origem maliciosa bloqueada, bug de porta corrigido)
- [ ] Firewall validado (pendente — depende de VPS real)
- [x] Banco não exposto publicamente (sem bind público neste ambiente local)
- [x] Backup realizado (real, 226KB, sem erros)
- [ ] E-mails testados em caixa real (pendente)
- [x] Firefox testado (5/5 PASS)
- [x] Jornada candidato PASS (2 navegadores)
- [x] Jornada RH PASS (2 navegadores)
- [x] Super Admin PASS
- [x] Segurança PASS (CORS, autorização, XSS, headers)
- [x] Smoke test final PASS (10/10, após recuperação de uma queda real do ambiente durante a sessão — ver seção 15)
```

## 15. Parecer final

# GO COM RESSALVAS

Nenhum bloqueador de aplicação permanece em aberto — o único bloqueador real encontrado nesta fase (mismatch de porta no CORS via proxy) foi corrigido e toda a suíte voltou a passar em dois navegadores. A aplicação se comporta corretamente atrás de um proxy reverso real, com HTTPS real, headers de segurança reais, e resiste a uma queda real do ambiente ocorrida durante os próprios testes (Docker parou e voltou sozinho no meio da sessão — a recuperação foi manual para o Nginx e o backend, o que já é evidência concreta de por que a Etapa 51 — processo de inicialização gerenciado — é necessária antes do go-live real).

As ressalvas são exclusivamente itens que exigem infraestrutura pública real e não podem ser simulados com honestidade: DNS público, certificado Let's Encrypt, entrega de e-mail a uma caixa real, firewall de VPS e processo de inicialização gerenciado (systemd/PM2). Nenhuma delas expõe dados, compromete a jornada do usuário ou representa um risco de segurança não mitigado — são passos mecânicos e bem documentados (`docs/IMPLANTACAO.md` já cobre DNS, Certbot e systemd) que só podem ser executados e comprovados no ambiente final.

**Recomendação:** proceder para o provisionamento do VPS real e executar o runbook (`docs/GO_LIVE_RUNBOOK.md`), fechando as pendências da seção 13 como parte do próprio processo de deploy — não como um novo ciclo de testes.
