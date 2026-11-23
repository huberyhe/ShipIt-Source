/**
 * 文本脱敏（跨进程共用）。
 *
 * 用在哪：上传日志落盘前（`error` / `postUpload.message`）。
 * 为什么必须有：日志要保留 30 天，而错误原文来自 FTP/SFTP 客户端与用户自定的
 * 上传后脚本，常见内容是 `password=...`、`user:pass@host`、`Authorization: ...`。
 * 产品已接受"服务器路径/错误原文入盘"，但**不接受凭据入盘**（INV-5 红线）。
 *
 * 只做保守替换：宁可多遮几个字符，也不要漏掉令牌。
 */

const PLACEHOLDER = '***'

/** `key=value` / `key: value` 形态的敏感键（值一直到空白或引号为止） */
const SENSITIVE_KEY = /\b(password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|passphrase|authorization)\b(\s*[:=]\s*)(["']?)([^\s"',;]+)/gi

/** 请求头形态：`Authorization: Bearer xxx` / `Cookie: a=b` —— 值一直到行尾都要抹掉
 *（只遮蔽第一个 token 会把 `Bearer <token>` 的 token 漏出去） */
const AUTH_HEADER = /(^|\n)(\s*(?:authorization|proxy-authorization|cookie|set-cookie)\s*[:=]\s*)([^\n]+)/gi

/** URL / 连接串里的 `user:pass@` 形态 */
const URL_CREDENTIAL = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+):([^\s/@]+)@/gi

/** PEM 私钥块整段抹掉（多行） */
const PEM_BLOCK = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g

export function redactText(raw: string): string {
  const value = String(raw ?? '')
  if (!value) return ''
  return value
    .replace(PEM_BLOCK, `-----BEGIN PRIVATE KEY-----${PLACEHOLDER}-----END PRIVATE KEY-----`)
    .replace(AUTH_HEADER, (_match, lead: string, prefix: string) => `${lead}${prefix}${PLACEHOLDER}`)
    .replace(URL_CREDENTIAL, `$1:${PLACEHOLDER}@`)
    .replace(SENSITIVE_KEY, (_match, key: string, sep: string, quote: string) => `${key}${sep}${quote}${PLACEHOLDER}`)
}