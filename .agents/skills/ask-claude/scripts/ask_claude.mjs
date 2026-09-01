#!/usr/bin/env node

/**
 * Script de Consulta ao Claude (Anthropic API)
 * Utilizado como ponte para a Skill 'ask-claude' no Antigravity e execuções no terminal.
 * 
 * Uso:
 *   node ask_claude.mjs --prompt "Como otimizar este endpoint?" --files frontend/server/routes/candidate.js
 *   node ask_claude.mjs --check
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper para carregar .env simples sem dependências externas
function loadEnv() {
  const possiblePaths = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), 'frontend', '.env'),
    path.resolve(__dirname, '..', '..', '..', '.env'),
    path.resolve(__dirname, '..', '..', '..', 'frontend', '.env')
  ];

  for (const envPath of possiblePaths) {
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
          const [key, ...values] = trimmed.split('=');
          const val = values.join('=').trim().replace(/^["']|["']$/g, '');
          if (!process.env[key.trim()]) {
            process.env[key.trim()] = val;
          }
        }
      }
    }
  }
}

loadEnv();

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    prompt: '',
    files: [],
    model: process.env.ANTHROPIC_MODEL || 'claude-3-7-sonnet-20250219',
    system: 'Você é um arquiteto sênior e especialista em engenharia de software trabalhando no projeto A&L Talent (Node.js/Express, MariaDB/OpenCATS, Vite/Vanilla JS). Responda de forma direta, técnica e em português do Brasil.',
    check: false,
    help: false
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--prompt' || arg === '-p') {
      options.prompt = args[++i] || '';
    } else if (arg === '--file' || arg === '-f' || arg === '--files') {
      while (args[i + 1] && !args[i + 1].startsWith('-')) {
        options.files.push(args[++i]);
      }
    } else if (arg === '--model' || arg === '-m') {
      options.model = args[++i];
    } else if (arg === '--system' || arg === '-s') {
      options.system = args[++i];
    } else if (arg === '--check') {
      options.check = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (!options.prompt && !arg.startsWith('-')) {
      options.prompt = arg;
    }
  }

  return options;
}

async function run() {
  const options = parseArgs();

  if (options.help) {
    console.log(`
Uso: node ask_claude.mjs [opções]

Opções:
  -p, --prompt <texto>    Pergunta ou instrução para o Claude
  -f, --files <arquivos>  Um ou mais arquivos para enviar como contexto
  -m, --model <modelo>    Modelo Anthropic (default: claude-3-7-sonnet-20250219)
  -s, --system <texto>    Instrução de sistema
  --check                 Verifica se a chave de API está configurada
  -h, --help              Exibe esta ajuda
`);
    process.exit(0);
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;

  if (options.check) {
    if (!apiKey) {
      console.error('❌ ANTHROPIC_API_KEY não encontrada no ambiente ou nos arquivos .env');
      console.log('💡 Dica: Adicione ANTHROPIC_API_KEY=sua_chave no arquivo .env na raiz do projeto.');
      process.exit(1);
    }
    console.log('✅ ANTHROPIC_API_KEY encontrada e pronta para uso!');
    console.log(`ℹ️ Modelo padrão configurado: ${options.model}`);
    process.exit(0);
  }

  if (!apiKey) {
    console.error('❌ Erro: ANTHROPIC_API_KEY não está configurada.');
    console.error('Para utilizar o Claude via API, adicione a chave ao seu .env:');
    console.error('  ANTHROPIC_API_KEY=sk-ant-api03-...\n');
    console.error('Ou defina a variável no terminal antes da execução:');
    console.error('  $env:ANTHROPIC_API_KEY="sk-ant-api03-..."\n');
    process.exit(1);
  }

  if (!options.prompt) {
    console.error('❌ Erro: Nenhum prompt informado. Use --prompt "sua pergunta"');
    process.exit(1);
  }

  // Montar o conteúdo da mensagem com os arquivos anexados
  let fullPrompt = '';

  if (options.files.length > 0) {
    fullPrompt += '### Arquivos de Contexto:\n\n';
    for (const filePath of options.files) {
      const resolved = path.resolve(process.cwd(), filePath);
      if (fs.existsSync(resolved)) {
        const fileContent = fs.readFileSync(resolved, 'utf8');
        fullPrompt += `--- Início do arquivo: ${filePath} ---\n\`\`\`\n${fileContent}\n\`\`\`\n--- Fim do arquivo: ${filePath} ---\n\n`;
      } else {
        console.warn(`⚠️ Aviso: Arquivo não encontrado: ${filePath}`);
      }
    }
    fullPrompt += '### Solicitação:\n';
  }

  fullPrompt += options.prompt;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model: options.model,
        max_tokens: 4096,
        system: options.system,
        messages: [
          { role: 'user', content: fullPrompt }
        ]
      })
    });

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${errBody}`);
    }

    const data = await response.json();
    const reply = data.content?.map(c => c.text || '').join('\n') || '';
    
    console.log(reply);
  } catch (err) {
    console.error(`❌ Erro ao consultar o Claude: ${err.message}`);
    process.exit(1);
  }
}

run();
