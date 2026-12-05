// tests/integration/header-replacement-patterns.vitest.ts
// `$` replacement patterns in ?header= reach the page's config block as
// literal text: the block stays one valid JSON document and the host lock
// of /ssh/host/:host is kept.

import { describe, it, expect } from 'vitest'
import request from 'supertest'
import { createAppAsync } from '../../app/app.js'
import { createDefaultConfig } from '../../app/config/config-processor.js'
import {
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../test-constants.js'

const CONFIG_BLOCK = /<script[^>]*id="webssh2-config"[^>]*>([\s\S]*?)<\/script>/g
const PATTERNS = ['$&', '$`', "$'", '$1', '$$']

const app = createAppAsync(createDefaultConfig(TEST_SESSION_SECRET_VALID)).app

const configBlocks = (html: string): string[] =>
  [...html.matchAll(CONFIG_BLOCK)].map((match) => match[1] ?? '')

describe('?header= with replacement patterns', () => {
  it.each(PATTERNS)('keeps the host lock and the header text literal for %s', async (pattern) => {
    const header = `${pattern}SPOOFED${pattern}`
    const res = await request(app)
      .get(`/ssh/host/${TEST_SSH.HOST}`)
      .query({ header })
      .auth(TEST_USERNAME, TEST_PASSWORD)
      .expect(200)

    const blocks = configBlocks(res.text)
    expect(blocks).toHaveLength(1)
    const config = JSON.parse(blocks[0] ?? '') as Record<string, unknown>
    expect(config).toMatchObject({
      connectionMode: 'host-locked',
      lockedHost: TEST_SSH.HOST,
      header: { text: header }
    })
  })

  it.each(PATTERNS)('serves /ssh/ with one valid config block for %s', async (pattern) => {
    const header = `${pattern}SPOOFED`
    const res = await request(app).get('/ssh/').query({ header }).expect(200)

    const blocks = configBlocks(res.text)
    expect(blocks).toHaveLength(1)
    expect(JSON.parse(blocks[0] ?? '')).toMatchObject({ header: { text: header } })
  })
})
