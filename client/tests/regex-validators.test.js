/**
 * Characterization tests for the client's colour, e-mail, hostname and IPv4
 * checks. They pin the accepted and rejected inputs so the regular
 * expressions can be simplified (SonarCloud S5843, S8786) without changing
 * what the client accepts.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'

await register('./tests/ts-loader.mjs', pathToFileURL('./'))

const { sanitizeColor } = await import('../client/src/utils/index.ts')
const { validateColor } = await import('../client/src/utils/input-validator.ts')
const { ValidationRules } = await import('../client/src/utils/validation.ts')

const GOOD_COLORS = [
  '#fff',
  '#ABCDEF',
  'red',
  'rgb(0,0,0)',
  'rgb( 1 , 22 , 255 )',
  'rgba(1, 2, 3, 4)',
  'rgb(1,2,3,4)',
  'rgba(1,2,3)'
]

const BAD_COLORS = [
  '',
  '#ff',
  '#ffff',
  '#gggggg',
  'red1',
  'rgb(1,2)',
  'rgb(1,2,3,4,5)',
  'rgb(1000,2,3)',
  'rgb(1,,3)',
  'rgb(1,2,3',
  'rgb 1,2,3)',
  'rgb(1.5,2,3)',
  'url(x)',
  'red;background:url(x)',
  `rgb(${'1 ,'.repeat(5000)}1`
]

describe('sanitizeColor', () => {
  for (const color of GOOD_COLORS) {
    it(`accepts ${color}`, () => {
      assert.strictEqual(sanitizeColor(color), color)
    })
  }
  for (const color of BAD_COLORS) {
    it(`rejects ${color.slice(0, 30)}`, () => {
      assert.strictEqual(sanitizeColor(color), null)
    })
  }
})

describe('validateColor', () => {
  for (const color of GOOD_COLORS) {
    it(`accepts ${color}`, () => {
      assert.strictEqual(validateColor(color), color)
    })
  }
  it('trims surrounding whitespace', () => {
    assert.strictEqual(validateColor('  #fff '), '#fff')
  })
  for (const color of BAD_COLORS) {
    it(`rejects ${color.slice(0, 30)}`, () => {
      assert.strictEqual(validateColor(color), null)
    })
  }
})

describe('ValidationRules.email', () => {
  const rule = ValidationRules.email()
  for (const value of [
    'a@b.c',
    'first.last@example.co.uk',
    'x@a.b.c',
    'a@b..c'
  ]) {
    it(`accepts ${value}`, () => {
      assert.strictEqual(rule.validate(value), true)
    })
  }
  for (const value of [
    '',
    'a',
    'a@b',
    'a@.b',
    'a@b.',
    '@b.c',
    'a@@b.c',
    'a@b@c.d',
    'a b@c.d',
    'a@b .c',
    'a@.',
    `a@${'.'.repeat(5000)}@`
  ]) {
    it(`rejects ${value.slice(0, 30)}`, () => {
      assert.strictEqual(rule.validate(value), false)
    })
  }
})

describe('ValidationRules.hostname', () => {
  const rule = ValidationRules.hostname()
  for (const value of [
    'localhost',
    'a',
    'example.com',
    'my-host.example.com',
    `${'a'.repeat(63)}.com`,
    '10.0.0.1',
    '255.255.255.255',
    '01.002.0.9',
    '::1',
    '::',
    '2001:db8:0:0:0:0:0:1'
  ]) {
    it(`accepts ${value}`, () => {
      assert.strictEqual(rule.validate(value), true)
    })
  }
  for (const value of [
    '',
    '   ',
    '-host',
    'host-',
    'host..com',
    '.host',
    'host.',
    'ho_st',
    `${'a'.repeat(64)}.com`,
    'host name'
  ]) {
    it(`rejects ${JSON.stringify(value)}`, () => {
      assert.strictEqual(rule.validate(value), false)
    })
  }
})
