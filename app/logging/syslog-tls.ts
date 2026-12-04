// app/logging/syslog-tls.ts
// TLS credentials for the syslog transport, read once when it is created

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Result } from '../types/result.js'
import { ok, err } from '../utils/result.js'

export interface SyslogTlsOptions {
  readonly enabled: boolean
  readonly caFile?: string
  readonly certFile?: string
  readonly keyFile?: string
  readonly rejectUnauthorized?: boolean
}

export interface TlsCredentials {
  readonly enabled: boolean
  readonly ca?: Buffer
  readonly cert?: Buffer
  readonly key?: Buffer
  readonly rejectUnauthorized: boolean
}

export function createTlsCredentials(options: SyslogTlsOptions | undefined): Result<TlsCredentials | undefined> {
  if (options?.enabled !== true) {
    return ok(undefined)
  }

  try {
    const credentialParts = [
      readOptionalFile(options.caFile),
      readOptionalFile(options.certFile, 'cert'),
      readOptionalFile(options.keyFile, 'key')
    ].filter((part): part is Partial<TlsCredentials> => part !== undefined)

    const credentials = credentialParts.reduce<TlsCredentials>(
      (acc, part) => ({ ...acc, ...part }),
      {
        enabled: true,
        rejectUnauthorized: options.rejectUnauthorized ?? true
      }
    )
    return ok(credentials)
  } catch (error) {
    const failure = error instanceof Error ? error : new Error('Failed to read syslog TLS credentials')
    return err(failure)
  }
}

/* eslint-disable security/detect-non-literal-fs-filename */
function readOptionalFile(
  filePath: string | undefined,
  key: 'ca' | 'cert' | 'key' = 'ca'
): Partial<TlsCredentials> | undefined {
  if (filePath === undefined) {
    return undefined
  }

  const resolved = path.resolve(filePath)
  if (!path.isAbsolute(resolved) || resolved.includes('..')) {
    throw new Error('Syslog TLS credential paths must be absolute without traversal')
  }

  const fileUrl = pathToFileURL(resolved)
  const data = fs.readFileSync(fileUrl)
  return { [key]: data }
}
/* eslint-enable security/detect-non-literal-fs-filename */
