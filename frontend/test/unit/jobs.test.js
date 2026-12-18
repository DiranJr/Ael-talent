import { describe, expect, it } from 'vitest'
import { isJobPublished, parseJobId } from '../../src/utils/jobs.js'

describe('parseJobId — ID de vaga vindo da URL', () => {
  it('aceita inteiros positivos em dígitos', () => {
    expect(parseJobId('1')).toBe('1')
    expect(parseJobId('42')).toBe('42')
    expect(parseJobId('007')).toBe('7')
    expect(parseJobId(15)).toBe('15')
  })

  it('recusa valores que não são um ID numérico', () => {
    for (const raw of [
      undefined,
      null,
      '',
      '0',
      '-1',
      '1.5',
      ' 1',
      '1 ',
      '1e3',
      '0x10',
      'abc',
      '1abc',
      '"><img src=x onerror=alert(1)>',
      '1" onmouseover="alert(1)',
      '12345678901',
      {},
      [],
      Number.NaN,
      -3,
    ]) {
      expect(parseJobId(raw), String(raw)).toBeNull()
    }
  })
})

describe('isJobPublished — regra "Publicada" do portal', () => {
  it('usa is_published do servidor quando presente', () => {
    expect(isJobPublished({ is_published: true, status: 'On Hold' })).toBe(true)
    expect(isJobPublished({ is_published: false, status: 'Active-Share' })).toBe(false)
    expect(isJobPublished({ is_published: 1 })).toBe(true)
    expect(isJobPublished({ is_published: 0, status: 'Active-Share' })).toBe(false)
  })

  it('sem is_published aplica a mesma regra do servidor', () => {
    expect(isJobPublished({ status: 'Active-Share' })).toBe(true)
    expect(isJobPublished({ status: 'Active-Share', public: 0 })).toBe(true)
    expect(isJobPublished({ status: 'Active', public: 1 })).toBe(true)
    expect(isJobPublished({ status: 'Active', public: '1', is_admin_hidden: 0 })).toBe(true)
    expect(isJobPublished({ status: 'Active', public: 1, is_admin_hidden: 1 })).toBe(false)
    expect(isJobPublished({ status: 'Active', public: 0 })).toBe(false)
    expect(isJobPublished({ status: 'Active' })).toBe(false)
    // "public" marcado não basta fora do status Active
    expect(isJobPublished({ status: 'On Hold', public: 1 })).toBe(false)
    expect(isJobPublished({ status: 'Closed', public: 1 })).toBe(false)
    expect(isJobPublished({ status: 'Upcoming', public: 1 })).toBe(false)
  })

  it('sem vaga não é publicada', () => {
    expect(isJobPublished(null)).toBe(false)
    expect(isJobPublished(undefined)).toBe(false)
  })
})
