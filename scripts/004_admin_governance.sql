-- ============================================================================
-- A&L Talent — Migration 004: Governança de Contas Administrativas
-- Data: 2026-08-26
-- Finalidade:
--   1) Permitir DESATIVAR uma conta de RH sem excluí-la (soft-delete),
--      distinto do DELETE definitivo já existente.
--   2) Permitir REVOGAÇÃO de sessão: quando a senha ou o nível de acesso de
--      um usuário muda, `credentials_changed_at` é atualizado e o middleware
--      de autenticação passa a invalidar tokens emitidos antes dessa data —
--      mesmo que o token JWT-like ainda não tenha expirado (janela de até 24h).
--
-- Idempotente: seguro executar mais de uma vez (usa IF NOT EXISTS / checagem
-- de coluna). Não remove nem altera dados de usuários existentes.
-- ============================================================================

SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'is_active'
);
SET @sql := IF(@col_exists = 0,
  'ALTER TABLE `user` ADD COLUMN `is_active` TINYINT(1) NOT NULL DEFAULT 1 AFTER `access_level`',
  'SELECT "is_active já existe, nada a fazer" AS status'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @col_exists := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'credentials_changed_at'
);
SET @sql := IF(@col_exists = 0,
  'ALTER TABLE `user` ADD COLUMN `credentials_changed_at` DATETIME NULL DEFAULT NULL AFTER `is_active`',
  'SELECT "credentials_changed_at já existe, nada a fazer" AS status'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Verificação:
-- SELECT user_id, user_name, access_level, is_active, credentials_changed_at FROM user ORDER BY user_id;
