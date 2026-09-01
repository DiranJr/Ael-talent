# Checklist de Homologação — A&L Talent (Produção)

Checklist operacional para validar manualmente antes (e logo depois) de cada liberação em produção. Complementa — não substitui — as suítes automatizadas (`npm run test:all` no diretório `frontend/`).

**Como usar:** percorra cada item em ambiente de staging/produção real (não local), marcando com a data e quem validou. Um item não marcado é um bloqueador até ser resolvido ou formalmente aceito como pendência conhecida.

---

## Portal público

- [ ] Visualizar lista de vagas abertas (`/#/jobs`)
- [ ] Abrir o detalhe de uma vaga
- [ ] Cadastrar candidato no Banco de Talentos (6 etapas completas)
- [ ] Consentimento LGPD é obrigatório — cadastro não avança sem marcar o checkbox
- [ ] Entrar no Banco de Talentos via candidatura direta a uma vaga (`/apply`)
- [ ] Autenticar candidato já cadastrado (Área do Candidato)
- [ ] Alterar dados do perfil autenticado
- [ ] Enviar currículo (primeiro upload)
- [ ] Substituir currículo já existente
- [ ] Candidatar-se a uma vaga a partir do portal autenticado
- [ ] Recuperar senha (e-mail com código de 6 dígitos chega via Brevo)
- [ ] Acessar `/#/privacidade` e ler a Política de Privacidade

## RH (Recrutador / Administrador)

- [ ] Login no painel (`/#/admin/login`)
- [ ] Visualizar lista de candidatos e triagem
- [ ] Visualizar/baixar currículo de um candidato (o link deve funcionar dentro do prazo de ~3 min)
- [ ] Criar vaga
- [ ] Editar vaga
- [ ] Pausar/encerrar vaga
- [ ] Alterar status de uma candidatura no pipeline
- [ ] Acessar e buscar no Banco de Talentos
- [ ] Recrutador (nível 200) **não** vê o menu "Equipe & Acessos"
- [ ] Administrador comum (nível 500) **não** vê o menu "Equipe & Acessos"

## Super Administrador

- [ ] Visualizar a lista da equipe (`/#/admin/users`)
- [ ] Criar novo usuário (Recrutador, Administrador ou Super Admin)
- [ ] Editar usuário existente
- [ ] Alterar o nível de acesso de um usuário
- [ ] Desativar um usuário (login da conta desativada deve ser recusado)
- [ ] Reativar um usuário desativado
- [ ] Confirmar que uma conta Administrador comum recebe 403 ao tentar acessar `/api/admin/users`
- [ ] Super Admin não consegue desativar/rebaixar a própria conta

## Segurança

- [ ] Candidato A não consegue acessar dados do Candidato B (perfil ou currículo)
- [ ] Visitante não autenticado não baixa currículo de nenhum candidato
- [ ] Candidato autenticado não acessa nenhuma rota `/api/admin/*`
- [ ] Administrador comum recebe 403 em `/api/admin/users` (gestão de usuários é exclusiva do Super Admin)
- [ ] Token de sessão expirado é recusado (401) em qualquer rota protegida
- [ ] Token de download temporário de um anexo não funciona para baixar outro anexo
- [ ] Token de download temporário expira após ~3 minutos
- [ ] Alterar a senha ou o nível de acesso de um usuário invalida imediatamente sessões antigas dessa conta
- [ ] `NODE_ENV=production` está definido no servidor (o processo recusa iniciar sem isso — ver `server/index.js`)
- [ ] `SESSION_SECRET` e `ADMIN_SESSION_SECRET` são valores fortes e únicos (não os do `.env.example`)

## Infraestrutura

- [ ] `GET /api/health` responde `{"status":"ok"}` sem expor stack trace, host interno ou segredo
- [ ] HTTPS ativo com certificado válido
- [ ] Backup automatizado configurado (ver `docs/BACKUP-RESTAURACAO.md`)
- [ ] Script de promoção do Super Admin (`scripts/003_promote_super_admin.sql`) e a migração de governança (`scripts/004_admin_governance.sql`) foram aplicados no banco de produção

---

## Registro de execução

| Data | Ambiente | Executado por | Resultado | Observações |
|---|---|---|---|---|
| | | | | |
