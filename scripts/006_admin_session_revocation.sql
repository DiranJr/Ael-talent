-- ============================================================================
-- A&L Talent — Migration 006: Revogação persistente de sessões do RH
-- Data: 2026-12-18
-- Finalidade: O logout do painel do RH invalida o token na hora. Até aqui a
--   lista de tokens encerrados ficava só na memória da API: ao reiniciar o
--   container, um token encerrado voltava a ser aceito até expirar (24h).
--   Esta tabela guarda o hash SHA-256 de cada token encerrado (nunca o token
--   em si) até a expiração natural dele, e sobrevive a reinicializações.
--
-- Obrigatória ANTES de subir a versão da API que a utiliza: sem a tabela, as
-- rotas do painel do RH respondem 503 (o portal do candidato não é afetado).
--
-- Idempotente e não destrutiva: só cria a tabela se ela não existir; não
-- altera nenhuma tabela do OpenCATS nem dados existentes.
-- Reversão (somente se voltar para a versão anterior da API):
--   DROP TABLE IF EXISTS `ael_admin_session_revocation`;
-- ============================================================================

CREATE TABLE IF NOT EXISTS `ael_admin_session_revocation` (
  `token_hash` CHAR(64) NOT NULL COMMENT 'SHA-256 (hex) do token encerrado',
  `user_id` INT(11) NOT NULL,
  `expires_at` DATETIME NOT NULL COMMENT 'Expiração original do token (UTC)',
  `revoked_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`token_hash`),
  KEY `idx_ael_admin_session_revocation_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Verificação:
-- SHOW CREATE TABLE ael_admin_session_revocation;
