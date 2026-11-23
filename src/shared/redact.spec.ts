import { describe, expect, it } from 'vitest'
import { redactText } from './redact'

describe('redactText（落盘前脱敏）', () => {
  it('抹掉 key=value / key: value 形态的凭据', () => {
    expect(redactText('password=hunter2 host=1.2.3.4')).not.toContain('hunter2')
    expect(redactText('token: abc123')).not.toContain('abc123')
    expect(redactText('Authorization: Bearer xyz')).not.toContain('xyz')
    expect(redactText('private_key=~/id_rsa')).not.toContain('id_rsa')
  })

  it('抹掉连接串里的 user:pass@', () => {
    const out = redactText('connect sftp://deploy:s3cret@example.com:22 failed')
    expect(out).not.toContain('s3cret')
    expect(out).toContain('***@example.com')
  })

  it('整段抹掉 PEM 私钥', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----'
    const out = redactText(`load key ok\n${pem}\nnext`)
    expect(out).not.toContain('MIIEow')
    expect(out).toContain('next')
  })

  it('无敏感内容的普通文本保持原样', () => {
    const text = '连接超时：10.0.0.9:22 无响应'
    expect(redactText(text)).toBe(text)
    expect(redactText('')).toBe('')
  })
})