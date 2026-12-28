import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { HyperframesService } from './hyperframesService.ts'
import { ImageGenService, type ImageGenTarget } from './imageGenService.ts'
import { McpServerHandler } from './mcpHandler.ts'
import {
  type StagedAssetPayload,
  type StagedMediaPayload,
  StudioService,
} from './studioService.ts'

const MAX_BODY_BYTES = 160 * 1024 * 1024

function getMimeType(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.mp4':
      return 'video/mp4'
    case '.webm':
      return 'video/webm'
    case '.wav':
      return 'audio/wav'
    case '.mp3':
      return 'audio/mpeg'
    case '.ogg':
      return 'audio/ogg'
    case '.m4a':
      return 'audio/mp4'
    case '.zip':
      return 'application/zip'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.srt':
      return 'text/plain; charset=utf-8'
    case '.json':
      return 'application/json; charset=utf-8'
    default:
      return 'application/octet-stream'
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function serveFileWithRange(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  download: boolean,
) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    sendJson(res, 404, { error: 'File not found' })
    return
  }

  const stat = fs.statSync(filePath)
  const totalSize = stat.size
  const mime = getMimeType(filePath)
  res.setHeader('Content-Type', mime)
  res.setHeader('Accept-Ranges', 'bytes')
  if (download) {
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${path.basename(filePath)}"`,
    )
  }

  const rangeHeader = req.headers.range
  if (rangeHeader && typeof rangeHeader === 'string') {
    const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim())
    if (match) {
      const start = Number.parseInt(match[1], 10)
      const end = match[2]
        ? Math.min(totalSize - 1, Number.parseInt(match[2], 10))
        : totalSize - 1
      if (start <= end && start < totalSize) {
        res.statusCode = 206
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`)
        res.setHeader('Content-Length', String(end - start + 1))
        fs.createReadStream(filePath, { start, end }).pipe(res)
        return
      }
    }
  }

  res.statusCode = 200
  res.setHeader('Content-Length', String(totalSize))
  fs.createReadStream(filePath).pipe(res)
}

async function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body exceeds 160 MB limit'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export function createFramerMiddleware(rootDir: string = process.cwd()) {
  const studio = new StudioService(rootDir)
  const hyperframes = new HyperframesService(rootDir)
  const imageGen = new ImageGenService(rootDir)
  const mcp = new McpServerHandler(studio, hyperframes, imageGen)

  const middleware = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    next: () => void,
  ) => {
    const rawUrl = req.url ?? '/'
    const parsedUrl = new URL(rawUrl, 'http://localhost')
    const rawPath = parsedUrl.pathname
    const urlPath = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath
    const query = parsedUrl.searchParams

    // Ensure OAuth/OIDC discovery probes return 404 instead of SPA index.html
    if (urlPath.startsWith('/.well-known/')) {
      res.setHeader('Access-Control-Allow-Origin', '*')
      sendJson(res, 404, { error: 'Not Found' })
      return
    }

    const isMcpPath =
      urlPath === '/mcp' || urlPath === '/sse' || urlPath === '/messages'
    const isApiPath = urlPath.startsWith('/api/studio')

    if (!isMcpPath && !isApiPath) {
      next()
      return
    }

    try {
      const shouldReadBody =
        req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH'
      const body = shouldReadBody ? await readRequestBody(req) : Buffer.alloc(0)

      if (isMcpPath) {
        const handled = await mcp.handleHttpRequest(req, res, urlPath, query, body)
        if (!handled) next()
        return
      }

      // Studio REST API CORS
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.end()
        return
      }

      if (urlPath === '/api/studio/styles' && req.method === 'GET') {
        sendJson(res, 200, studio.listStyles(query.get('q') ?? undefined))
        return
      }

      if (urlPath === '/api/studio/projects' && req.method === 'GET') {
        sendJson(res, 200, { projects: studio.listProjects() })
        return
      }

      if (urlPath === '/api/studio/tunnel' && req.method === 'GET') {
        sendJson(res, 200, studio.getTunnelStatus())
        return
      }

      if (urlPath === '/api/studio/tunnel/start' && req.method === 'POST') {
        const hostHeader = req.headers.host ?? 'localhost:5173'
        const portMatch = /:(\d+)$/.exec(hostHeader)
        const port = portMatch ? Number.parseInt(portMatch[1], 10) : 5173
        const status = await studio.startTunnel(port)
        sendJson(res, 200, status)
        return
      }

      if (urlPath === '/api/studio/tunnel/stop' && req.method === 'POST') {
        sendJson(res, 200, studio.stopTunnel())
        return
      }

      if (urlPath === '/api/studio/voice-status' && req.method === 'GET') {
        const envKey = (process.env.ELEVENLABS_API_KEY ?? '').trim()
        let storedKey = false
        try {
          storedKey =
            fs.existsSync(studio.elevenlabsKeyFile) &&
            fs.readFileSync(studio.elevenlabsKeyFile, 'utf8').trim().length > 0
        } catch {
          storedKey = false
        }
        sendJson(res, 200, {
          hasEnvKey: envKey.length > 0,
          hasStoredKey: storedKey,
          defaultEngine: envKey.length > 0 || storedKey ? 'elevenlabs' : 'edge',
          serviceName: process.env.RENDER_SERVICE_NAME ?? null,
          commit: process.env.RENDER_GIT_COMMIT ?? null,
        })
        return
      }

      if (urlPath === '/api/studio/elevenlabs-key' && req.method === 'POST') {
        const payload = JSON.parse(body.toString('utf8')) as { apiKey?: string }
        const apiKey = (payload.apiKey ?? '').trim()
        if (!apiKey) {
          sendJson(res, 400, { error: 'apiKey is required' })
          return
        }
        fs.mkdirSync(studio.workspaceDir, { recursive: true })
        fs.writeFileSync(studio.elevenlabsKeyFile, apiKey, {
          encoding: 'utf8',
          mode: 0o600,
        })
        sendJson(res, 200, { ok: true })
        return
      }

      if (urlPath === '/api/studio/image-gen-status' && req.method === 'GET') {
        sendJson(res, 200, imageGen.getKeyStatus())
        return
      }

      if (urlPath === '/api/studio/nvidia-key' && req.method === 'POST') {
        const payload = JSON.parse(body.toString('utf8')) as { apiKey?: string }
        imageGen.saveApiKey(payload.apiKey ?? '')
        sendJson(res, 200, { ok: true })
        return
      }

      if (urlPath === '/api/studio/generate-image' && req.method === 'POST') {
        const payload = JSON.parse(body.toString('utf8')) as {
          prompt?: string
          width?: number
          height?: number
          steps?: number
          filename?: string
          target?: ImageGenTarget
          projectId?: string
        }
        const generated = await imageGen.generateImage({
          prompt: payload.prompt ?? '',
          width: payload.width,
          height: payload.height,
          steps: payload.steps,
          filename: payload.filename,
          target: payload.target,
          projectId: payload.projectId,
        })
        sendJson(res, 200, generated)
        return
      }

      if (urlPath === '/api/studio/staged' && req.method === 'GET') {
        sendJson(res, 200, studio.getStagedMedia(8))
        return
      }

      if (urlPath === '/api/studio/staged/assets' && req.method === 'GET') {
        sendJson(res, 200, { assets: studio.listStagedAssets() })
        return
      }

      const stagedAssetMatch = /^\/api\/studio\/staged\/assets\/([^/]+)$/.exec(
        urlPath,
      )
      if (stagedAssetMatch && req.method === 'GET') {
        const assetName = decodeURIComponent(stagedAssetMatch[1])
        serveFileWithRange(req, res, studio.resolveStagedAssetPath(assetName), false)
        return
      }

      if (urlPath === '/api/studio/stage-assets' && req.method === 'POST') {
        const payload = JSON.parse(body.toString('utf8')) as {
          assets?: StagedAssetPayload[]
        }
        const staged = await studio.stageAssetsFromFramer(payload.assets ?? [])
        sendJson(res, 200, staged)
        return
      }

      if (urlPath === '/api/studio/staged/flow.png' && req.method === 'GET') {
        serveFileWithRange(
          req,
          res,
          studio.resolveStagedFilePath('staged_flow.png'),
          false,
        )
        return
      }

      if (urlPath === '/api/studio/stage' && req.method === 'POST') {
        const payload = JSON.parse(body.toString('utf8')) as StagedMediaPayload
        const staged = await studio.stageMediaFromFramer(payload)
        sendJson(res, 200, staged)
        return
      }

      if (urlPath === '/api/studio/analyze-audio' && req.method === 'POST') {
        const fileName = query.get('filename') || 'track.wav'
        let bytes: Uint8Array
        let resolvedName = fileName
        const contentType = String(req.headers['content-type'] ?? '')
        if (contentType.includes('application/json')) {
          const parsed = JSON.parse(body.toString('utf8')) as {
            fileName?: string
            base64?: string
          }
          resolvedName = parsed.fileName || fileName
          bytes = new Uint8Array(Buffer.from(parsed.base64 ?? '', 'base64'))
        } else {
          bytes = new Uint8Array(body)
        }
        const result = await studio.analyzeAudioBuffer(resolvedName, bytes)
        sendJson(res, 200, result)
        return
      }

      const uploadFlowMatch = /^\/api\/studio\/uploads\/([^/]+)\/flow\.png$/.exec(
        urlPath,
      )
      if (uploadFlowMatch && req.method === 'GET') {
        const fileId = decodeURIComponent(uploadFlowMatch[1])
        serveFileWithRange(
          req,
          res,
          studio.resolveUploadFlowPngPath(fileId),
          false,
        )
        return
      }

      const projectFilesMatch = /^\/api\/studio\/projects\/([^/]+)\/files\/(.+)$/.exec(
        urlPath,
      )
      if (projectFilesMatch && req.method === 'GET') {
        const projectId = decodeURIComponent(projectFilesMatch[1])
        const relPath = decodeURIComponent(projectFilesMatch[2])
        const absPath = studio.resolveProjectFilePath(projectId, relPath)
        const isDownload = query.get('download') === '1'
        serveFileWithRange(req, res, absPath, isDownload)
        return
      }

      const projectActionMatch = /^\/api\/studio\/projects\/([^/]+)\/(preview|render-audio|render-video)$/.exec(
        urlPath,
      )
      if (projectActionMatch && req.method === 'POST') {
        const projectId = decodeURIComponent(projectActionMatch[1])
        const action = projectActionMatch[2]
        const opts =
          body.length > 0
            ? (JSON.parse(body.toString('utf8')) as Record<string, unknown>)
            : {}

        if (action === 'preview') {
          const preview = await studio.previewProjectFrames(projectId, {
            width: typeof opts.width === 'number' ? opts.width : 1280,
            height: typeof opts.height === 'number' ? opts.height : 720,
          })
          sendJson(res, 200, {
            project: studio.getProjectSummary(projectId),
            durSec: preview.durSec,
            eventsCount: preview.eventsCount,
            readcheckReport: preview.readcheckReport,
          })
          return
        }

        if (action === 'render-audio') {
          const audioRes = await studio.renderAudioMix(projectId, {
            force: opts.force === true,
          })
          sendJson(res, 200, {
            project: studio.getProjectSummary(projectId),
            flowSummary: audioRes.flowSummary,
            logs: audioRes.logs,
          })
          return
        }

        if (action === 'render-video') {
          const renderRes = await studio.renderAdToFramer(projectId, {
            fps: typeof opts.fps === 'number' ? opts.fps : 24,
            width: typeof opts.width === 'number' ? opts.width : 1920,
            height: typeof opts.height === 'number' ? opts.height : 1080,
            grain: typeof opts.grain === 'number' ? opts.grain : 0,
            workers: typeof opts.workers === 'number' ? opts.workers : 1,
          })
          sendJson(res, 200, renderRes)
          return
        }
      }

      const singleProjectMatch = /^\/api\/studio\/projects\/([^/]+)$/.exec(urlPath)
      if (singleProjectMatch && req.method === 'GET') {
        const projectId = decodeURIComponent(singleProjectMatch[1])
        sendJson(res, 200, { project: studio.getProjectSummary(projectId) })
        return
      }

      // HyperFrames REST API
      if (urlPath === '/api/studio/hyperframes/projects' && req.method === 'GET') {
        sendJson(res, 200, {
          projects: hyperframes.listProjects(),
          jobs: hyperframes.listRenderJobs(),
        })
        return
      }

      const hfJobMatch = /^\/api\/studio\/hyperframes\/jobs\/([^/]+)$/.exec(urlPath)
      if (hfJobMatch && req.method === 'GET') {
        const jobId = decodeURIComponent(hfJobMatch[1])
        sendJson(res, 200, { job: hyperframes.getRenderJob(jobId) })
        return
      }

      const hfFileMatch = /^\/api\/studio\/hyperframes\/projects\/([^/]+)\/files\/(.+)$/.exec(
        urlPath,
      )
      if (hfFileMatch && req.method === 'GET') {
        const projectId = decodeURIComponent(hfFileMatch[1])
        const relPath = decodeURIComponent(hfFileMatch[2])
        const absPath = hyperframes.resolveProjectFilePath(projectId, relPath)
        const isDownload = query.get('download') === '1'
        serveFileWithRange(req, res, absPath, isDownload)
        return
      }

      sendJson(res, 404, { error: `Unknown studio endpoint: ${urlPath}` })
    } catch (error) {
      sendJson(res, 500, {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return { studio, hyperframes, imageGen, mcp, middleware }
}

