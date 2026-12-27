import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { VALID_RIG_MOVES } from '../src/server/hyperframesRig.ts'
import { HyperframesService } from '../src/server/hyperframesService.ts'
import { McpServerHandler } from '../src/server/mcpHandler.ts'
import { StudioService } from '../src/server/studioService.ts'

const REPO_ROOT = path.resolve(import.meta.dirname, '..')

function makeSilentWavBuffer(durationSec = 1): Buffer {
  const sr = 24000
  const n = Math.round(sr * durationSec)
  const buf = Buffer.alloc(44 + n * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + n * 2, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sr, 24)
  buf.writeUInt32LE(sr * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(n * 2, 40)
  return buf
}

describe('HyperFrames integration via Framer MCP', () => {
  it('registers all hf_* tools on the existing MCP server without removing existing tools', async () => {
    const studio = new StudioService(REPO_ROOT)
    const mcp = new McpServerHandler(studio)
    const resp = await mcp.handleJsonRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
    })
    const resultObj = resp?.result as { tools?: Array<{ name: string }> } | undefined
    const tools = (resultObj?.tools ?? []).map((t) => t.name)
    expect(tools).toContain('lemo_render_ad_to_framer')
    expect(tools).toContain('framer_get_staged_media')
    expect(tools).toContain('hf_create_or_edit_composition')
    expect(tools).toContain('hf_upload_asset')
    expect(tools).toContain('hf_preview_frames')
    expect(tools).toContain('hf_render_video')
    expect(tools).toContain('hf_render_status')
  })

  it('validates inputs and blocks path traversal on HyperFrames projects', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-sec-test-'))
    try {
      const hf = new HyperframesService(tmpRoot)
      expect(() =>
        hf.createOrEditComposition({
          projectId: 'bad-moves',
          includeCharacterRig: true,
          rigCues: [{ move: 'backflip', start: 0, duration: 1 }],
        }),
      ).toThrow(/Invalid rig move/)

      expect(() =>
        hf.createOrEditComposition({
          projectId: 'bad-ext',
          files: { '../../evil.sh': 'rm -rf /' },
        }),
      ).toThrow(/Unsafe path/)

      expect(() =>
        hf.uploadAsset({
          projectId: 'bad-asset',
          name: 'payload.exe',
          base64: Buffer.from('MZ').toString('base64'),
        }),
      ).toThrow(/Unsupported asset extension/)
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('creates a 5s composition with the 7-move character rig, uploads audio, previews stills, and renders an MP4', async () => {
    const studio = new StudioService(REPO_ROOT)
    const hf = new HyperframesService(REPO_ROOT)
    const mcp = new McpServerHandler(studio, hf)
    const projectId = `test-hf-5s-${Date.now()}`
    const projDir = path.join(hf.projectsDir, projectId)

    try {
      // 1. Upload audio asset
      const audioResp = await mcp.handleJsonRpc({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'hf_upload_asset',
          arguments: {
            project_id: projectId,
            name: 'voice.wav',
            base64: makeSilentWavBuffer(5).toString('base64'),
          },
        },
      })
      const audioRes = audioResp?.result as { isError?: boolean; content: Array<{ text?: string }> }
      expect(audioRes?.isError).toBeUndefined()

      // 2. Create 5-second composition using all 7 character rig moves
      const cues = VALID_RIG_MOVES.map((move, i) => ({
        move,
        start: Number((i * 0.7).toFixed(2)),
        duration: 0.7,
      }))
      const compResp = await mcp.handleJsonRpc({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'hf_create_or_edit_composition',
          arguments: {
            project_id: projectId,
            title: '5s Rig Test',
            width: 640,
            height: 360,
            duration: 5,
            audio_file: 'assets/voice.wav',
            include_character_rig: true,
            rig_cues: cues,
          },
        },
      })
      const compRes = compResp?.result as { isError?: boolean; content: Array<{ text?: string }> }
      expect(compRes?.isError).toBeUndefined()
      expect(fs.existsSync(path.join(projDir, 'index.html'))).toBe(true)
      expect(fs.existsSync(path.join(projDir, 'rig.js'))).toBe(true)

      // 3. Preview still frames
      const prevResp = await mcp.handleJsonRpc({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/call',
        params: {
          name: 'hf_preview_frames',
          arguments: {
            project_id: projectId,
            timestamps: [0.5, 2.5, 4.5],
          },
        },
      })
      const prevRes = prevResp?.result as {
        isError?: boolean
        content: Array<{ type: string; data?: string; mimeType?: string }>
      }
      expect(prevRes?.isError).toBeUndefined()
      const images = prevRes.content.filter((b) => b.type === 'image')
      expect(images.length).toBe(3)
      expect(images[0].mimeType).toBe('image/png')

      // 4. Start background render job
      const renderResp = await mcp.handleJsonRpc({
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: {
          name: 'hf_render_video',
          arguments: {
            project_id: projectId,
            fps: 12,
            width: 640,
            height: 360,
            quality: 'draft',
          },
        },
      })
      const renderRes = renderResp?.result as { isError?: boolean; content: Array<{ text?: string }> }
      expect(renderRes?.isError).toBeUndefined()
      const job = JSON.parse(renderRes.content[0].text ?? '{}') as { jobId: string; status: string }
      expect(job.jobId).toMatch(/^hf_/)

      // 5. Poll hf_render_status until completed
      let finalJob = job as { status: string; progress: number; downloadUrl: string | null; error: string | null }
      const deadline = Date.now() + 120_000
      while (Date.now() < deadline && (finalJob.status === 'queued' || finalJob.status === 'rendering')) {
        await new Promise((r) => setTimeout(r, 1000))
        const statusResp = await mcp.handleJsonRpc({
          jsonrpc: '2.0',
          id: 14,
          method: 'tools/call',
          params: {
            name: 'hf_render_status',
            arguments: { job_id: job.jobId },
          },
        })
        const statusRes = statusResp?.result as { content: Array<{ text?: string }> }
        finalJob = JSON.parse(statusRes.content[0].text ?? '{}')
      }

      expect(finalJob.error).toBeNull()
      expect(finalJob.status).toBe('completed')
      expect(finalJob.progress).toBe(100)
      expect(finalJob.downloadUrl).toContain(`/api/studio/hyperframes/projects/${projectId}/files/`)

      const mp4Path = path.join(projDir, 'renders', `${projectId}.mp4`)
      expect(fs.existsSync(mp4Path)).toBe(true)
      expect(fs.statSync(mp4Path).size).toBeGreaterThan(1000)
    } finally {
      fs.rmSync(projDir, { recursive: true, force: true })
    }
  }, 150_000)
})
