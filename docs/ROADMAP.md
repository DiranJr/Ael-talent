# Roadmap — A&L Talent

> Atualizado em 26/08/2026, ao final da fase de Production Readiness, Segurança e LGPD. Substitui a versão anterior deste documento, que já não refletia o estado real do sistema.

---

## ✅ Produção atual (já implementado)

### Plataforma
- Portal de carreiras (mural de vagas, detalhe de vaga, candidatura direta)
- Banco de Talentos com cadastro estruturado em 6 etapas
- Área autenticada do candidato (login, perfil, upload/substituição de currículo e foto)
- Painel administrativo do RH (vagas, candidatos, triagem, pipeline, departamentos)
- Integração relacional com o OpenCATS (MariaDB)

### Autenticação e controle de acesso
- Autenticação separada: Scrypt para candidatos, Bcrypt para RH
- Três níveis de acesso administrativo: Recrutador (200), Administrador (500) e Super Administrador (900)
- Gestão de usuários (criar, editar, desativar/reativar, excluir) exclusiva do Super Administrador
- Migração automática de contas administrativas legadas em MD5 para Bcrypt no primeiro login
- Revogação de sessão: alterar senha ou nível de acesso invalida imediatamente sessões antigas dessa conta
- Ativação obrigatória de `NODE_ENV` no boot, com validação adicional de variáveis obrigatórias em produção

### Documentos e uploads
- Validação de upload por assinatura binária (magic bytes), não apenas extensão/MIME declarado
- Download de currículos protegido por token temporário de uso único (~3 min), não mais pelo token de sessão

### LGPD
- Consentimento obrigatório (checkbox não pré-marcado) no cadastro e na candidatura direta, com data/IP registrados
- Página pública de Política de Privacidade (`/#/privacidade`)
- Solicitação de exclusão de conta pelo candidato (analisada manualmente pelo RH)

### Qualidade e operação
- CI, linter (Biome), testes unitários (Vitest) e E2E (Playwright)
- Suítes de integração: hardening, auditoria, homologação, recrutador, ciclo de vida completo, matriz de autorização e portal do candidato
- Logs estruturados com redação automática de PII, incluindo trilha de auditoria para ações administrativas sensíveis
- Runbook de backup, restauração e verificação pós-restauração
- Checklist de homologação de produção (`docs/HOMOLOGACAO_PRODUCAO.md`)

---

## 🔜 Próximas melhorias (funcionalidades tradicionais do ATS)

- [ ] Migração/remoção definitiva do caminho de login legado por MD5, após confirmar que todas as contas antigas já foram migradas
- [ ] Tokens de sessão administrativa de curta duração com renovação (reduzir a janela de 24h)
- [ ] Ampliar cobertura de testes de componente no frontend (hoje concentrada em testes de integração via API)
- [ ] Exportação de dados do Banco de Talentos em Excel/CSV para auditorias de contratação
- [ ] Métricas de Time-to-Hire e funil de conversão por departamento/localidade
- [ ] Integração de e-mail transacional para notificação do RH a cada nova candidatura em vagas urgentes
- [ ] Integração com SharePoint/Microsoft 365 para sincronização de currículos e listas de admissão

---

## 🔭 Roadmap futuro

### Inteligência Artificial — Futuro

> **Regra vigente nesta fase: nenhum destes itens deve ser implementado agora.** Registrados aqui apenas como possibilidade futura, sujeita a nova decisão de produto.

- Análise automática de currículo (extração de dados de PDF/DOCX)
- Matching entre currículo e vaga / score de aderência
- Apoio à triagem de candidatos (ranking, classificação, shortlist automática)
- Resumo automático de currículos para o RH
- Agentes de recrutamento ou uso de LLMs em qualquer etapa do processo seletivo

### Outras evoluções
- Pesquisa de diversidade & inclusão (indicadores anônimos de atração regional)
- Painel de auditoria administrativa navegável (hoje os logs de auditoria existem em formato estruturado, mas sem UI dedicada)
