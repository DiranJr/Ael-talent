/**
 * A&L Talent — Rota de Candidatura Pública
 * Salva candidato, anexo de currículo e vincula à vaga no OpenCATS
 */

import fs from 'node:fs/promises'
import { getDb } from '../db.js'
import { isJobPublished, saveCandidateAttachment, saveCandidateExtraField, sendError, sendSuccess } from '../helpers.js'
import { validateUploadedFile } from '../upload.js'

/**
 * POST /api/apply — candidatura pública, sem login.
 *
 * Quem envia o formulário não prova ser o dono do e-mail. Por isso, para um
 * e-mail já cadastrado, a candidatura é registrada, mas telefone, cidade, UF e
 * currículo do cadastro existente não são alterados: o candidato atualiza esses
 * dados na Minha Área, depois de fazer login.
 * O arquivo enviado é removido do disco sempre que não for gravado no banco.
 */
export async function applyHandler(req, res) {
  const upload = { keep: false }
  try {
    return await handleApply(req, res, upload)
  } finally {
    if (req.file && !upload.keep) await fs.unlink(req.file.path).catch(() => {})
  }
}

async function handleApply(req, res, upload) {
  const { name, email, phone, joborder_id, city, state, message, consent_lgpd } = req.body

  const resumeFile = req.file

  if (resumeFile) {
    const validation = await validateUploadedFile(resumeFile.path, resumeFile.originalname)
    if (!validation.valid) {
      return sendError(res, validation.error || 'Arquivo de currículo inválido.', 400)
    }
  }

  if (!name?.trim() || !email?.trim() || !phone?.trim() || !joborder_id) {
    return sendError(res, 'Preencha todos os campos obrigatórios: Nome, E-mail, Telefone e Vaga.', 400)
  }

  if (!['true', '1', true, 1].includes(consent_lgpd)) {
    return sendError(
      res,
      'É necessário concordar com o tratamento dos dados pessoais (LGPD) para enviar a candidatura.',
      400
    )
  }

  // Mesma validação de e-mail do cadastro do Banco de Talentos
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return sendError(res, 'E-mail inválido.', 400)
  }

  if (!/^\d{1,10}$/.test(String(joborder_id).trim())) {
    return sendError(res, 'ID da vaga inválido.', 400)
  }
  const jobId = Number(String(joborder_id).trim())

  const db = await getDb()

  // Confirma que a vaga existe e está aberta para candidaturas antes de abrir
  // a transação — evita criar candidate_joborder órfão (vaga inexistente) ou
  // candidatura em vaga já encerrada/pausada.
  const [jobRows] = await db.execute(
    `SELECT joborder_id, status, public, is_admin_hidden FROM joborder WHERE joborder_id = ? LIMIT 1`,
    [jobId]
  )
  if (jobRows.length === 0) {
    return sendError(res, 'Vaga não encontrada.', 404)
  }
  const job = jobRows[0]
  if (!isJobPublished(job)) {
    return sendError(res, 'Esta vaga não está mais aceitando candidaturas.', 409)
  }

  const conn = await db.getConnection()
  let candidateId = null

  try {
    // READ COMMITTED só nesta transação: em REPEATABLE READ, as buscas/remoções sem resultado
    // nos registros de um candidato novo (extra_field, attachment) travam o fim do índice
    // (gap lock), e cadastros simultâneos entravam em deadlock (500). A unicidade do e-mail
    // continua garantida pelo índice único idx_candidate_email1_unique.
    await conn.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
    await conn.beginTransaction()

    const cleanEmail = email.trim().toLowerCase()

    // 1. Verifica se o candidato já existe pelo e-mail
    const [existing] = await conn.execute(`SELECT candidate_id FROM candidate WHERE email1 = ? OR email2 = ? LIMIT 1`, [
      cleanEmail,
      cleanEmail,
    ])

    const isExistingCandidate = existing.length > 0
    if (isExistingCandidate) {
      // Sem login não há prova de posse do e-mail: o cadastro existente não é alterado
      candidateId = existing[0].candidate_id
    } else {
      // 2. Insere novo candidato nativo
      const nameParts = name.trim().split(/\s+/)
      const firstName = nameParts[0] || ''
      const lastName = nameParts.slice(1).join(' ') || ''

      const [insertResult] = await conn.execute(
        `
        INSERT INTO candidate (
          first_name,
          last_name,
          email1,
          phone_cell,
          city,
          state,
          notes,
          date_created,
          date_modified,
          entered_by,
          owner
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), 1, 1)
      `,
        [
          firstName,
          lastName,
          cleanEmail,
          phone.trim(),
          city?.trim() || '',
          state?.trim()?.toUpperCase() || '',
          message?.trim() || '',
        ]
      )

      candidateId = insertResult.insertId
    }

    // 3. Verifica se candidatura já existe para este par (candidato x vaga)
    const [existingApp] = await conn.execute(
      `SELECT candidate_joborder_id FROM candidate_joborder
       WHERE candidate_id = ? AND joborder_id = ? LIMIT 1`,
      [candidateId, jobId]
    )

    if (existingApp.length > 0) {
      await conn.rollback()
      return sendError(
        res,
        'Este e-mail já possui uma candidatura registrada para esta vaga. Acesse o Portal do Candidato para acompanhar sua inscrição.',
        409
      )
    }

    // 4. Cria a candidatura (candidate_joborder)
    // status 100 = No Contact (novo candidato no pipeline)
    const [appResult] = await conn.execute(
      `
      INSERT INTO candidate_joborder (
        candidate_id,
        joborder_id,
        date_created,
        date_modified,
        status
      ) VALUES (?, ?, NOW(), NOW(), 100)
    `,
      [candidateId, jobId]
    )

    // 5. Registra no histórico de status do OpenCATS
    await conn
      .execute(
        `
      INSERT INTO candidate_joborder_status_history (
        candidate_id, joborder_id, date, status_from, status_to
      ) VALUES (?, ?, NOW(), 0, 100)
    `,
        [candidateId, jobId]
      )
      .catch(() => {})

    // 6. Salva o currículo como attachment (só para cadastro novo: não substitui o de outra pessoa)
    let attachmentId = null
    if (resumeFile && !isExistingCandidate) {
      attachmentId = await saveCandidateAttachment(conn, candidateId, resumeFile, { isNewCandidate: true })
    }

    // 6.1 Registra evidência do consentimento LGPD (data + IP)
    await saveCandidateExtraField(
      conn,
      candidateId,
      'Consentimento LGPD',
      `Autorizado em ${new Date().toLocaleString('pt-BR')} (IP: ${req.ip || '127.0.0.1'})`
    )

    // 7. Registra atividade
    await conn
      .execute(
        `
      INSERT INTO activity (
        data_item_type,
        data_item_id,
        joborder_id,
        entered_by,
        date_occurred,
        date_created,
        date_modified,
        type,
        notes
      ) VALUES (100, ?, ?, 1, NOW(), NOW(), NOW(), 100, ?)
    `,
        [candidateId, jobId, `Candidatura recebida pelo Portal A&L Talent para a vaga #${jobId}`]
      )
      .catch(() => {})

    await conn.commit()
    if (attachmentId) upload.keep = true

    return sendSuccess(
      res,
      {
        candidate_id: candidateId,
        application_id: appResult.insertId,
        attachment_id: attachmentId,
      },
      isExistingCandidate
        ? 'Candidatura enviada com sucesso! Para atualizar seus dados ou currículo, acesse a Minha Área.'
        : 'Candidatura enviada com sucesso!',
      201
    )
  } catch (err) {
    await conn.rollback()
    console.error('[/api/apply] Erro:', err.message)

    // Corrida entre duas candidaturas simultâneas com o mesmo e-mail (ex.: duplo
    // clique) — o índice único de candidate.email1 é quem decide por último.
    if (err.code === 'ER_DUP_ENTRY') {
      return sendError(res, 'Este e-mail já possui um cadastro em andamento. Tente novamente em instantes.', 409)
    }

    return sendError(res, 'Erro ao processar candidatura. Tente novamente.', 500)
  } finally {
    conn.release()
  }
}
