'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const base = path.resolve(__dirname, '../../miniapp-delivery')
const sheet = file => fs.readFileSync(path.join(base, file), 'utf8')

// Selectors supplied by each test follow that element's cascade, from general to specific.
function properties(css, ...selectors) {
  const result = {}
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = Array.from(source.matchAll(/([^{}]+)\{([^{}]*)\}/g))
  for (const selector of selectors) {
    for (const [, list, body] of rules) {
      if (!list.split(',').some(part => part.trim() === selector)) continue
      for (const declaration of body.split(';')) {
        const colon = declaration.indexOf(':')
        if (colon < 0) continue
        result[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim()
      }
    }
  }
  return result
}

function themePalettes(app, root = path.dirname(base)) {
  const read = (file, parents = []) => {
    assert(!parents.includes(file), 'cyclic WXSS import ' + file)
    const css = fs.readFileSync(file, 'utf8')
    return css.replace(/^\s*@import\s+['"]([^'"]+)['"]\s*;?/gm, (_, rel) =>
      read(path.resolve(path.dirname(file), rel), [...parents, file]))
  }
  const css = read(path.join(root, app, 'app.wxss'))
  const light = properties(css, 'page', '.spring-ui')
  return { light, dark: { ...light, ...properties(css, '.spring-ui.spring-night') } }
}

const palettes = themePalettes('miniapp-delivery')

function resolveValue(value, tokens, seen = new Set()) {
  assert.equal(typeof value, 'string', 'missing color declaration')
  value = value.trim()
  const variable = /^var\(\s*(--[\w-]+)(?:\s*,\s*(.+))?\s*\)$/.exec(value)
  if (variable) {
    const [, name, fallback] = variable
    assert(!seen.has(name), 'cyclic color token ' + name)
    return resolveValue(tokens[name] || fallback, tokens, new Set([...seen, name]))
  }
  return value
}

function color(value, tokens) {
  value = resolveValue(value, tokens)
  assert.match(value, /^#(?:[\da-f]{3}|[\da-f]{6})$/i)
  return value.length === 7 ? value : '#' + [...value.slice(1)].map(c => c + c).join('')
}

function contrast(foreground, background, tokens) {
  const luminance = value => {
    const channels = color(value, tokens).slice(1).match(/../g).map(pair => parseInt(pair, 16) / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
  }
  const a = luminance(foreground), b = luminance(background)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

module.exports = { sheet, properties, palettes, themePalettes, resolveValue, color, contrast }
