// client
// client/src/js/utils.ts
import type { TerminalSettings } from '../types/config.d'
import { isCssColor } from './css-color.js'

export const defaultSettings: TerminalSettings = {
  cursorBlink: true,
  scrollback: 10000,
  tabStopWidth: 8,
  bellStyle: 'sound',
  fontSize: 14,
  fontFamily: 'courier-new, courier, monospace',
  letterSpacing: 0,
  lineHeight: 1,
  logLevel: 'info',
  clipboardAutoSelectToCopy: true,
  clipboardEnableMiddleClickPaste: true,
  clipboardEnableKeyboardShortcuts: true,
  keyboardCapture: {
    captureEscape: false,
    captureCtrlB: false,
    customCaptureKeys: []
  },
  shiftEnterNewline: false,
  promptSounds: {
    enabled: false,
    severities: {
      info: true,
      warning: true,
      error: true,
      success: true
    }
  },
  themeName: 'Default',
  customTheme: null
}

export function validateNumber(
  value: number | string,
  min: number,
  max: number,
  defaultValue: number
): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (Number.isNaN(num) || num < min || num > max) {
    return defaultValue
  }
  return num
}

export function isObject(item: unknown): item is Record<string, unknown> {
  return item !== null && typeof item === 'object' && !Array.isArray(item)
}

export function mergeDeep<T, U extends Record<string, unknown>>(
  target: T,
  source: U
): T & U {
  const output: Record<string, unknown> = {
    ...(target as unknown as Record<string, unknown>)
  }
  if (isObject(target) && isObject(source)) {
    Object.keys(source).forEach((key) => {
      const sVal = (source as Record<string, unknown>)[key]
      const tVal = (target as unknown as Record<string, unknown>)[key]
      if (isObject(sVal)) {
        if (!(key in (target as Record<string, unknown>))) {
          output[key] = sVal
        } else {
          output[key] = mergeDeep(
            isObject(tVal) ? (tVal as Record<string, unknown>) : {},
            sVal as Record<string, unknown>
          )
        }
      } else {
        output[key] = sVal
      }
    })
  }
  return output as T & U
}

export function formatDate(date: Date): string {
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} @ ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`
}

export function validateBellStyle(
  value: string,
  defaultValue: 'sound' | 'none' = 'sound'
): 'sound' | 'none' {
  return ['sound', 'none'].includes(value)
    ? (value as 'sound' | 'none')
    : defaultValue
}

export function sanitizeColor(color: string): string | null {
  return isCssColor(color) ? color : null
}

export function clearBasicAuthCookie(): void {
  document.cookie = 'basicauth=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/'
}

export function getBasicAuthCookie(): { host?: string; port?: number } | null {
  const cookies = document.cookie.split(';')
  for (const raw of cookies) {
    const cookie = raw.trim()
    if (cookie.startsWith('basicauth=')) {
      try {
        const parsed = JSON.parse(
          decodeURIComponent(cookie.substring('basicauth='.length))
        ) as {
          host?: string
          port?: number
        }
        return parsed
      } catch (e) {
        console.error(
          'getBasicAuthCookie: Failed to parse basicauth cookie:',
          e
        )
        return null
      }
    }
  }
  return null
}

export function validatePrivateKey(key: string): boolean {
  // Be inclusive of common key formats used by OpenSSH and PKCS#1/PKCS#8
  // Accepts: OPENSSH PRIVATE KEY, RSA/EC/DSA PRIVATE KEY, and generic PRIVATE KEY
  const text = String(key || '').trim()
  if (!text.startsWith('-----BEGIN') || !text.includes('PRIVATE KEY-----'))
    return false

  const patterns: RegExp[] = [
    // OpenSSH format
    /^-----BEGIN OPENSSH PRIVATE KEY-----[\s\S]+-----END OPENSSH PRIVATE KEY-----\s*$/m,
    // PKCS#8 generic
    /^-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----\s*$/m,
    // PKCS#1 RSA
    /^-----BEGIN RSA PRIVATE KEY-----[\s\S]+-----END RSA PRIVATE KEY-----\s*$/m,
    // EC and DSA
    /^-----BEGIN EC PRIVATE KEY-----[\s\S]+-----END EC PRIVATE KEY-----\s*$/m,
    /^-----BEGIN DSA PRIVATE KEY-----[\s\S]+-----END DSA PRIVATE KEY-----\s*$/m
  ]
  return patterns.some((re) => re.test(text))
}

type PrivateKeyFormat = 'OPENSSH' | 'PKCS8' | 'PKCS1-RSA' | 'EC' | 'DSA'

const PEM_BLOCK_PATTERNS: ReadonlyArray<{
  type: PrivateKeyFormat
  re: RegExp
}> = [
  {
    type: 'OPENSSH',
    re: /-----BEGIN OPENSSH PRIVATE KEY-----(?<body>[\s\S]+?)-----END OPENSSH PRIVATE KEY-----/m
  },
  {
    type: 'PKCS8',
    re: /-----BEGIN PRIVATE KEY-----(?<body>[\s\S]+?)-----END PRIVATE KEY-----/m
  },
  {
    type: 'PKCS1-RSA',
    re: /-----BEGIN RSA PRIVATE KEY-----(?<body>[\s\S]+?)-----END RSA PRIVATE KEY-----/m
  },
  {
    type: 'EC',
    re: /-----BEGIN EC PRIVATE KEY-----(?<body>[\s\S]+?)-----END EC PRIVATE KEY-----/m
  },
  {
    type: 'DSA',
    re: /-----BEGIN DSA PRIVATE KEY-----(?<body>[\s\S]+?)-----END DSA PRIVATE KEY-----/m
  }
]

// The first PEM private key block in the text: its type and base64 body
function findPemBlock(
  text: string
): { type: PrivateKeyFormat; body: string } | null {
  for (const { type, re } of PEM_BLOCK_PATTERNS) {
    const body = re.exec(text)?.groups?.['body']
    if (body != null && body !== '') {
      return { type, body }
    }
  }
  return null
}

// Decode base64 with atob, or Buffer outside the browser; null if neither
// exists or the input is not base64
function decodeBase64(b64: string): Uint8Array | null {
  try {
    if (typeof atob === 'function') {
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.codePointAt(i) ?? 0
      return bytes
    }
    const B = (
      globalThis as unknown as {
        Buffer?: { from: (s: string, enc: string) => Uint8Array }
      }
    )['Buffer']
    if (B === undefined) {
      return null
    }
    const buf = B.from(b64, 'base64')
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  } catch {
    return null
  }
}

/**
 * Deep validation of private keys.
 * Phase 1: header/footer regex (handled by validatePrivateKey).
 * Phase 2: parse the block payload to ensure it is structurally valid.
 * - OPENSSH: base64 decodes to content starting with "openssh-key-v1\0"
 * - PKCS#1/8/EC/DSA: base64 decodes to DER starting with 0x30 (SEQUENCE)
 */
export function validatePrivateKeyDeep(
  key: string
): { format: PrivateKeyFormat } | null {
  const text = String(key || '').trim()
  // Identify block type and extract base64 body
  const block = findPemBlock(text)
  if (block === null) return null

  const bytes = decodeBase64(block.body.replace(/\s+/g, ''))
  if (bytes === null) return null

  if (block.type === 'OPENSSH') {
    // OpenSSH keys start with magic: "openssh-key-v1\0"
    const magic = 'openssh-key-v1\0'
    const prefix = new TextDecoder().decode(bytes.slice(0, magic.length))
    if (prefix === magic) return { format: 'OPENSSH' }
    return null
  }

  // DER should start with SEQUENCE (0x30). A light check that avoids full
  // ASN.1 parsing.
  if (bytes.length >= 2 && bytes[0] === 0x30) {
    return { format: block.type }
  }
  return null
}
