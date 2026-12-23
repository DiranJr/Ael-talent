-- ============================================================================
-- A&L Talent — Migration 008: níveis básicos de escolaridade no OpenCATS
-- Data: 2026-12-23
-- Finalidade:
--   O portal passou a oferecer Ensino Fundamental Incompleto, Ensino
--   Fundamental Completo e Ensino Médio Incompleto (src/utils/educationLevels.js).
--   No OpenCATS, "Escolaridade" é uma lista (Dropdown); sem estes itens o RH não
--   consegue escolhê-los na edição nativa do candidato (o valor do candidato
--   aparece, mas só para ele, como item avulso da lista).
--
-- O que muda: somente `extra_field_settings.extra_field_options` do campo
--   "Escolaridade" de candidato (data_item_type = 100). Os 4 níveis básicos
--   entram no início da lista, cada um só se ainda não existir; as opções
--   atuais (inclusive as criadas pelo RH) são mantidas, na mesma ordem.
-- O que NÃO muda: nenhum valor em `extra_field` é lido, alterado ou removido.
--   A escolaridade já gravada dos candidatos continua exatamente como está
--   (inclusive o valor antigo "Ensino Fundamental", que não é classificado
--   como completo nem incompleto).
--
-- Idempotente: seguro executar mais de uma vez (a 2ª execução não altera nada).
-- Um item já existente não é duplicado, também quando a tela de configuração do
-- OpenCATS o gravou codificado (urlencode: "Ensino+M%C3%A9dio+Completo").
-- Execute com --default-character-set=utf8mb4 (o arquivo tem "é" sem codificação).
-- Funciona com a versão anterior do portal, que não lê esta lista.
-- Reaplique se o seed 001 for executado de novo (ele recria a lista antiga).
--
-- Reversão (remove só os 3 itens novos; "Ensino Médio Completo" já existia).
-- Só funciona se os 3 itens ainda estiverem juntos, nesta ordem, no início da
-- lista (como a 008 os deixa); se o RH reordenar a lista, remova-os pelo OpenCATS:
--   UPDATE extra_field_settings
--   SET extra_field_options = REPLACE(extra_field_options,
--         'Ensino+Fundamental+Incompleto,Ensino+Fundamental+Completo,Ensino+Médio+Incompleto,', '')
--   WHERE data_item_type = 100 AND field_name = 'Escolaridade';
-- ============================================================================

-- Inseridos de trás para frente: cada um entra antes do anterior, e a ordem
-- final é Fundamental Incompleto, Fundamental Completo, Médio Incompleto, Médio Completo.
UPDATE extra_field_settings
SET extra_field_options = CONCAT('Ensino+Médio+Completo,', extra_field_options)
WHERE data_item_type = 100 AND field_name = 'Escolaridade' AND extra_field_type IN (5, 6)
  AND extra_field_options IS NOT NULL
  AND FIND_IN_SET('Ensino+Médio+Completo', extra_field_options) = 0
  AND FIND_IN_SET('Ensino+M%C3%A9dio+Completo', extra_field_options) = 0;

UPDATE extra_field_settings
SET extra_field_options = CONCAT('Ensino+Médio+Incompleto,', extra_field_options)
WHERE data_item_type = 100 AND field_name = 'Escolaridade' AND extra_field_type IN (5, 6)
  AND extra_field_options IS NOT NULL
  AND FIND_IN_SET('Ensino+Médio+Incompleto', extra_field_options) = 0
  AND FIND_IN_SET('Ensino+M%C3%A9dio+Incompleto', extra_field_options) = 0;

UPDATE extra_field_settings
SET extra_field_options = CONCAT('Ensino+Fundamental+Completo,', extra_field_options)
WHERE data_item_type = 100 AND field_name = 'Escolaridade' AND extra_field_type IN (5, 6)
  AND extra_field_options IS NOT NULL
  AND FIND_IN_SET('Ensino+Fundamental+Completo', extra_field_options) = 0;

UPDATE extra_field_settings
SET extra_field_options = CONCAT('Ensino+Fundamental+Incompleto,', extra_field_options)
WHERE data_item_type = 100 AND field_name = 'Escolaridade' AND extra_field_type IN (5, 6)
  AND extra_field_options IS NOT NULL
  AND FIND_IN_SET('Ensino+Fundamental+Incompleto', extra_field_options) = 0;

-- Verificação (esperado: a lista começa pelos 4 níveis básicos, sem repetição):
SELECT field_name, extra_field_type, extra_field_options
FROM extra_field_settings
WHERE data_item_type = 100 AND field_name = 'Escolaridade';
