# Guia de Desenvolvimento — A&L Talent (Claude Code)

## 📌 Visão Geral do Projeto
O **A&L Talent** é a plataforma unificada de Atração, Recrutamento & Seleção da **A&L Engenharia**.
O sistema combina um portal moderno de carreiras (SPA) com o backend e a integridade relacional do **OpenCATS (MariaDB)**.

> **Diretriz Fundamental:** *"A&L Talent por fora, OpenCATS por dentro."*
> O Portal do Candidato e o Painel do RH oferecem uma interface moderna e segura, enquanto toda a persistência estrutural de recrutamento segue o modelo de dados do OpenCATS.

---

## 🏛️ Arquitetura e Componentes

1. **Frontend (`frontend/`)**:
   - Vanilla JavaScript com ES Modules (`frontend/src/`)
   - SPA roteada por hash (`#/jobs`, `#/talent-pool`, `#/candidato`, `#/admin`)
   - Design System próprio via CSS Tokens (`frontend/src/styles/`)
   - Bundler: **Vite**

2. **Backend API (`frontend/server/`)**:
   - **Node.js** com **Express** (Porta `3001` local / Nginx reverso)
   - Autenticação:
     - Candidatos: **Scrypt** (`salt_hex:scrypt_hash_hex`) na tabela isolada `candidate_auth`
     - Recrutadores/RH: **Bcrypt** na tabela `user` do OpenCATS
   - Uploads: **Multer** com sanitização contra Path Traversal, validação MIME e limite de tamanho
   - E-mail Transacional: **Brevo (SMTP Relay)** via Nodemailer com sanitização de cabeçalhos CRLF
   - Limite de requisições: `express-rate-limit`

3. **Banco de Dados (MariaDB / OpenCATS ATS)**:
   - Base de dados: `cats` (porta `3306`)
   - Tabelas nativas OpenCATS: `candidate`, `joborder`, `candidate_joborder`, `attachment`, `extra_field`, `activity`, `user`
   - Tabela customizada de segurança: `candidate_auth` (1:1 com `candidate.candidate_id`)

4. **Infraestrutura**:
   - `docker-compose.yml` (Desenvolvimento local: MariaDB, OpenCATS, phpMyAdmin)
   - `docker-compose.prod.yml` (Produção com Nginx Reverse Proxy)

---

## 🛠️ Comandos Principais

Todos os comandos de frontend e testes são executados a partir do diretório `frontend/`:

### Desenvolvimento
```bash
# Executar Frontend (Vite) + Backend API (Express) concorrentemente
cd frontend && npm run dev:all

# Apenas frontend (porta 5173)
cd frontend && npm run dev

# Apenas backend API (porta 3001)
cd frontend && npm run server
```

### Containers Docker
```bash
# Subir ambiente local (MariaDB, OpenCATS, phpMyAdmin)
docker compose up -d

# Derrubar containers
docker compose down
```

### Qualidade de Código (Linter & Formatador)
Usamos **Biome**:
```bash
cd frontend && npm run lint         # Checagem de lint
cd frontend && npm run lint:fix     # Correção automática de lint
cd frontend && npm run format       # Formatação de código
```

### Testes
```bash
cd frontend && npm run test:unit           # Testes unitários (Vitest)
cd frontend && npm run test:email          # Teste unitário de e-mail (Vitest)
cd frontend && npm run test:e2e            # Testes E2E (Playwright)
cd frontend && npm run test:hardening      # Suíte de segurança e hardening
cd frontend && npm run test:homologation   # Suíte de homologação funcional
cd frontend && npm run test:recruiter      # Suíte do painel do recrutador
cd frontend && npm run test:audit          # Auditoria completa de integridade
cd frontend && npm run test:all            # Executar todas as suítes
```

---

## 📂 Estrutura de Diretórios

```text
ael-talent-starter/
├── custom/                 # Customizações PHP/Hooks do OpenCATS
├── docs/                   # Documentação técnica e manuais de produção
│   ├── ARQUITETURA.md
│   ├── PADRAO-IDIOMA.md
│   └── QUALIDADE-ENGENHARIA.md
├── frontend/               # Aplicação principal (SPA + API Backend)
│   ├── server/             # Servidor Express, rotas API e auth
│   │   ├── auth/           # Scrypt / Bcrypt e tokens de sessão
│   │   ├── db/             # Pool de conexão MySQL2
│   │   ├── email/          # Nodemailer + Brevo SMTP
│   │   └── routes/         # Endpoints REST (/api/...)
│   ├── src/                # Frontend SPA
│   │   ├── components/     # Componentes reutilizáveis
│   │   ├── pages/          # Páginas da SPA
│   │   ├── services/       # Clientes HTTP e chamadas API
│   │   └── styles/         # CSS do Design System A&L
│   └── test/               # Testes Vitest e Playwright
├── opencats/               # Core do OpenCATS (legado PHP)
├── scripts/                # Scripts SQL, migrações, backup e restore
└── docker-compose.yml      # Orquestração local
```

---

## 🛡️ Diretrizes de Código e Segurança

1. **Idioma & Mensagens**:
   - O padrão do sistema para interface e mensagens com o usuário é **Português do Brasil (PT-BR)**.
   - Siga as diretrizes de [docs/PADRAO-IDIOMA.md](file:///c:/Users/Diran.junior.AEL0/Documents/ael-talent-starter/ael-talent-starter/docs/PADRAO-IDIOMA.md).
2. **Autenticação**:
   - NUNCA armazene senhas em texto puro nem use SHA/MD5.
   - Senhas de candidatos utilizam **Scrypt** (`crypto.scryptSync` com salt aleatório).
   - Senhas de recrutadores utilizam **Bcrypt**.
3. **Integridade no Banco**:
   - Operações multi-tabela (ex: criar candidato + salvar auth + anexar currículo) DEVEM usar transações atômicas (`connection.beginTransaction()`, `commit()`, `rollback()`).
4. **Proteção contra Injeção & Traversal**:
   - Queries sempre parametrizadas via `mysql2` placeholders (`?`).
   - Nomes de arquivos sanitizados antes de salvar em disco para impedir directory traversal.
