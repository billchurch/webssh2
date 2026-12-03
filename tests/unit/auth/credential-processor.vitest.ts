// tests/unit/auth/credential-processor.vitest.ts
// Credential and target parsing is tested in tests/unit/validation/ssh-target.vitest.ts

import { describe, it, expect } from 'vitest'
import { extractReadyTimeout } from '../../../app/auth/credential-processor.js'

describe('extractReadyTimeout', () => {
  it('should extract number timeout', () => {
    expect(extractReadyTimeout({ readyTimeout: 5000 })).toBe(5000)
  })
  
  it('should parse string timeout', () => {
    expect(extractReadyTimeout({ readyTimeout: '10000' })).toBe(10000)
  })
  
  it('should limit to maximum', () => {
    expect(extractReadyTimeout({ readyTimeout: 500000 })).toBe(300000)
  })
  
  it('should return null for invalid values', () => {
    expect(extractReadyTimeout({})).toBeNull()
    expect(extractReadyTimeout({ readyTimeout: 'invalid' })).toBeNull()
    expect(extractReadyTimeout({ readyTimeout: -1000 })).toBeNull()
    expect(extractReadyTimeout({ readyTimeout: 0 })).toBeNull()
  })
})
