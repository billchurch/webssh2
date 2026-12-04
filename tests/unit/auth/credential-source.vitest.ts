import { describe, expect, it } from 'vitest'
import { UnifiedAuthPipeline } from '../../../app/auth/auth-pipeline.js'
import { createDefaultConfig } from '../../../app/config/config-processor.js'
import type { Config } from '../../../app/types/config.js'
import {
  CONFIG_USERNAME,
  TEST_OPERATOR_PASSWORD,
  TEST_PASSWORD,
  TEST_SESSION_SECRET_VALID,
  TEST_SSH,
  TEST_USERNAME
} from '../../test-constants.js'

const makeConfig = (): Config => {
  const config = createDefaultConfig(TEST_SESSION_SECRET_VALID)
  config.ssh.host = TEST_SSH.HOST
  config.ssh.port = TEST_SSH.PORT
  config.ssh.basicAuthAllowedHosts = [TEST_SSH.HOST]
  return config
}

const pipelineFor = (session: Record<string, unknown>): UnifiedAuthPipeline =>
  new UnifiedAuthPipeline({ session } as never, makeConfig())

describe('UnifiedAuthPipeline.getCredentialSource', () => {
  it('reports server-configured credentials stored by the Basic Auth route', () => {
    const pipeline = pipelineFor({
      usedBasicAuth: true,
      sshCredentials: {
        username: CONFIG_USERNAME,
        password: TEST_OPERATOR_PASSWORD,
        host: TEST_SSH.HOST,
        port: TEST_SSH.PORT,
        credentialSource: 'config'
      }
    })
    expect(pipeline.isAuthenticated()).toBe(true)
    expect(pipeline.getCredentialSource()).toBe('config')
  })

  it('reports SSO-filled credentials stored by the POST route', () => {
    const pipeline = pipelineFor({
      authMethod: 'POST',
      sshCredentials: {
        username: CONFIG_USERNAME,
        password: TEST_OPERATOR_PASSWORD,
        host: TEST_SSH.HOST,
        port: TEST_SSH.PORT,
        credentialSource: 'config'
      }
    })
    expect(pipeline.isAuthenticated()).toBe(true)
    expect(pipeline.getCredentialSource()).toBe('config')
  })

  it('reports Basic Auth credentials the visitor typed as client credentials', () => {
    const pipeline = pipelineFor({
      usedBasicAuth: true,
      sshCredentials: {
        username: TEST_USERNAME,
        password: TEST_PASSWORD,
        host: TEST_SSH.HOST,
        port: TEST_SSH.PORT
      }
    })
    expect(pipeline.getCredentialSource()).toBe('client')
  })

  it('reports manual credentials as client credentials, whatever the session holds', () => {
    const pipeline = pipelineFor({
      authMethod: 'POST',
      sshCredentials: {
        username: CONFIG_USERNAME,
        password: TEST_OPERATOR_PASSWORD,
        host: TEST_SSH.HOST,
        port: TEST_SSH.PORT,
        credentialSource: 'config'
      }
    })
    const login = pipeline.getCredentials()
    if (login === null) {
      throw new Error('expected stored credentials')
    }
    pipeline.setManualCredentials(login)
    expect(pipeline.getCredentialSource()).toBe('client')
  })
})
