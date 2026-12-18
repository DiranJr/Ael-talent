-- ============================================================================
-- A&L Talent — Migration 007: Áreas de Interesse e CNH como texto no OpenCATS
-- Data: 2026-12-18
-- Finalidade:
--   O portal grava "Area de Interesse" e "CNH" com várias opções na MESMA linha
--   de `extra_field`, separadas por "; " (ex.: "Engenharia; Meio Ambiente").
--   No OpenCATS esses campos eram "Dropdown List" (tipo 5), que só aceita UMA
--   opção: o valor múltiplo aparecia como item extra da lista e, quando o RH
--   escolhia qualquer opção na edição nativa do candidato, todas as outras
--   categorias do candidato eram substituídas por esse único valor, sem aviso.
--   Como "Text Box" (tipo 1) o OpenCATS mostra e regrava o valor inteiro, e o RH
--   pode incluir/retirar itens mantendo o separador "; ".
--
-- O que muda: somente `extra_field_settings.extra_field_type` desses 2 campos
--   de candidato (data_item_type = 100), e só quando ainda são lista/rádio.
-- O que NÃO muda: nenhum valor em `extra_field` é lido, alterado ou removido;
--   `extra_field_options` é preservado (o portal continua lendo dele a lista
--   oficial de áreas). Cadastros antigos de valor único seguem válidos.
--
-- Idempotente: seguro executar mais de uma vez (a 2ª execução não altera nada).
-- Reaplique se o seed 001 for executado de novo (ele recria os campos como lista).
--
-- Reversão (volta ao comportamento anterior, sem perda de dados):
--   UPDATE extra_field_settings SET extra_field_type = 5
--   WHERE data_item_type = 100 AND field_name IN ('Area de Interesse', 'CNH')
--     AND extra_field_type = 1;
-- ============================================================================

UPDATE extra_field_settings
SET extra_field_type = 1
WHERE data_item_type = 100
  AND field_name IN ('Area de Interesse', 'CNH')
  AND extra_field_type IN (5, 6);

SELECT ROW_COUNT() AS campos_convertidos;

-- Verificação (esperado: extra_field_type = 1 nas 2 linhas):
-- SELECT field_name, extra_field_type FROM extra_field_settings
-- WHERE data_item_type = 100 AND field_name IN ('Area de Interesse', 'CNH');
