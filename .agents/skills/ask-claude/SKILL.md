---
name: ask-claude
description: Consulta o Claude (Anthropic API / Claude 3.7 / 3.5 Sonnet) para obter uma segunda opinião, revisão de segurança, refatoração de código, análise de arquitetura ou pair-programming conjunto no projeto A&L Talent.
---

# Skill: Consultar o Claude (Pair-Programming & Code Review)

Esta skill permite ao Antigravity e ao desenvolvedor consultar a API da Anthropic para obter uma segunda opinião técnica, validar regras de negócio complexas ou auditar segurança em conjunto com o Claude.

---

## Quando Utilizar
- **Revisão de Código / Segunda Opinião:** Para validar rotas críticas de backend, hashing de senhas, uploads e integrações com o OpenCATS.
- **Debate de Arquitetura:** Quando houver dúvidas sobre modelagem de banco ou estratégia de componentes.
- **Refatoração Complexa:** Para comparar abordagens de código com o Claude Sonnet.

---

## Como Executar

O script está localizado em `.agents/skills/ask-claude/scripts/ask_claude.mjs`.

### 1. Verificar Configuração de Chave de API
```powershell
node .agents/skills/ask-claude/scripts/ask_claude.mjs --check
```

### 2. Consultar o Claude com Arquivos de Contexto
```powershell
node .agents/skills/ask-claude/scripts/ask_claude.mjs --prompt "Revise a segurança deste arquivo quanto a vulnerabilidades de injeção SQL e tratamento de erros" --files frontend/server/routes/candidate.js
```

### 3. Escolher Modelo Alternativo
```powershell
node .agents/skills/ask-claude/scripts/ask_claude.mjs --model claude-3-5-sonnet-20241022 --prompt "Explique o padrão de transação utilizado" --files frontend/server/routes/candidate.js
```

---

## Configuração da Chave (`ANTHROPIC_API_KEY`)

O script busca automaticamente a chave nas seguintes fontes:
1. Variável de ambiente `ANTHROPIC_API_KEY`
2. Arquivo `.env` na raiz do repositório (`ANTHROPIC_API_KEY=sk-ant-...`)
3. Arquivo `frontend/.env`
