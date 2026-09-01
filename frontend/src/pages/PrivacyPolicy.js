/**
 * A&L Talent — Política de Privacidade (LGPD)
 */

export async function renderPrivacyPolicy(params, appEl) {
  appEl.innerHTML = `
    <section style="padding-top: calc(var(--ael-header-h) + 3rem); padding-bottom: 4rem; background: var(--ael-dark-surface);">
      <div class="container" style="max-width: 760px;">
        <p style="color: var(--ael-green-accent); font-weight: 700; font-size: 0.8125rem; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 0.75rem;">
          A&L Engenharia · Portal de Carreiras
        </p>
        <h1 style="color: #ffffff; font-size: clamp(1.75rem, 4vw, 2.5rem); margin-bottom: 0.5rem;">Política de Privacidade</h1>
        <p style="color: rgba(255,255,255,0.72); font-size: 0.9375rem;">
          Última atualização: 26 de agosto de 2026 · Em conformidade com a Lei Geral de Proteção de Dados (LGPD — Lei nº 13.709/2018)
        </p>
      </div>
    </section>

    <section class="section">
      <div class="container" style="max-width: 760px;">
        <div style="display: flex; flex-direction: column; gap: 2rem; color: var(--ael-ink); font-size: 0.9375rem; line-height: 1.7;">

          <div>
            <h2 style="font-size: 1.125rem; margin-bottom: 0.5rem;">1. Quais dados coletamos</h2>
            <p style="color: var(--ael-muted); margin: 0;">
              Ao se candidatar a uma vaga ou se cadastrar no Banco de Talentos, podemos coletar: nome completo, e-mail, telefone/WhatsApp,
              CPF (quando aplicável), data de nascimento, endereço, formação acadêmica, histórico profissional, competências técnicas,
              pretensão salarial, foto de perfil (opcional) e currículo em PDF/DOC/DOCX.
            </p>
          </div>

          <div>
            <h2 style="font-size: 1.125rem; margin-bottom: 0.5rem;">2. Por que coletamos esses dados</h2>
            <p style="color: var(--ael-muted); margin: 0;">
              Utilizamos essas informações exclusivamente para conduzir processos seletivos da A&L Engenharia: triagem de candidaturas,
              avaliação de aderência a vagas, contato com candidatos e formação do Banco de Talentos para oportunidades futuras.
              Não utilizamos seus dados para finalidades comerciais nem os vendemos a terceiros.
            </p>
          </div>

          <div>
            <h2 style="font-size: 1.125rem; margin-bottom: 0.5rem;">3. Quem tem acesso aos seus dados</h2>
            <p style="color: var(--ael-muted); margin: 0;">
              Apenas a equipe de Recursos Humanos da A&L Engenharia, com acesso autenticado e individual ao painel administrativo,
              pode visualizar seus dados e currículo. Cada download de currículo exige uma sessão ativa e autorizada — não existem
              links públicos ou permanentes de acesso aos seus documentos.
            </p>
          </div>

          <div>
            <h2 style="font-size: 1.125rem; margin-bottom: 0.5rem;">4. Por quanto tempo armazenamos seus dados</h2>
            <p style="color: var(--ael-muted); margin: 0;">
              Seus dados permanecem no Banco de Talentos enquanto sua conta estiver ativa, para que possamos considerá-lo(a) em
              futuras oportunidades compatíveis com seu perfil. Você pode solicitar a exclusão da sua conta a qualquer momento
              pelo Portal do Candidato (ver seção 6).
            </p>
          </div>

          <div>
            <h2 style="font-size: 1.125rem; margin-bottom: 0.5rem;">5. Como protegemos seus dados</h2>
            <p style="color: var(--ael-muted); margin: 0;">
              Senhas são armazenadas com hash criptográfico (nunca em texto puro), currículos passam por validação de formato e
              armazenamento controlado, e o acesso ao painel administrativo é protegido por autenticação, controle de permissões
              por papel (Recrutador, Administrador e Super Administrador) e registro de atividades sensíveis.
            </p>
          </div>

          <div>
            <h2 style="font-size: 1.125rem; margin-bottom: 0.5rem;">6. Como solicitar alteração ou exclusão dos seus dados</h2>
            <p style="color: var(--ael-muted); margin: 0 0 0.75rem;">
              Você pode, a qualquer momento:
            </p>
            <ul style="color: var(--ael-muted); margin: 0 0 0.75rem; padding-left: 1.25rem; display: flex; flex-direction: column; gap: 0.35rem;">
              <li><b style="color: var(--ael-ink);">Atualizar</b> seus dados diretamente pela aba "Meu Perfil" no <a href="#/candidato" style="color: var(--ael-green-base); font-weight: 600;">Portal do Candidato</a>.</li>
              <li><b style="color: var(--ael-ink);">Substituir</b> seu currículo ou foto de perfil a qualquer momento, também pelo Portal do Candidato.</li>
              <li><b style="color: var(--ael-ink);">Solicitar a exclusão</b> da sua conta e dados pessoais, pela mesma área do Portal do Candidato.</li>
            </ul>
            <p style="color: var(--ael-muted); margin: 0;">
              Solicitações de exclusão são registradas e analisadas manualmente pela equipe de RH, pois seus dados podem estar
              vinculados a processos seletivos em andamento ou já concluídos que a A&L Engenharia precisa manter por período
              determinado para fins de auditoria e obrigações legais. Você será informado sobre o andamento da sua solicitação.
            </p>
          </div>

          <div style="background: var(--ael-surface); border: 1px solid var(--ael-line); border-radius: var(--ael-radius-md); padding: 1.25rem;">
            <h2 style="font-size: 1rem; margin-bottom: 0.5rem;">Dúvidas sobre privacidade?</h2>
            <p style="color: var(--ael-muted); margin: 0;">
              Entre em contato com a equipe de RH da A&L Engenharia pelo e-mail
              <a href="mailto:rh@aelengenharia.com.br" style="color: var(--ael-green-base); font-weight: 600;">rh@aelengenharia.com.br</a>.
            </p>
          </div>

        </div>
      </div>
    </section>
  `
}
