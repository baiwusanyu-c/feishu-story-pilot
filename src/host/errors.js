/**
 * Domain error type + message sanitisation.
 *
 * A StoryPilotError carries a stable `code` the client can branch on and a user-readable
 * `message`. Unexpected errors are sanitised before crossing the RPC boundary so stacks,
 * tokens and absolute paths never leak into the UI or logs.
 */

export class StoryPilotError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{cause?: unknown, details?: Record<string, unknown>}} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'StoryPilotError';
    this.code = code;
    if (options.details) this.details = options.details;
  }
}

export const NOT_CONFIGURED_MESSAGES = Object.freeze({
  feishuProject: '飞书项目连接器尚未配置。请到「设置 → 连接器与凭证」添加并测试连接。',
  feishuDoc: '飞书云文档连接器尚未配置。请到「设置 → 连接器与凭证」添加并测试连接。',
  apifox: 'Apifox MCP 连接器尚未配置。请到「设置 → 连接器与凭证」添加并测试连接。',
  yunxiao: '云效连接器尚未配置。请到「设置 → 连接器与凭证」添加并测试连接。',
  github: 'GitHub 连接器尚未配置。请到「设置 → 连接器与凭证」添加并测试连接。',
});

const SECRET_PATTERNS = [
  // Authorization headers (with or without a Bearer prefix) are masked entirely.
  [/(authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;"']+/gi, '$1***'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer ***'],
  [/(x-mcp-token|cookie|token|secret|password|api[_-]?key)\s*[:=]\s*[^\s,;"']+/gi, '***'],
  [/(u-[A-Za-z0-9]{10,}|-t-[A-Za-z0-9]{10,})/g, '***'],
];

/** Remove token-like substrings and stack traces from a message intended for users/logs. */
export function sanitizeMessage(message, extraSecrets = []) {
  let text = String(message ?? '');
  text = text.split('\n')[0].slice(0, 500);
  for (const secret of extraSecrets) {
    if (secret && typeof secret === 'string' && secret.length >= 6) {
      text = text.split(secret).join('***');
    }
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
  return text;
}

/** Mask a credential for display: keep only the last 4 characters. */
export function credentialTail(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  return raw.length <= 4 ? '****' : raw.slice(-4);
}

export function errorMessage(error) {
  if (error instanceof StoryPilotError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
