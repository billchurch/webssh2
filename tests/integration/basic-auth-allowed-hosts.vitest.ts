// tests/integration/basic-auth-allowed-hosts.vitest.ts
// Basic Auth credentials sent with GET /ssh/host/:host are kept for the
// socket's auto-connect only when the target is allowed
// (ssh.basicAuthAllowedHosts, else ssh.host, else ssh.allowedSubnets). A
// target that is not allowed gets the page with the host prefilled and the
// manual login form, and the socket never connects with those credentials.
// Runs through the real session middleware and store.

import { describe, expect, it, vi } from 'vitest'
import type { AuthSession } from '../../app/auth/auth-utils.js'
import {
  connectSocket,
  injectedConfig,
  nextAuthRequest,
  sessionCookie,
  startHarness,
  storedSession
} from './session-socket-harness.js'
import { TEST_PASSWORD, TEST_SSH, TEST_USERNAME } from '../test-constants.js'

const OTHER_HOST = 'other.example'

describe('Basic Auth on GET /ssh/host/:host with a target that is not allowed', () => {
  it('neither stores the credentials nor auto-connects to an arbitrary host (defaults)', async () => {
    const h = await startHarness()

    const res = await h.agent.get(`/ssh/host/${OTHER_HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)

    const stored = await storedSession(h.store)
    expect(stored?.sshCredentials).toBeUndefined()
    expect(stored?.usedBasicAuth).not.toBe(true)

    // The page still serves with the host locked in and no password in it
    expect(res.text).not.toContain(TEST_PASSWORD)
    const config = injectedConfig(res.text)
    expect(config).toMatchObject({ connectionMode: 'host-locked', lockedHost: OTHER_HOST, lockedPort: 22 })
    // Only the default term, never stored host or credentials
    expect(config['ssh']).toEqual({ sshterm: 'xterm-256color' })

    // The socket asks for credentials instead of connecting
    const client = connectSocket(h.url, sessionCookie(res))
    await nextAuthRequest(client)
    expect(h.services.ssh.connect).not.toHaveBeenCalled()
  })

  it('never writes the credentials to the store, not even briefly', async () => {
    const h = await startHarness()
    const setSpy = vi.spyOn(h.store, 'set')

    await h.agent.get(`/ssh/host/${OTHER_HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)

    expect(setSpy).toHaveBeenCalled()
    for (const [, data] of setSpy.mock.calls) {
      expect(JSON.stringify(data)).not.toContain(TEST_PASSWORD)
      expect((data as AuthSession).sshCredentials).toBeUndefined()
    }
  })

  it('drops credentials an earlier allowed request stored when the next one names another host', async () => {
    const h = await startHarness((config) => {
      config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
    })

    await h.agent.get(`/ssh/host/${TEST_SSH.HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({ host: TEST_SSH.HOST })

    const res = await h.agent.get(`/ssh/host/${OTHER_HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    const stored = await storedSession(h.store)
    expect(stored?.sshCredentials).toBeUndefined()
    expect(stored?.usedBasicAuth).not.toBe(true)

    const client = connectSocket(h.url, sessionCookie(res))
    await nextAuthRequest(client)
    expect(h.services.ssh.connect).not.toHaveBeenCalled()
  })
})

describe('Basic Auth on GET /ssh/host/:host with an allowed target', () => {
  it('stores the credentials and auto-connects to a listed host', async () => {
    const h = await startHarness((config) => {
      config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
    })

    const res = await h.agent.get(`/ssh/host/${TEST_SSH.HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    expect((await storedSession(h.store))?.sshCredentials).toMatchObject({
      host: TEST_SSH.HOST,
      port: TEST_SSH.PORT,
      username: TEST_USERNAME
    })

    connectSocket(h.url, sessionCookie(res))
    await vi.waitFor(() => {
      expect(h.services.ssh.connect).toHaveBeenCalledWith(
        expect.objectContaining({ host: TEST_SSH.HOST, port: TEST_SSH.PORT, username: TEST_USERNAME })
      )
    })
  })

  it('stores the credentials for ssh.host when no list is set', async () => {
    const h = await startHarness((config) => {
      config.ssh.host = TEST_SSH.HOST
    })

    await h.agent.get(`/ssh/host/${TEST_SSH.HOST}`).auth(TEST_USERNAME, TEST_PASSWORD).expect(200)
    expect((await storedSession(h.store))?.usedBasicAuth).toBe(true)
  })
})
