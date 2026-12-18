-- ============================================================================
-- A&L Talent — Dados FICTÍCIOS para o banco de testes descartável (CI e local)
--
-- NUNCA execute este arquivo em produção: ele define a senha da conta "admin"
-- como "admin" e cria contas de homologação com senhas conhecidas.
--
-- Pré-requisito: schema do OpenCATS + migrações 001 a 006 já aplicados.
-- Usado por .github/workflows/ci.yml e por frontend/test/fixtures/README.md.
-- ============================================================================

-- Conta principal das suítes (MD5 legado do OpenCATS; o primeiro login migra para Bcrypt)
UPDATE `user` SET `password` = MD5('admin') WHERE `user_name` = 'admin';

-- Departamentos (categorias elegíveis do portal)
INSERT INTO `company_department` (`name`, `company_id`, `date_created`, `created_by`) VALUES
  ('Administrativo', 2, NOW(), 1),
  ('Engenharia', 2, NOW(), 1),
  ('Operacional', 2, NOW(), 1),
  ('Segurança do Trabalho', 2, NOW(), 1),
  ('Meio Ambiente', 2, NOW(), 1),
  ('Recursos Humanos', 2, NOW(), 1),
  ('Suprimentos', 2, NOW(), 1);

-- Contas de homologação usadas pelos testes em navegador (senhas em Bcrypt).
-- is_test_user = 0: a tela "Equipe & Acessos" oculta contas de teste, e o E2E precisa vê-las.
INSERT INTO `user` (`user_name`, `password`, `access_level`, `first_name`, `last_name`, `email`, `is_active`, `can_change_password`, `is_test_user`) VALUES
  ('recrutador.homolog', '$2b$10$CGcYMyN6FRTi00cJIfYkQex1thjFl0IFEcA27hBq1388nwf8Ar5P6', 200, 'Recrutador', 'Homolog', 'recrutador.homolog@example.invalid', 1, 1, 0),
  ('admin500.homolog', '$2b$10$FvY8DbqI8.1BOCCXkeYi0u.eeAFy5wrEL44PxK5oU.7/eeQzjTTUK', 500, 'Admin500', 'Homolog', 'admin500.homolog@example.invalid', 1, 1, 0),
  ('superadmin.homolog', '$2b$10$S52eiCGgcKA604yfZWGdsOjgtdHnnTuXwR9bh13Tvmk1jyeZY6lgW', 900, 'SuperAdmin', 'Homolog', 'superadmin.homolog@example.invalid', 1, 1, 0);

-- A vaga de exemplo do schema passa a ter departamento e recrutador
UPDATE `joborder` SET `company_department_id` = (SELECT MIN(`company_department_id`) FROM `company_department`), `recruiter` = 1 WHERE `joborder_id` = 1;
