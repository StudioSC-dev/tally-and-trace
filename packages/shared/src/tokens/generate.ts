// Writes the web's stylesheet and the iPhone's asset catalog from tokens.ts. Needs Node 22.18 or newer, which runs
// TypeScript as it is.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { IPHONE_FOLDER, renderOutputs } from './render.ts'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))

// The folder is emptied first, so a colour that is gone leaves no file behind.
rmSync(join(REPO, IPHONE_FOLDER), { recursive: true, force: true })
const outputs = renderOutputs()
for (const [path, content] of outputs) {
  mkdirSync(dirname(join(REPO, path)), { recursive: true })
  writeFileSync(join(REPO, path), content)
}
console.log(`Wrote ${outputs.size} files.`)
