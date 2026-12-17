/**
 * A&L Talent — HTML seguro para a descrição de vagas
 *
 * Vagas criadas no OpenCATS podem trazer formatação em HTML. Apenas as tags de
 * texto abaixo são mantidas, recriadas sem nenhum atributo; scripts, eventos,
 * imagens, links e estilos são descartados (o texto dos links é preservado).
 */

const ALLOWED_TAGS = new Set(
  'P BR B STRONG I EM U S UL OL LI H1 H2 H3 H4 H5 H6 DIV SPAN BLOCKQUOTE HR TABLE THEAD TBODY TR TH TD'.split(' ')
)
const DROPPED_TAGS = new Set(
  'SCRIPT STYLE TEMPLATE IFRAME OBJECT EMBED NOSCRIPT SVG MATH TITLE TEXTAREA SELECT XMP NOEMBED NOFRAMES'.split(' ')
)

function copyAllowed(source, target, doc) {
  for (const node of source.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      target.appendChild(doc.createTextNode(node.data))
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = node.nodeName.toUpperCase()
      if (DROPPED_TAGS.has(tag)) continue
      if (ALLOWED_TAGS.has(tag)) copyAllowed(node, target.appendChild(doc.createElement(tag)), doc)
      else copyAllowed(node, target, doc)
    }
  }
}

export function sanitizeHtml(html) {
  // DOMParser gera um documento inerte: nada é executado nem baixado na leitura
  const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html')
  const clean = doc.createElement('div')
  copyAllowed(doc.body, clean, doc)
  return clean.innerHTML
}
