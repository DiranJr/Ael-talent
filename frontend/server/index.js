/**
 * A&L Talent — Servidor Node.js / Express
 * API proxy entre o Vite SPA e o banco OpenCATS (MariaDB)
 */

// Precisa ser o PRIMEIRO import do processo: vários módulos (ex.: auth/rateLimit.js)
// leem process.env.NODE_ENV/segredos no próprio carregamento (nível de módulo), não
// por requisição. Se dotenv carregasse depois — como acontecia antes, apenas como
// efeito colateral de importar db.js mais abaixo na cadeia — esses módulos liam
// variáveis de ambiente ainda vazias e nunca mais recalculavam (limiters de rate
// limiting ficavam presos nos limites de desenvolvimento mesmo em produção).
import 'dotenv/config'

import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import cors from 'cors'
import express from 'express'
import { installAsyncErrorHandling, isDbUnavailableError } from './asyncErrors.js'
import { adminAuthLimiter, applyLimiter, candidateUploadLimiter, lookupLimiter } from './auth/rateLimit.js'
import { getDb } from './db.js'
import { sendError, textFields } from './helpers.js'
import { logger } from './logger.js'
// Rotas administrativas (RH) e middleware de autenticação
import {
  adminAuth,
  adminCreateDepartmentHandler,
  adminDeleteDepartmentHandler,
  adminGetDepartmentsHandler,
  adminLoginHandler,
  adminLogoutHandler,
  adminStatsHandler,
} from './routes/admin.js'
import {
  adminDownloadAttachmentHandler,
  adminGetCandidateDetailHandler,
  adminGetCandidatesHandler,
  adminUpdateCandidateStatusHandler,
  mintAttachmentDownloadTokenHandler,
} from './routes/adminCandidates.js'
import {
  adminCreateJobHandler,
  adminDeleteJobHandler,
  adminGetJobHandler,
  adminGetJobsHandler,
  adminToggleJobStatusHandler,
  adminUpdateJobHandler,
} from './routes/adminJobs.js'
import adminUsersRouter from './routes/adminUsers.js'
// Rotas públicas
import { applyHandler } from './routes/apply.js'
import { filtersHandler, jobDetailHandler, jobsHandler } from './routes/jobs.js'
import talentPoolRouter from './routes/talentPool.js'
import { cleanupUploadsOnFinish, upload } from './upload.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()
const PORT = process.env.PORT || 3001

// ─── Configuração de Trust Proxy para Nginx ────────────────────
// Permite que o Express identifique corretamente os IPs de clientes atrás do proxy reverso
// Número de proxies à frente da API (Nginx = 1). Valor inválido (ex.: "true") cairia em NaN e todos os
// clientes passariam a dividir o IP do proxy nos limites de requisição: usa 1 nesse caso
const trustProxyHops = Number.parseInt(process.env.TRUST_PROXY ?? '1', 10)
app.set('trust proxy', Number.isInteger(trustProxyHops) && trustProxyHops >= 0 ? trustProxyHops : 1)

// ─── Validação de Ambiente no Boot (Fail-Fast) ──────────────────
// NODE_ENV passa a ser OBRIGATÓRIO em qualquer ambiente: elimina o risco de
// um deploy de produção herdar silenciosamente o comportamento permissivo de
// desenvolvimento (CORS relaxado, mensagens de erro detalhadas) só porque a
// variável não foi definida.
const VALID_NODE_ENVS = new Set(['production', 'development', 'test'])

if (!VALID_NODE_ENVS.has(process.env.NODE_ENV)) {
  logger.error(
    `CRÍTICO: NODE_ENV ausente ou inválido ("${process.env.NODE_ENV || ''}"). Defina NODE_ENV=production, development ou test. O processo será encerrado.`,
    { error: new Error('NODE_ENV ausente ou inválido.') }
  )
  process.exit(1)
}

if (process.env.NODE_ENV === 'production') {
  const weakSecrets = new Set([
    'changeme',
    'secret',
    'default',
    'ael_dev',
    'admin',
    'cats',
    'ael_talent_candidate_secret_2024',
    'ael_talent_admin_secret_2024',
  ])

  const candidateSecret = process.env.SESSION_SECRET || ''
  const adminSecret = process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET || ''
  // Textos de exemplo dos arquivos .env.*.example têm mais de 32 caracteres e passariam no teste de tamanho
  const isPlaceholder = (value) => /cole_aqui|gere_|gerada_com|sua_chave|change_?me|placeholder|exemplo/i.test(value)

  if (
    !candidateSecret ||
    candidateSecret.length < 32 ||
    weakSecrets.has(candidateSecret.toLowerCase()) ||
    isPlaceholder(candidateSecret)
  ) {
    logger.error('CRÍTICO: SESSION_SECRET inseguro ou ausente em produção! O processo será encerrado.', {
      error: new Error('SESSION_SECRET fraco ou padrão detectado.'),
    })
    process.exit(1)
  }

  if (
    !adminSecret ||
    adminSecret.length < 32 ||
    weakSecrets.has(adminSecret.toLowerCase()) ||
    isPlaceholder(adminSecret)
  ) {
    logger.error('CRÍTICO: ADMIN_SESSION_SECRET inseguro ou ausente em produção! O processo será encerrado.', {
      error: new Error('ADMIN_SESSION_SECRET fraco ou padrão detectado.'),
    })
    process.exit(1)
  }

  const requiredProdVars = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASS', 'APP_URL']
  const missingVars = requiredProdVars.filter((key) => !process.env[key]?.trim())
  if (missingVars.length) {
    logger.error(
      `CRÍTICO: variáveis obrigatórias ausentes em produção: ${missingVars.join(', ')}. O processo será encerrado.`,
      {
        error: new Error('Variáveis de ambiente obrigatórias ausentes.'),
      }
    )
    process.exit(1)
  }

  if (!/^https:\/\//.test(process.env.APP_URL || '')) {
    logger.error('CRÍTICO: APP_URL deve usar HTTPS em produção. O processo será encerrado.', {
      error: new Error('APP_URL sem HTTPS em produção.'),
    })
    process.exit(1)
  }

  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    logger.warn(
      'SMTP_USER/SMTP_PASS não configurados em produção — recuperação de senha por e-mail ficará indisponível.'
    )
  }
}

// ─── Middleware de Request ID & Observabilidade ────────────────
app.use((req, res, next) => {
  const reqId = req.headers['x-request-id'] || crypto.randomUUID()
  req.id = reqId
  res.setHeader('x-request-id', reqId)

  const start = Date.now()
  res.on('finish', () => {
    const duration = Date.now() - start
    if (req.path !== '/api/health') {
      // Sem a query string: ela pode conter e-mail (?email=), buscas por nome e tokens de download (?dl=)
      const route = req.originalUrl.split('?')[0]
      logger.info(`${req.method} ${route} - ${res.statusCode} (${duration}ms)`, {
        requestId: req.id,
        method: req.method,
        route,
        status: res.statusCode,
        durationMs: duration,
      })
    }
  })
  next()
})

// ─── Middlewares de Segurança e Headers HTTP ────────────────────
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'SAMEORIGIN')
  res.setHeader('X-XSS-Protection', '1; mode=block')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  next()
})

const allowedOrigins = (
  process.env.CORS_ORIGIN ||
  'http://localhost:5173,http://localhost:5174,http://localhost:5175,http://localhost:3001,http://localhost:8000'
)
  .split(',')
  .map((o) => o.trim())

// Aplicado apenas às rotas /api — os assets estáticos do próprio SPA (JS/CSS
// servidos por express.static mais abaixo) NUNCA devem passar por checagem de
// CORS: o navegador envia `Origin` nessas requisições só porque o script de
// entrada usa `type="module" crossorigin`, mesmo sendo sempre same-origin
// (mesmo host/porta que serviu o HTML). Aplicar CORS globalmente aqui já
// causou os próprios assets do SPA serem bloqueados em modo produção.
//
// A própria origem que está servindo a requisição (protocolo + host, deduzido
// de req) é SEMPRE permitida, independente de CORS_ORIGIN — CORS existe para
// restringir acesso de OUTRAS origens; nunca deveria poder quebrar o SPA
// conversando com sua própria API só porque um operador esqueceu de manter
// CORS_ORIGIN sincronizado com APP_URL (isso já aconteceu em homologação: o
// front inteiro parou de funcionar porque CORS_ORIGIN não batia com o host
// real). Usa a forma de opções dinâmicas do pacote `cors` para ter acesso a
// `req` dentro do callback de origem.
app.use(
  '/api',
  cors((req, next) => {
    const selfOrigin = `${req.protocol}://${req.get('host')}`
    next(null, {
      origin: (origin, callback) => {
        if (
          !origin ||
          origin === selfOrigin ||
          allowedOrigins.includes(origin) ||
          (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))
        ) {
          return callback(null, true)
        }
        return callback(new Error('Origem não permitida pela política de CORS.'))
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders:
        process.env.NODE_ENV === 'test'
          ? ['Content-Type', 'Authorization', 'x-test-bypass', 'x-request-id']
          : ['Content-Type', 'Authorization', 'x-request-id'],
      exposedHeaders: ['x-request-id'],
    })
  })
)

app.use(express.json({ limit: '2mb' }))

// Arquivos enviados que não ficaram no banco (erro) ou que foram substituídos (sucesso) saem do disco
app.use(cleanupUploadsOnFinish)

// Respostas autenticadas não podem ficar em cache do navegador ou de proxies:
// em computador compartilhado, dados de uma sessão não devem sobreviver a ela.
app.use(['/api/admin', '/api/talent-pool', '/api/attachments'], (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store')
  next()
})

// ─── Rotas Públicas ─────────────────────────────────────────────
app.get('/api/health', async (req, res) => {
  try {
    const db = await getDb()
    await db.execute('SELECT 1')
    res.json({
      status: 'ok',
      uptime: Math.floor(process.uptime()),
      db: 'connected',
      email: process.env.SMTP_USER && process.env.SMTP_PASS ? 'configured' : 'unconfigured',
      timestamp: new Date().toISOString(),
      request_id: req.id,
    })
  } catch (err) {
    logger.error('Falha no healthcheck de banco de dados', { requestId: req.id, error: err })
    return sendError(res, 'Serviço de banco de dados indisponível.', 503)
  }
})

app.get('/api/jobs', jobsHandler)
app.get('/api/jobs/:id', jobDetailHandler)
app.get('/api/filters', filtersHandler)
// Limite antes do upload: envios em excesso nem chegam a gravar arquivo no disco
app.post(
  '/api/apply',
  applyLimiter,
  upload.single('resume'),
  textFields('name', 'email', 'phone', 'joborder_id', 'city', 'state', 'message', 'consent_lgpd'),
  applyHandler
)

// ─── Rotas Administrativas (RH) — Protegidas ────────────────────
// Login Administrativo com Rate Limiting
app.post('/api/admin/login', adminAuthLimiter, adminLoginHandler)
app.post('/api/admin/logout', adminAuth, adminLogoutHandler)

// Dashboard Stats (Protegido)
app.get('/api/admin/stats', adminAuth, adminStatsHandler)

// Gestão de Vagas (Protegido)
app.get('/api/admin/jobs', adminAuth, adminGetJobsHandler)
app.post('/api/admin/jobs', adminAuth, adminCreateJobHandler)
app.get('/api/admin/jobs/:id', adminAuth, adminGetJobHandler)
app.put('/api/admin/jobs/:id', adminAuth, adminUpdateJobHandler)
app.patch('/api/admin/jobs/:id/status', adminAuth, adminToggleJobStatusHandler)
app.delete('/api/admin/jobs/:id', adminAuth, adminDeleteJobHandler)

// Gestão de Candidatos & Currículos (Protegido)
app.get('/api/admin/candidates', adminAuth, adminGetCandidatesHandler)
app.get('/api/admin/candidates/:id', adminAuth, adminGetCandidateDetailHandler)
app.patch('/api/admin/candidates/:candidateId/jobs/:jobId/status', adminAuth, adminUpdateCandidateStatusHandler)
// A autorização de documentos (currículos) é feita dentro do handler via token
// de download temporário (?dl=) — não pela sessão de RH, para que o link
// funcione em navegação direta (<a>/nova aba), que não envia Authorization.
app.get('/api/admin/attachments/:id/download', adminDownloadAttachmentHandler)
app.get('/api/attachments/:id/download', adminDownloadAttachmentHandler)
// Emissão de token de download temporário (a própria rota autentica RH/candidato — ver handler)
app.post('/api/admin/attachments/:id/download-token', mintAttachmentDownloadTokenHandler)
app.post('/api/attachments/:id/download-token', mintAttachmentDownloadTokenHandler)

// Departamentos (Protegido)
app.get('/api/admin/departments', adminAuth, adminGetDepartmentsHandler)
app.post('/api/admin/departments', adminAuth, adminCreateDepartmentHandler)
app.delete('/api/admin/departments/:id', adminAuth, adminDeleteDepartmentHandler)

// Gestão de Usuários & Recrutadores (Protegido)
app.use('/api/admin/users', adminAuth, adminUsersRouter)

// Banco de Talentos & Portal do Candidato
// Limites aplicados antes do roteador: o upload só é gravado depois deles
app.get('/api/talent-pool/lookup', lookupLimiter)
app.post(['/api/talent-pool/photo', '/api/talent-pool/resume'], candidateUploadLimiter)
app.use('/api/talent-pool', talentPoolRouter)

// ─── Serve o build Vite em produção ─────────────────────────────
const distDir = path.join(__dirname, '..', 'dist')
app.use(express.static(distDir))
app.get('*', (req, res) => {
  if (req.path.startsWith('/api')) {
    return sendError(res, 'Recurso não encontrado.', 404)
  }
  res.sendFile(path.join(distDir, 'index.html'))
})

// ─── Middleware Centralizado de Tratamento de Erros ─────────────
const MULTER_ERROR_MESSAGES = {
  LIMIT_FILE_SIZE: 'O arquivo excede o limite máximo permitido de 5MB.',
  LIMIT_UNEXPECTED_FILE: 'Campo de arquivo inesperado ou repetido no envio.',
  LIMIT_FILE_COUNT: 'Envie apenas um arquivo por vez.',
  LIMIT_FIELD_VALUE: 'Um dos campos do formulário excede o tamanho permitido.',
  LIMIT_FIELD_COUNT: 'O formulário enviado tem campos demais.',
}

app.use((err, req, res, next) => {
  // Resposta já iniciada: o Express encerra a conexão; não há como enviar outro corpo
  if (res.headersSent) return next(err)

  // Corpo JSON malformado ou grande demais (express.json): erro do cliente, com mensagem em PT-BR
  if (err.type === 'entity.parse.failed') {
    return sendError(res, 'Conteúdo da requisição inválido.', 400)
  }
  if (err.type === 'entity.too.large') {
    return sendError(res, 'O conteúdo enviado excede o tamanho permitido.', 413)
  }

  // Banco indisponível: 503 para o cliente tentar de novo, sem derrubar o processo
  if (isDbUnavailableError(err)) {
    logger.error(`Banco de dados indisponível: ${err.code}`, {
      requestId: req.id,
      route: req.originalUrl,
      method: req.method,
    })
    return sendError(res, 'Serviço temporariamente indisponível. Tente novamente em instantes.', 503)
  }

  // Erros de upload (Multer) são erro do cliente (400), não falha interna (500)
  if (err.name === 'MulterError') {
    logger.warn(`Upload rejeitado: ${err.code}`, { requestId: req.id, route: req.originalUrl, method: req.method })
    // O cadastro do Banco de Talentos aceita foto + currículo juntos: a mensagem diz o limite real
    const isRegistration = req.originalUrl.split('?')[0] === '/api/talent-pool/register'
    const message =
      isRegistration && (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE')
        ? 'Envie no máximo uma foto e um currículo. Arquivo repetido ou em campo inesperado não é aceito.'
        : MULTER_ERROR_MESSAGES[err.code] || 'Falha no upload do arquivo.'
    return sendError(res, message, 400)
  }

  // Arquivo recusado pela validação do upload (tipo/nome): erro do cliente, com a mensagem ao usuário
  if (err.code === 'INVALID_UPLOAD' && err.expose) {
    logger.warn('Upload rejeitado: arquivo inválido', { requestId: req.id, route: req.originalUrl, method: req.method })
    return sendError(res, err.message, 400)
  }

  // Origem rejeitada pela política de CORS é um bloqueio do cliente (403), não falha interna (500)
  if (err.message === 'Origem não permitida pela política de CORS.') {
    logger.warn('Requisição bloqueada pela política de CORS', {
      requestId: req.id,
      route: req.originalUrl,
      method: req.method,
    })
    return sendError(res, err.message, 403)
  }

  logger.error(`Erro não tratado na requisição: ${err.message}`, {
    requestId: req.id,
    error: err,
    route: req.originalUrl,
    method: req.method,
  })
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500
  const message =
    process.env.NODE_ENV === 'production'
      ? status < 500
        ? 'Requisição inválida.'
        : 'Ocorreu um erro interno no servidor.'
      : err.message
  return sendError(res, message, status)
})

// Toda rota registrada acima encaminha rejeições de handlers async ao tratador de erros
installAsyncErrorHandling(app._router.stack)

// Rede de segurança: uma promessa rejeitada fora de requisição é registrada sem derrubar a API
process.on('unhandledRejection', (reason) => {
  logger.error('Promessa rejeitada sem tratamento', { error: reason instanceof Error ? reason : String(reason) })
})

// ─── Start ──────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🟢 A&L Talent API rodando em http://localhost:${PORT}`)
  console.log(`   /api/health            — status do servidor`)
  console.log(`   /api/jobs              — portal público de vagas`)
  console.log(`   /api/admin/*           — painel administrativo do RH (Autenticado)\n`)
})
