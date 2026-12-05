const MAX_DIAGNOSTIC_MESSAGE_LENGTH = 240

const sensitiveAssignment = /((?:[a-z0-9_-]*[_-])?(?:api[_-]?(?:key|secret)|secret|password|credential|credentials|authorization|cookie|set-cookie|x-csrf-token|csrf(?:[_-]?token)?|access[_-]?token|refresh[_-]?token|token)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}]+)/gi
const unsafeScalarCharacters = /[^a-zA-Z0-9_.-]/g
const databaseUrl = /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|rediss):\/\/[^\s"'<>]+/gi
const safeProviderCodes = new Set(['E_UPLOAD', 'E_STREAM'])

function safeLabel(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value)
  if (typeof value !== 'string' || !value.trim()) return fallback
  const label = value.replace(unsafeScalarCharacters, '').slice(0, 64)
  return label || fallback
}

function safeMessage(error) {
  const message = typeof error === 'string' ? error : error?.message
  if (typeof message !== 'string') return 'Non-Error rejection'

  return message
    .replace(/\bBearer\s+[a-zA-Z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(databaseUrl, '[DATABASE_URL]')
    .replace(sensitiveAssignment, '$1[REDACTED]')
    .replace(/(?:https?|cloudinary):\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, MAX_DIAGNOSTIC_MESSAGE_LENGTH)
}

function safeProviderCode(error) {
  const value = error?.providerCode ?? error?.code ?? error?.error?.code
  return typeof value === 'string' && safeProviderCodes.has(value) ? value : null
}

function safeHttpStatus(error) {
  const value = error?.http_code ?? error?.statusCode ?? error?.status
  const status = typeof value === 'number' ? value : typeof value === 'string' && /^\d{3}$/.test(value) ? Number(value) : null
  return Number.isInteger(status) && status >= 100 && status <= 599 ? status : null
}

export function safeErrorDiagnostics(error) {
  return {
    name: safeLabel(error?.name, 'NonErrorRejection'),
    message: safeMessage(error),
    httpStatus: safeHttpStatus(error),
    providerCode: safeProviderCode(error),
  }
}
