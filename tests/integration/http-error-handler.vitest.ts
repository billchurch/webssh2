// tests/integration/http-error-handler.vitest.ts
// A malformed request gets a generic answer and one structured log record;
// no stack trace reaches stderr

import { afterEach, describe, expect, it, vi } from 'vitest'
import request from 'supertest'
import { createAppAsync } from '../../app/app.js'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import { TEST_SESSION_SECRET_VALID } from '../test-constants.js'

const app = createAppAsync(createDefaultConfig(TEST_SESSION_SECRET_VALID)).app

interface Captured {
  readonly stdout: string[]
  readonly stderr: string[]
}

const recordInto = (sink: string[]) => (chunk: unknown): boolean => {
  sink.push(String(chunk))
  return true
}

const capture = (): Captured => {
  const captured: Captured = { stdout: [], stderr: [] }
  vi.spyOn(process.stdout, 'write').mockImplementation(recordInto(captured.stdout))
  vi.spyOn(process.stderr, 'write').mockImplementation(recordInto(captured.stderr))
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    captured.stderr.push(args.map(String).join(' '))
  })
  return captured
}

const errorRecords = (lines: readonly string[]): Array<Record<string, unknown>> =>
  lines
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((record) => record['event'] === 'error')

afterEach(() => {
  vi.restoreAllMocks()
})

describe('final error handler', () => {
  it('answers a malformed JSON body with 400 and one structured record', async () => {
    const captured = capture()
    const res = await request(app)
      .post('/ssh')
      .set('Content-Type', 'application/json')
      .send('!\n{"event":"auth_ok"}\n')

    expect(res.status).toBe(400)
    expect(res.text).toBe('Bad Request')
    expect(res.text).not.toContain('SyntaxError')
    expect(captured.stderr.join('')).not.toContain('    at ')
    const records = errorRecords(captured.stdout)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ level: 'warn', status: 'failure', details: { statusCode: 400 } })
    expect(JSON.stringify(records[0])).not.toContain('node_modules')
  })

  it('answers an undecodable route parameter with 400 and no stack trace', async () => {
    const captured = capture()
    const res = await request(app).get('/ssh/host/%E0%A4%A')

    expect(res.status).toBe(400)
    expect(captured.stderr.join('')).not.toContain('    at ')
    expect(errorRecords(captured.stdout)).toHaveLength(1)
  })
})
