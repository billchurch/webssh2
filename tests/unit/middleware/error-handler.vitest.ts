// tests/unit/middleware/error-handler.vitest.ts
// The final error handler: status choice, generic body, partial answers

import { describe, expect, it, vi } from 'vitest'
import type { Request, Response } from 'express'
import {
  createFinalErrorHandler,
  resolveErrorStatus
} from '../../../app/middleware/error-handler.middleware.js'

const fakeResponse = (headersSent: boolean): Response => {
  const res = {
    headersSent,
    destroy: vi.fn(),
    end: vi.fn(),
    send: vi.fn(),
    type: vi.fn(),
    status: vi.fn()
  }
  res.status.mockReturnValue(res)
  res.type.mockReturnValue(res)
  return res as unknown as Response
}

const req = { method: 'GET', path: '/ssh/x', ip: undefined } as unknown as Request

describe('final error handler', () => {
  it('keeps a 4xx or 5xx the error carries and uses 500 otherwise', () => {
    expect(resolveErrorStatus(Object.assign(new Error('x'), { status: 400 }))).toBe(400)
    expect(resolveErrorStatus(Object.assign(new Error('x'), { statusCode: 503 }))).toBe(503)
    expect(resolveErrorStatus(Object.assign(new Error('x'), { status: 302 }))).toBe(500)
    expect(resolveErrorStatus('nope')).toBe(500)
  })

  it('answers with the status text only', () => {
    const log = vi.fn()
    const res = fakeResponse(false)
    createFinalErrorHandler({ logHttpRequestError: log })(new Error('secret detail'), req, res, vi.fn())
    expect(res.status).toHaveBeenCalledWith(500)
    expect(res.send).toHaveBeenCalledWith('Internal Server Error')
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 500, detail: 'secret detail' }))
  })

  it('aborts an answer that was partly sent', () => {
    const res = fakeResponse(true)
    createFinalErrorHandler({ logHttpRequestError: vi.fn() })(new Error('x'), req, res, vi.fn())
    expect(res.destroy).toHaveBeenCalled()
    expect(res.end).not.toHaveBeenCalled()
  })
})
