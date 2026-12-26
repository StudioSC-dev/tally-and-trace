/**
 * Minimal Node typings for the e2e code. `@types/node` is not an approved dependency of
 * this package, so only the handful of APIs the e2e code uses are declared here.
 */
declare module 'node:path' {
  const path: {
    basename(p: string): string
    join(...parts: string[]): string
    resolve(...parts: string[]): string
    dirname(p: string): string
    relative(from: string, to: string): string
    isAbsolute(p: string): boolean
  }
  export default path
}

declare module 'node:fs' {
  const fs: {
    existsSync(p: string): boolean
    readFileSync(p: string, encoding: 'utf8'): string
    readFileSync(p: string): Buffer
    readdirSync(p: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[]
    readdirSync(p: string): string[]
    writeFileSync(p: string, data: string): void
  }
  export default fs
}

declare module 'node:crypto' {
  interface Hash {
    update(data: Uint8Array | string): Hash
    digest(encoding: 'hex'): string
  }
  const crypto: {
    createHash(algorithm: 'sha1' | 'sha256'): Hash
  }
  export default crypto
}

declare module 'node:url' {
  export function fileURLToPath(url: URL | string): string
}

declare module 'node:child_process' {
  export interface SpawnSyncResult {
    status: number | null
    stdout: string
    stderr: string
  }
  export function spawnSync(
    command: string,
    args: readonly string[],
    options: { cwd: string; encoding: 'utf8' },
  ): SpawnSyncResult
}

declare const process: {
  env: Record<string, string | undefined>
  cwd(): string
}

/** A file's bytes, as `fs.readFileSync` without an encoding and Playwright's `body()` give them. */
interface Buffer extends Uint8Array {
  readUInt32BE(offset: number): number
  toString(encoding?: 'utf8' | 'base64' | 'latin1'): string
  equals(other: Uint8Array): boolean
}
declare const Buffer: { from(text: string, encoding?: 'utf8' | 'base64' | 'latin1'): Buffer }
