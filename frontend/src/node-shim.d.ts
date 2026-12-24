/** `@types/node` is not an approved dependency: only what the unit tests use is declared here. */
declare module 'node:fs/promises' {
  export function mkdtemp(prefix: string): Promise<string>
  export function rm(path: string, options: { recursive: true; force: true }): Promise<void>
}
