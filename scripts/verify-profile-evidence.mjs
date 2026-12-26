import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const evidenceDir = path.join(root, 'docs/operations/evidence')
const issues = []
const forbiddenKeys = /^(password|passwordHash|token|tokenHash|authorization|cookie|secret|cacheEventSecret|email|recoveryEmail|hostname|serverPid|mongoContainer|manifestPath|staticDir|operationId|trackId|userId|actorId)$/i
const forbiddenText = [
  /\/tmp\//i, /\/home\//i, /\\Users\\/i, /\/Users\//i, /DESKTOP-[A-Z0-9]/i, /gurach-prod19-/i,
  /gurach_test_prod\d+/i, /mongodb:\/\//i, /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/i,
  /eyJ[A-Za-z0-9_-]{10,}\./, /[A-Fa-f0-9]{64}/,
]

function scan(value, file, location = '$') {
  if (Array.isArray(value)) { value.forEach((item, index) => scan(item, file, `${location}[${index}]`)); return }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (forbiddenKeys.test(key)) issues.push(`${file}${location}.${key}: forbidden key`)
      scan(item, file, `${location}.${key}`)
    }
    return
  }
  if (typeof value === 'string') {
    for (const pattern of forbiddenText) {
      if (pattern.test(value)) issues.push(`${file}${location}: matches ${pattern}`)
    }
  }
}

const files = fs.readdirSync(evidenceDir).filter((name) => name.endsWith('.json')).sort()
if (!files.length) issues.push('No evidence JSON files found')
for (const name of files) {
  const file = path.join(evidenceDir, name)
  let data
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (error) { issues.push(`${name}: invalid JSON (${error.message})`); continue }
  scan(data, name)
}
if (issues.length) {
  for (const issue of issues) console.error(`- ${issue}`)
  process.exitCode = 1
} else {
  console.log(`Profile evidence clean: ${files.length} files, no forbidden keys, tokens or machine paths.`)
}
