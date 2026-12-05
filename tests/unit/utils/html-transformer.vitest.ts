// tests/unit/utils/html-transformer.test.ts
// Tests for pure HTML transformation functions

import { describe, it, expect } from 'vitest'
import {
  transformAssetPaths,
  injectConfig,
  transformHtml
} from '../../../app/utils/index.js'
import { injectConfigWithThemingString } from '../../../app/utils/html-transformer.js'

describe('transformAssetPaths', () => {
  it('should transform relative asset paths', () => {
    const html = '<link href="styles.css"><script src="app.js"></script>'
    const result = transformAssetPaths(html)
    
    expect(result).toBe('<link href="/ssh/assets/styles.css"><script src="/ssh/assets/app.js"></script>')
  })
  
  it('should not transform absolute URLs', () => {
    const html = '<link href="http://example.com/styles.css"><script src="//cdn.example.com/app.js"></script>'
    const result = transformAssetPaths(html)
    
    expect(result).toBe(html)
  })
  
  it('should handle mixed paths correctly', () => {
    const html = '<link href="local.css"><script src="http://example.com/remote.js"></script>'
    const result = transformAssetPaths(html)
    
    expect(result).toBe('<link href="/ssh/assets/local.css"><script src="http://example.com/remote.js"></script>')
  })
})

const JSON_BLOCK = '<script type="application/json" id="webssh2-config">null</script>'

describe('injectConfig', () => {
  it('should inject configuration object', () => {
    const config = { test: 'value', nested: { key: 'data' } }
    
    const result = injectConfig(JSON_BLOCK, config)
    
    expect(result).toBe('<script type="application/json" id="webssh2-config">{"test":"value","nested":{"key":"data"}}</script>')
  })
  
  it('should handle empty config', () => {
    const config = {}
    
    const result = injectConfig(JSON_BLOCK, config)
    
    expect(result).toBe('<script type="application/json" id="webssh2-config">{}</script>')
  })
  
  it('should not modify HTML without config placeholder', () => {
    const html = '<script>console.log("test")</script>'
    const config = { test: 'value' }
    
    const result = injectConfig(html, config)
    
    expect(result).toBe(html)
  })
})

describe('transformHtml', () => {
  it('should apply both transformations', () => {
    const html = `<link href="styles.css">${JSON_BLOCK}`
    const config = { theme: 'dark' }

    const result = transformHtml(html, config)

    expect(result).toBe('<link href="/ssh/assets/styles.css"><script type="application/json" id="webssh2-config">{"theme":"dark"}</script>')
  })

  it('should be pure - not mutate inputs', () => {
    const html = '<link href="styles.css">'
    const config = { test: 'value' }
    const originalConfig = { ...config }

    const result = transformHtml(html, config)

    // Strings are immutable, so purity here means a new value is returned and
    // the caller's config object is left untouched
    expect(result).toBe('<link href="/ssh/assets/styles.css">')
    expect(config).toEqual(originalConfig)
  })
})

describe('injectConfig — script-safe escaping', () => {
  const HOST = JSON_BLOCK

  it('escapes </script> in admin string fields', () => {
    const config = { name: '</script><script>alert(1)</script>' }
    const html = injectConfig(HOST, config)
    expect(html).not.toContain('</script><script>alert(1)')
    expect(html).toContain(String.raw`\u003c`)
  })

  it('escapes </Script> case-insensitively', () => {
    const config = { name: '</Script>' }
    expect(injectConfig(HOST, config)).not.toContain('</Script>')
  })

  it('escapes <!-- HTML comment open', () => {
    const config = { x: '<!-- bait' }
    expect(injectConfig(HOST, config)).not.toContain('<!--')
  })

  it('escapes U+2028 and U+2029', () => {
    const config = { x: 'a\u2028b\u2029c' }
    const html = injectConfig(HOST, config)
    expect(html).not.toContain('\u2028')
    expect(html).not.toContain('\u2029')
    expect(html).toContain(String.raw`\u2028`)
    expect(html).toContain(String.raw`\u2029`)
  })
})

describe('injectConfigWithThemingString', () => {
  const HOST = JSON_BLOCK

  it('splices theming JSON into a non-empty config', () => {
    const html = injectConfigWithThemingString(
      HOST,
      { autoConnect: true },
      '{"enabled":false}'
    )
    expect(html).toBe(
      '<script type="application/json" id="webssh2-config">{"autoConnect":true,"theming":{"enabled":false}}</script>'
    )
  })

  it('handles empty config without producing malformed JSON', () => {
    const html = injectConfigWithThemingString(HOST, {}, '{"enabled":false}')
    expect(html).toBe(
      '<script type="application/json" id="webssh2-config">{"theming":{"enabled":false}}</script>'
    )
    expect(html).not.toContain('{,')
  })

  it('preserves the script-safe escaping of the base config', () => {
    const html = injectConfigWithThemingString(
      HOST,
      { msg: '</script>a\u2028b\u2029c' },
      '{"enabled":false}'
    )
    expect(html).not.toContain('</script>a')
    expect(html).not.toContain('\u2028')
    expect(html).not.toContain('\u2029')
    expect(html).toContain(String.raw`\u003c`)
    expect(html).toContain(String.raw`\u2028`)
    expect(html).toContain(String.raw`\u2029`)
  })

  it('does not modify HTML without the placeholder', () => {
    const html = injectConfigWithThemingString(
      '<script>console.log("noop")</script>',
      { x: 1 },
      '{"enabled":false}'
    )
    expect(html).toBe('<script>console.log("noop")</script>')
  })
})

describe('JSON config block injection', () => {
  const NEW_CLIENT_HTML =
    '<script type="application/json" id="webssh2-config">null</script>\n' +
    '<script type="module" src="./webssh2.js"></script>'

  it('injects config into the JSON block as a parseable object', () => {
    const result = injectConfig(NEW_CLIENT_HTML, { a: 1, nested: { b: 'x' } })
    const match =
      /<script type="application\/json" id="webssh2-config">(.*?)<\/script>/s.exec(result)
    expect(match).not.toBeNull()
    expect(JSON.parse(match![1])).toEqual({ a: 1, nested: { b: 'x' } })
  })

  it('leaves the rest of the template untouched', () => {
    const result = injectConfig(NEW_CLIENT_HTML, { a: 1 })
    expect(result).toBe(
      '<script type="application/json" id="webssh2-config">{"a":1}</script>\n' +
        '<script type="module" src="./webssh2.js"></script>'
    )
  })

  it('no longer fills the removed legacy window.webssh2Config placeholder', () => {
    const oldClient = '<script>window.webssh2Config = null;</script>'
    const result = injectConfig(oldClient, { a: 1 })
    expect(result).toBe(oldClient)
  })

  it('hard XSS gate: attacker header.text cannot break out of the JSON block', () => {
    const evil = { header: { text: '</script><img src=x onerror=alert(1)>' } }
    const result = injectConfig(NEW_CLIENT_HTML, evil)
    expect(result.toLowerCase()).not.toContain('</script><img')
    const match =
      /<script type="application\/json" id="webssh2-config">(.*?)<\/script>/s.exec(result)
    expect(JSON.parse(match![1])).toEqual(evil)
  })

  it('escapes U+2028 / U+2029 inside the JSON block', () => {
    const result = injectConfig(NEW_CLIENT_HTML, { s: '\u2028\u2029' })
    const match =
      /<script type="application\/json" id="webssh2-config">(.*?)<\/script>/s.exec(result)
    expect(match![1]).toContain(String.raw`\u2028`)
    expect(match![1]).toContain(String.raw`\u2029`)
    expect(JSON.parse(match![1])).toEqual({ s: '\u2028\u2029' })
  })

  it('merges theming into the JSON block too', () => {
    const result = injectConfigWithThemingString(
      NEW_CLIENT_HTML,
      { a: 1 },
      '{"enabled":false}'
    )
    const match =
      /<script type="application\/json" id="webssh2-config">(.*?)<\/script>/s.exec(result)
    expect(JSON.parse(match![1])).toEqual({ a: 1, theming: { enabled: false } })
  })
})

const readBlock = (html: string): unknown => {
  const match = /<script type="application\/json" id="webssh2-config">([\s\S]*?)<\/script>/.exec(html)
  return JSON.parse(match?.[1] ?? 'undefined') as unknown
}

describe('replacement patterns in injected text', () => {
  const PATTERNS = ['$&', '$`', "$'", '$1', '$$', '$<name>']
  const TEMPLATE = `<head></head><body>${JSON_BLOCK}<main></main></body>`

  it.each(PATTERNS)('keeps %s literal in an injected value', (pattern) => {
    const config = { header: { text: `${pattern}SPOOFED${pattern}` }, ssh: { host: 'locked' } }
    const html = injectConfig(TEMPLATE, config)
    expect(readBlock(html)).toEqual(config)
    expect(html.match(/webssh2-config/g)).toHaveLength(1)
    expect(html.endsWith('<main></main></body>')).toBe(true)
  })

  it.each(PATTERNS)('keeps %s literal beside a theming slice', (pattern) => {
    const html = injectConfigWithThemingString(TEMPLATE, { header: { text: pattern } }, '{"enabled":true}')
    expect(readBlock(html)).toEqual({ header: { text: pattern }, theming: { enabled: true } })
  })

  it('inserts a base path with $ literally', () => {
    expect(transformAssetPaths('<script src="app.js"></script>', '/a$&b/'))
      .toBe('<script src="/a$&b/app.js"></script>')
  })
})
