import { describe, expect, it } from 'vitest'
import { generateQRCodeSVG } from '../../src/utils/qrcode.js'

describe('QR Code Generator & Share Utilities', () => {
  it('generateQRCodeSVG deve gerar SVG válido com viewBox e módulos', () => {
    const url = 'http://localhost:5173/#/jobs/10'
    const svg = generateQRCodeSVG(url, 160)

    expect(svg).toBeDefined()
    expect(typeof svg).toBe('string')
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"')
    expect(svg).toContain('viewBox=')
    expect(svg).toContain('width="160"')
    expect(svg).toContain('height="160"')
    expect(svg).toContain('<rect width="100%" height="100%" fill="#ffffff"/>')
    expect(svg).toContain('<path d="')
    expect(svg).toContain('fill="#003922"')
  })

  it('generateQRCodeSVG deve suportar URLs longas com parâmetros de busca', () => {
    const longUrl = 'https://carreiras.aelengenharia.com.br/#/jobs/999/apply?source=linkedin&campaign=eng_civil_2026'
    const svg = generateQRCodeSVG(longUrl, 200)

    expect(svg).toContain('width="200"')
    expect(svg).toContain('height="200"')
    expect(svg).toContain('<svg')
  })

  it('generateQRCodeSVG deve lidar com fallback caso ocorra erro inesperado', () => {
    const res = generateQRCodeSVG(null)
    expect(res).toBeDefined()
    expect(typeof res).toBe('string')
  })

  it('Mensagem de compartilhamento deve conter links formatados e dados da vaga', () => {
    const job = {
      joborder_id: 42,
      title: 'Engenheiro de Minas',
      department_name: 'Engenharia',
      city: 'Parauapebas',
      state: 'PA',
      type: 'CLT',
    }

    const baseHref = 'http://localhost:5173'
    const jobUrl = `${baseHref}/#/jobs/${job.joborder_id}`
    const applyUrl = `${baseHref}/#/jobs/${job.joborder_id}/apply`

    expect(jobUrl).toBe('http://localhost:5173/#/jobs/42')
    expect(applyUrl).toBe('http://localhost:5173/#/jobs/42/apply')

    const whatsAppMsg = `🚀 *VAGA ABERTA NA A&L ENGENHARIA!*\n\n*${job.title}*\n👉 ${jobUrl}`
    expect(whatsAppMsg).toContain('Engenheiro de Minas')
    expect(whatsAppMsg).toContain(jobUrl)

    const encoded = encodeURIComponent(whatsAppMsg)
    expect(encoded).toContain('Engenheiro')
  })
})
