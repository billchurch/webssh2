// tests/unit/logging/shared-log-sinks.vitest.ts
// Every logger built from the same logging configuration shares one syslog
// connection, and shutdownLogging() closes it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppStructuredLogger, shutdownLogging } from '../../../app/logger.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import type { Config } from '../../../app/types/config.js'
import { startSyslogSink, type SyslogSink } from '../../syslog-sink.js'
import { TEST_SESSION_SECRET_VALID, TEST_USERNAME } from '../../test-constants.js'

const sinks: SyslogSink[] = []

afterEach(async () => {
  shutdownLogging()
  await Promise.all(sinks.splice(0).map((sink) => sink.close()))
})

const configFor = (sink: SyslogSink): Config => {
  const base = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  return {
    ...base,
    logging: {
      ...base.logging,
      stdout: { enabled: false },
      syslog: { enabled: true, host: sink.host, port: sink.port }
    }
  }
}

describe('shared log sinks', () => {
  it('uses one syslog connection for many loggers', async () => {
    const sink = await startSyslogSink()
    sinks.push(sink)
    const config = configFor(sink)

    for (let i = 0; i < 200; i += 1) {
      const logger = createAppStructuredLogger({ namespace: 'webssh2:socket', config })
      logger.info({ event: 'auth_attempt', context: { username: `${TEST_USERNAME}${i}` } })
    }

    await vi.waitFor(() => {
      expect(sink.received().match(/auth_attempt/g)?.length ?? 0).toBeGreaterThanOrEqual(200)
    })
    expect(sink.acceptedConnections()).toBe(1)
  })

  it('shares the connection between configurations with the same sinks', async () => {
    const sink = await startSyslogSink()
    sinks.push(sink)

    createAppStructuredLogger({ config: configFor(sink) }).info({ event: 'session_init' })
    createAppStructuredLogger({ config: configFor(sink) }).info({ event: 'session_init' })

    await vi.waitFor(() => {
      expect(sink.received().match(/session_init/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    })
    expect(sink.acceptedConnections()).toBe(1)
  })

  it('closes the connection at shutdown and does not reopen it', async () => {
    const sink = await startSyslogSink()
    sinks.push(sink)
    const logger = createAppStructuredLogger({ config: configFor(sink) })
    logger.info({ event: 'session_init' })
    await vi.waitFor(() => {
      expect(sink.openConnections()).toBe(1)
    })

    expect(shutdownLogging().ok).toBe(true)

    await vi.waitFor(() => {
      expect(sink.openConnections()).toBe(0)
    })
    logger.info({ event: 'session_end' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(sink.acceptedConnections()).toBe(1)
    expect(sink.received()).not.toContain('session_end')
    expect(logger.snapshotMetrics().droppedByQueue).toBe(1)
  })
})
