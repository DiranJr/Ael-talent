-- ============================================================================
-- A&L Talent — Migration 005: Índice único em candidate.email1
-- Data: 2026-08-26 (Homologação Local)
-- Finalidade: Fecha uma condição de corrida real encontrada em homologação —
--   dois cadastros simultâneos (duplo clique / reenvio) com o mesmo e-mail
--   passavam ambos pela checagem "já existe?" antes de qualquer um comitar,
--   resultando em 2 candidatos com o mesmo e-mail. O índice único faz o banco
--   ser a fonte final de verdade; o backend (server/routes/talentPool.js e
--   server/routes/apply.js) já trata o erro de entrada duplicada de forma
--   graciosa, devolvendo a mesma mensagem de "e-mail já cadastrado".
--
-- Pré-requisito já validado nesta base: nenhum e-mail duplicado ou vazio em
-- `candidate.email1` no momento da criação desta migração. Se isso não for
-- verdade em outro ambiente, a migração falha alto e claro (não corrompe
-- dados) — resolva as duplicatas manualmente antes de tentar novamente.
--
-- Idempotente: seguro executar mais de uma vez.
-- ============================================================================

SET @idx_exists := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'candidate' AND INDEX_NAME = 'idx_candidate_email1_unique'
);
SET @sql := IF(@idx_exists = 0,
  'ALTER TABLE `candidate` ADD UNIQUE INDEX `idx_candidate_email1_unique` (`email1`)',
  'SELECT "idx_candidate_email1_unique já existe, nada a fazer" AS status'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Verificação:
-- SHOW INDEX FROM candidate WHERE Key_name = 'idx_candidate_email1_unique';
