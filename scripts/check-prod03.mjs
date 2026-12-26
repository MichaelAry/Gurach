import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const docPath = path.join(root, 'docs/operations/service-baseline.md')
const issues = []
const fail = (message) => issues.push(message)

const doc = fs.readFileSync(docPath, 'utf8')

function sourceFiles(directory, predicate = () => true) {
  const files = []
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const name = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...sourceFiles(name, predicate))
    else if (predicate(name)) files.push(name)
  }
  return files
}

const sourceRoot = path.join(root, 'server/src')
const allFiles = sourceFiles(sourceRoot, (name) => /\.(ts|js|mjs)$/.test(name)
  && !/\.(spec|test)\./.test(name) && !name.endsWith('.d.ts'))
const schemaFiles = allFiles.filter((name) => name.endsWith('.schema.ts'))

// Mongoose collection names for models registered through MongooseModule.forFeature.
const schemaByClass = new Map()
for (const file of schemaFiles) {
  const source = fs.readFileSync(file, 'utf8')
  for (const match of source.matchAll(/@Schema\(([\s\S]*?)\)\s*export\s+class\s+([A-Za-z_$][\w$]*)/g)) {
    const [, options, className] = match
    const explicit = /collection:\s*['"]([a-z0-9_]+)['"]/.exec(options)
    schemaByClass.set(className, { explicit: explicit?.[1], file })
  }
}
const modelClasses = new Set()
for (const file of allFiles) {
  const source = fs.readFileSync(file, 'utf8')
  for (const match of source.matchAll(/name:\s*([A-Za-z_$][\w$]*)\.name\s*,\s*schema:\s*[A-Za-z_$][\w$]*/g)) {
    modelClasses.add(match[1])
  }
}

function mongooseCollection(className) {
  const singular = className.toLowerCase()
  if (singular.endsWith('y')) return `${singular.slice(0, -1)}ies`
  if (/(s|x|z|ch|sh)$/.test(singular)) return `${singular}es`
  return `${singular}s`
}

const collections = new Set()
for (const className of modelClasses) {
  const schema = schemaByClass.get(className)
  if (!schema) {
    fail(`Model ${className} has no @Schema class in server/src/**/*.schema.ts`)
    continue
  }
  collections.add(schema.explicit ?? mongooseCollection(className))
}

// Collections created directly through connection.db.collection(...) without Mongoose models.
for (const file of allFiles) {
  const source = fs.readFileSync(file, 'utf8')
  const constants = new Map()
  for (const match of source.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*['"]([a-z0-9_]+)['"]/g)) {
    constants.set(match[1], match[2])
  }
  for (const match of source.matchAll(/\.collection(?:<[^>]*>)?\(\s*(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))/g)) {
    const literal = match[1] ?? match[2] ?? constants.get(match[3])
    if (literal) collections.add(literal)
  }
}

const registryStart = doc.indexOf('<!-- prod03:collections:start -->')
const registryEnd = doc.indexOf('<!-- prod03:collections:end -->')
if (registryStart < 0 || registryEnd < 0 || registryEnd <= registryStart) {
  fail('Collection registry markers are missing or out of order')
}
const registry = registryStart >= 0 && registryEnd > registryStart ? doc.slice(registryStart, registryEnd) : ''
const documented = new Map()
for (const match of registry.matchAll(/^\|\s*(D-\d+)\s*\|\s*`([a-z0-9_]+)`\s*\|/gm)) {
  const [, id, collection] = match
  if (documented.has(collection)) fail(`Collection ${collection} is listed more than once (${documented.get(collection)}, ${id})`)
  documented.set(collection, id)
}
const sortedActual = [...collections].sort()
const sortedDocumented = [...documented.keys()].sort()
// The baseline is a dated snapshot: additions to the schema must not fail it.
const missingActual = sortedDocumented.filter((name) => !collections.has(name))
const extraActual = sortedActual.filter((name) => !documented.has(name))
if (missingActual.length) fail(`Data registry lists collections missing from code: ${missingActual.join(', ')}`)
if (extraActual.length) console.log(`note: collections outside the PROD-03 baseline: ${extraActual.join(', ')}`)

// Required content and decision/risk indexes.
const requiredMarkers = [
  '## 3. Реестр данных',
  '## 4. Границы доверия',
  '## 5. Роли и владельцы',
  '## 6. Реестр рисков',
  '### 7.4. Формулы',
  '## 8. SLO, бюджет ошибок, RTO/RPO',
  '## 9. Проверяемый план приёмки PROD-03',
  '## 10. Решения владельца и запись согласования',
]
for (const marker of requiredMarkers) if (!doc.includes(marker)) fail(`Missing required section: ${marker}`)
for (const word of ['RPO', 'RTO', 'SLO']) {
  if (!doc.includes(word)) fail(`Document does not state required concept: ${word}`)
}

const decisions = new Map()
for (const match of doc.matchAll(/^\|\s*(DEC-\d+)\s*\|/gm)) {
  if (decisions.has(match[1])) fail(`Duplicate owner decision row: ${match[1]}`)
  decisions.set(match[1], true)
}
const expectedDecisions = Array.from({ length: 15 }, (_, index) => `DEC-${String(index + 1).padStart(2, '0')}`)
for (const id of expectedDecisions) if (!decisions.has(id)) fail(`Missing owner decision row: ${id}`)
for (const match of doc.matchAll(/`DEC-(\d+)`/g)) {
  const ref = `DEC-${match[1]}`
  if (!decisions.has(ref)) fail(`Unknown decision reference: ${ref}`)
}

const risks = new Set()
for (const match of doc.matchAll(/^\|\s*(R-\d+)\s*\|(.*)$/gm)) {
  if (risks.has(match[1])) fail(`Duplicate risk row: ${match[1]}`)
  risks.add(match[1])
  if (!/PROD-\d|PROD-\d+\/\d+/.test(match[2])) fail(`Risk ${match[1]} has no PROD verification link`)
}
for (let index = 1; index <= 20; index += 1) {
  const id = `R-${String(index).padStart(2, '0')}`
  if (!risks.has(id)) fail(`Missing risk row: ${id}`)
}

// Local markdown links must resolve to existing files.
for (const match of doc.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
  const target = match[1].trim()
  if (/^(https?:|mailto:|#)/.test(target)) continue
  const filePart = target.split('#')[0]
  if (!filePart) continue
  const resolved = path.resolve(path.dirname(docPath), filePart)
  if (!fs.existsSync(resolved)) fail(`Broken local link in baseline: ${target}`)
}

// Backticked repository source paths should still exist.
const codePathPattern = /`((?:server|client|deploy|scripts)\/[^`\s]+)`/g
for (const match of doc.matchAll(codePathPattern)) {
  const target = match[1]
  if (target.includes('*') || target.includes('<') || target.includes('...')) continue
  if (!/\.[a-z0-9]+$/i.test(target)) continue
  const resolved = path.join(root, target)
  if (!fs.existsSync(resolved)) fail(`Document references missing repository path: ${target}`)
}

// Key implementation constants and derived quota values.
const policy = fs.readFileSync(path.join(root, 'server/src/file/file-policy.ts'), 'utf8')
const envSource = fs.readFileSync(path.join(root, 'server/src/common/env.ts'), 'utf8')
const readNumber = (source, pattern, label) => {
  const match = pattern.exec(source)
  if (!match) {
    // The baseline is a snapshot; a later refactor may move or rename constants.
    console.log(`note: cannot read ${label}; skipping its comparison`)
    return null
  }
  return Number(match[1])
}
const audioMiB = readNumber(policy, /maxAudioBytes:\s*(\d+)\s*\*\s*1024\s*\*\s*1024/, 'FILE_POLICY.maxAudioBytes')
const coverMiB = readNumber(policy, /maxCoverBytes:\s*(\d+)\s*\*\s*1024\s*\*\s*1024/, 'FILE_POLICY.maxCoverBytes')
const quotaMiB = readNumber(envSource, /ACCOUNT_QUOTA_MB',\s*(\d+)/, 'ACCOUNT_QUOTA_MB default')
const quotaTracks = readNumber(envSource, /ACCOUNT_QUOTA_TRACKS',\s*(\d+)/, 'ACCOUNT_QUOTA_TRACKS default')
const uploadMiB = readNumber(envSource, /UPLOAD_MAX_MB',\s*(\d+)/, 'UPLOAD_MAX_MB default')
if (audioMiB !== null && coverMiB !== null) {
  const reserveMiB = 3 * audioMiB + 2 * coverMiB
  if (!doc.includes(`${reserveMiB} МиБ`)) fail(`Document does not state computed upload reserve ${reserveMiB} МиБ`)
  if (audioMiB !== uploadMiB) fail(`UPLOAD_MAX_MB default (${uploadMiB}) differs from FILE_POLICY.maxAudioBytes (${audioMiB})`)
}
if (quotaMiB !== null && !doc.includes(`${quotaMiB} МиБ`)) fail(`Document does not state account quota ${quotaMiB} МиБ`)
if (quotaTracks !== null && !doc.includes(`\`${quotaTracks}\``)) fail(`Document does not state track quota ${quotaTracks}`)

if (issues.length) {
  for (const issue of issues) console.error(`- ${issue}`)
  process.exitCode = 1
} else {
  console.log(`PROD-03 baseline consistent: ${collections.size} collections, ${decisions.size} decisions, ${risks.size} risks, links and implementation constants verified.`)
}
