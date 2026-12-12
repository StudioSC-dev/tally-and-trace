import fs from 'node:fs'
import path from 'node:path'
import { expect } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'

/** The options one `page.screenshot` call received. */
export interface ScreenshotCall {
  path?: string
  fullPage?: boolean
  animations?: string
}

/** Records every `page.screenshot` call on `page`, then runs it unchanged. Install before the capture. */
export function spyScreenshots(page: Page): ScreenshotCall[] {
  const calls: ScreenshotCall[] = []
  const real = page.screenshot.bind(page)
  page.screenshot = (options) => {
    calls.push({ path: options?.path, fullPage: options?.fullPage, animations: options?.animations })
    return real(options)
  }
  return calls
}

/** Width and height from the PNG's IHDR chunk. */
export function pngSize(file: string): { width: number; height: number } {
  const bytes = fs.readFileSync(file)
  expect(Array.from(bytes.subarray(0, 8)), `${file} has the PNG signature`).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  expect(Array.from(bytes.subarray(12, 16)), `${file} starts with an IHDR chunk`).toEqual([0x49, 0x48, 0x44, 0x52])
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

/** The RGBA pixel at (x, y), decoded by Chromium in a scratch page so no PNG library is needed. */
export async function pngPixel(browser: Browser, file: string, x: number, y: number): Promise<number[]> {
  const scratch = await browser.newPage()
  try {
    const url = `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`
    return await scratch.evaluate(
      async ([src, px, py]) => {
        const bitmap = await createImageBitmap(await (await fetch(src)).blob())
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('no 2d context')
        ctx.drawImage(bitmap, 0, 0)
        return Array.from(ctx.getImageData(px, py, 1, 1).data)
      },
      [url, x, y] as const,
    )
  } finally {
    await scratch.close()
  }
}

const callFor = (calls: ScreenshotCall[], file: string): ScreenshotCall => {
  const matching = calls.filter((c) => c.path === file)
  expect(matching, `exactly one page.screenshot call for ${path.basename(file)}`).toHaveLength(1)
  return matching[0]
}

/** The PNG is the viewport's size and Playwright was asked for `fullPage: false`. */
export async function expectViewportShot(page: Page, calls: ScreenshotCall[], file: string): Promise<void> {
  const viewport = page.viewportSize()
  expect(viewport, 'the page has a fixed viewport').not.toBeNull()
  // The viewport is in CSS pixels and the PNG in device pixels, so scale by the page's device pixel ratio.
  const dpr = await page.evaluate(() => window.devicePixelRatio)
  const expected = { width: Math.round((viewport?.width ?? 0) * dpr), height: Math.round((viewport?.height ?? 0) * dpr) }
  expect(pngSize(file), `${path.basename(file)} matches the viewport`).toEqual(expected)
  expect(callFor(calls, file).fullPage, `${path.basename(file)} fullPage`).toBe(false)
}

/** Playwright was asked for `fullPage: true`. */
export function expectFullPageCall(calls: ScreenshotCall[], file: string): void {
  expect(callFor(calls, file).fullPage, `${path.basename(file)} fullPage`).toBe(true)
}
