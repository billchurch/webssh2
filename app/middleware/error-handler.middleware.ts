// app/middleware/error-handler.middleware.ts
// The application's last error handler: one structured record, a generic answer

import { STATUS_CODES } from 'node:http'
import type { ErrorRequestHandler } from 'express'

const MAX_DETAIL_LENGTH = 200
const MIN_CLIENT_ERROR = 400
const MAX_SERVER_ERROR = 599
const SERVER_ERROR = 500
const STATUS_TEXT: ReadonlyMap<string, string | undefined> = new Map(Object.entries(STATUS_CODES))

/** What the error handler logs about a failed request; never a stack */
export interface HttpRequestErrorRecord {
  readonly statusCode: number
  readonly errorName: string
  readonly detail: string
  readonly method: string
  readonly path: string
  readonly clientIp?: string
}

export interface FinalErrorHandlerDeps {
  readonly logHttpRequestError: (record: HttpRequestErrorRecord) => void
}

const bounded = (text: string): string =>
  text.length > MAX_DETAIL_LENGTH ? `${text.slice(0, MAX_DETAIL_LENGTH)}…` : text

/**
 * The status to answer: the 4xx or 5xx the error carries (body-parser and
 * the router set `status` on a malformed request), else 500
 * @pure
 */
export function resolveErrorStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null) {
    return SERVER_ERROR
  }
  const status: unknown = Reflect.get(error, 'status') ?? Reflect.get(error, 'statusCode')
  return typeof status === 'number' && status >= MIN_CLIENT_ERROR && status <= MAX_SERVER_ERROR
    ? status
    : SERVER_ERROR
}

const describeError = (error: unknown): { readonly name: string; readonly detail: string } =>
  error instanceof Error
    ? { name: bounded(error.name), detail: bounded(error.message) }
    : { name: 'UnknownError', detail: '' }

/**
 * Register last. Express would otherwise print the error's stack to stderr,
 * outside the structured log; this writes one bounded record instead (the
 * formatter escapes it) and answers with the status text only.
 */
export function createFinalErrorHandler(deps: FinalErrorHandlerDeps): ErrorRequestHandler {
  return (error: unknown, req, res, _next) => {
    const statusCode = resolveErrorStatus(error)
    const { name, detail } = describeError(error)
    deps.logHttpRequestError({
      statusCode,
      errorName: name,
      detail,
      method: bounded(req.method),
      path: bounded(req.path),
      ...(req.ip === undefined ? {} : { clientIp: req.ip })
    })

    if (res.headersSent) {
      // Part of the answer is out: abort it rather than make it look whole
      res.destroy()
      return
    }
    res.status(statusCode).type('text/plain').send(STATUS_TEXT.get(String(statusCode)) ?? 'Error')
  }
}
