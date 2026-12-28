import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ImageGenService } from '../src/server/imageGenService.ts'
import { McpServerHandler } from '../src/server/mcpHandler.ts'
import { StudioService } from '../src/server/studioService.ts'

describe('ImageGenService & framer_generate_image', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('validates prompt, dimensions, steps, and missing key', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'framer-imggen-val-'))
    const prevEnv = process.env.NVIDIA_API_KEY
    delete process.env.NVIDIA_API_KEY
    try {
      const svc = new ImageGenService(tmpRoot)
      await expect(svc.generateImage({ prompt: '' })).rejects.toThrow(/prompt is required/)
      await expect(
        svc.generateImage({ prompt: 'test', width: 100 }),
      ).rejects.toThrow(/between 256 and 2048/)
      await expect(
        svc.generateImage({ prompt: 'test', steps: 99 }),
      ).rejects.toThrow(/between 1 and 50/)
      await expect(
        svc.generateImage({ prompt: 'test' }),
      ).rejects.toThrow(/NVIDIA_API_KEY/)
    } finally {
      if (prevEnv !== undefined) process.env.NVIDIA_API_KEY = prevEnv
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('calls NVIDIA Flux endpoint, detects JPEG magic bytes, saves asset, and returns MCP image block', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'framer-imggen-ok-'))
    try {
      const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            artifacts: [{ base64: fakeJpeg.toString('base64') }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      globalThis.fetch = fetchMock as unknown as typeof fetch

      const svc = new ImageGenService(tmpRoot)
      svc.saveApiKey('nvapi-test-placeholder')
      expect(svc.getKeyStatus().ready).toBe(true)

      const studio = new StudioService(tmpRoot)
      const mcp = new McpServerHandler(studio, undefined, svc)

      const resp = await mcp.handleJsonRpc({
        jsonrpc: '2.0',
        id: 77,
        method: 'tools/call',
        params: {
          name: 'framer_generate_image',
          arguments: {
            prompt: 'A glowing neon studio logo',
            width: 512,
            height: 512,
            steps: 10,
            filename: 'neon-logo.png',
            target: 'staged',
          },
        },
      })

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const toolRes = resp?.result as {
        isError?: boolean
        content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>
      }
      expect(toolRes.isError).toBeUndefined()
      expect(toolRes.content).toHaveLength(2)
      expect(toolRes.content[1].type).toBe('image')
      expect(toolRes.content[1].mimeType).toBe('image/jpeg')

      const meta = JSON.parse(toolRes.content[0].text ?? '{}') as {
        filename: string
        apiUrl: string
      }
      expect(meta.filename).toBe('neon-logo.jpg')
      expect(meta.apiUrl).toBe('/api/studio/staged/assets/neon-logo.jpg')
      expect(fs.existsSync(path.join(svc.stagedAssetsDir, 'neon-logo.jpg'))).toBe(true)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
