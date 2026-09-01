-- ============================================================================
-- A&L Talent — Migration 003: Introdução do nível Super Administrador (900)
-- Data: 2026-08-26
-- Finalidade: A gestão de usuários (/api/admin/users) passou a exigir
--   access_level >= 900 (Super Administrador), separado do Administrador
--   comum (500). Sem esta migração, NINGUÉM terá acesso ao módulo "Equipe &
--   Acessos" após o deploy — promova ao menos uma conta responsável.
--
-- Por padrão promove o usuário "admin" (conta principal). Ajuste o
-- user_name abaixo se a conta responsável pelo RH tiver outro login.
-- ============================================================================

UPDATE `user`
SET `access_level` = 900,
    `title` = 'Super Administrador'
WHERE `user_name` = 'admin';

-- Verificação:
-- SELECT user_id, user_name, access_level, title FROM user ORDER BY access_level DESC;
