import { type ChildProcess, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildRigCss,
  buildRigJs,
  type RigCue,
  type RigMove,
  type RigParts,
  VALID_RIG_MOVES,
} from './hyperframesRig.ts'
import {
  decodeBase64Payload,
  mimeTypeForName,
  safeResolveInside,
  sanitizeProjectId,
} from './studioService.ts'

export type HyperframesQuality = 'draft' | 'standard' | 'high'
export type HyperframesRenderStatus =
  | 'queued'
  | 'rendering'
  | 'completed'
  | 'failed'

export interface HyperframesRenderJob {
  jobId: string
  projectId: string
  status: HyperframesRenderStatus
  progress: number
  stage: string
  fps: number
  width: number
  height: number
  quality: HyperframesQuality
  outputFile: string | null
  downloadUrl: string | null
  error: string | null
  logs: string
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export interface HyperframesProjectSummary {
  id: string
  title: string
  hasIndexHtml: boolean
  hasRig: boolean
  durationSec: number | null
  width: number | null
  height: number | null
  assets: Array<{ name: string; size: number; mimeType: string; url: string }>
  outputs: Array<{ name: string; size: number; url: string }>
  latestMp4Url: string | null
  updatedAt: string
}

const ALLOWED_TEXT_EXTS = new Set([
  '.html',
  '.css',
  '.js',
  '.mjs',
  '.json',
  '.svg',
  '.txt',
  '.md',
])

const ALLOWED_ASSET_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.wav',
  '.mp3',
  '.m4a',
  '.ogg',
  '.mp4',
  '.webm',
])

const MAX_ASSET_BYTES = 50 * 1024 * 1024
const MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_JOB_LOG_CHARS = 32 * 1024

function sanitizeAssetFilename(rawName: string): string {
  const base = path.basename(rawName.trim()).replace(/^\.+/, '')
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_')
  if (!cleaned || cleaned.startsWith('.')) {
    throw new Error(`Invalid asset filename "${rawName}".`)
  }
  const ext = path.extname(cleaned).toLowerCase()
  if (!ALLOWED_ASSET_EXTS.has(ext)) {
    throw new Error(
      `Unsupported asset extension "${ext || '(none)'}". Allowed: ${[...ALLOWED_ASSET_EXTS].join(', ')}`,
    )
  }
  return cleaned
}

function validateEvenDimension(value: unknown, fallback: number, label: string): number {
  const raw = value === undefined || value === null ? fallback : Number(value)
  if (!Number.isFinite(raw) || raw < 16 || raw > 4096) {
    throw new Error(`${label} must be between 16 and 4096 (got ${String(value)}).`)
  }
  const rounded = Math.round(raw)
  return rounded % 2 === 0 ? rounded : rounded - 1
}

function validateDuration(value: unknown, fallback: number): number {
  const raw = value === undefined || value === null ? fallback : Number(value)
  if (!Number.isFinite(raw) || raw < 0.5 || raw > 600) {
    throw new Error(`duration must be between 0.5 and 600 seconds (got ${String(value)}).`)
  }
  return Number(raw.toFixed(3))
}

function validateFps(value: unknown, fallback: number): number {
  const raw = value === undefined || value === null ? fallback : Number(value)
  if (!Number.isFinite(raw) || raw < 1 || raw > 60) {
    throw new Error(`fps must be between 1 and 60 (got ${String(value)}).`)
  }
  return Math.round(raw)
}

function validateCues(rawCues: unknown): RigCue[] {
  if (!Array.isArray(rawCues)) return []
  return rawCues.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`rig_cues[${idx}] must be an object.`)
    }
    const obj = item as Record<string, unknown>
    const move = String(obj.move ?? '') as RigMove
    if (!VALID_RIG_MOVES.includes(move)) {
      throw new Error(
        `Invalid rig move "${move}" at rig_cues[${idx}]. Valid moves: ${VALID_RIG_MOVES.join(', ')}.`,
      )
    }
    const start = Number(obj.start ?? 0)
    const duration = Number(obj.duration ?? 1)
    if (!Number.isFinite(start) || start < 0) {
      throw new Error(`rig_cues[${idx}].start must be >= 0.`)
    }
    if (!Number.isFinite(duration) || duration <= 0 || duration > 600) {
      throw new Error(`rig_cues[${idx}].duration must be between 0 and 600.`)
    }
    const intensity =
      obj.intensity !== undefined ? Math.max(0, Math.min(2, Number(obj.intensity))) : 1
    return { move, start, duration, intensity }
  })
}

export class HyperframesService {
  readonly rootDir: string
  readonly projectsDir: string
  readonly cliEntry: string
  readonly ffmpegBin: string | null
  readonly ffprobeBin: string | null
  readonly stagedAssetsDir: string
  readonly stagedFramesDir: string

  private jobs = new Map<string, HyperframesRenderJob>()
  private activeProcs = new Map<string, ChildProcess>()

  constructor(rootDir: string = process.cwd()) {
    this.rootDir = path.resolve(rootDir)
    this.projectsDir = path.join(this.rootDir, '.framer-workspace', 'hyperframes')
    this.stagedAssetsDir = path.join(
      this.rootDir,
      '.framer-workspace',
      'staged',
      'assets',
    )
    this.stagedFramesDir = path.join(
      this.rootDir,
      '.framer-workspace',
      'staged',
      'frames',
    )
    this.cliEntry = path.join(
      this.rootDir,
      'node_modules',
      'hyperframes',
      'bin',
      'hyperframes.mjs',
    )

    const lemoFfmpeg = path.join(this.rootDir, 'lemo-opuscar', '.bin', 'ffmpeg')
    const lemoFfprobe = path.join(this.rootDir, 'lemo-opuscar', '.bin', 'ffprobe')
    this.ffmpegBin =
      process.env.HYPERFRAMES_FFMPEG_PATH ||
      (fs.existsSync(lemoFfmpeg) ? lemoFfmpeg : null)
    this.ffprobeBin =
      process.env.HYPERFRAMES_FFPROBE_PATH ||
      (fs.existsSync(lemoFfprobe) ? lemoFfprobe : null)
  }

  private ensureDir(dir: string) {
    fs.mkdirSync(dir, { recursive: true })
  }

  private findBrowserExecutable(): string | null {
    const envBrowser =
      process.env.HYPERFRAMES_BROWSER_PATH ||
      process.env.PUPPETEER_EXECUTABLE_PATH ||
      process.env.PLAYWRIGHT_CHROME
    if (envBrowser && fs.existsSync(envBrowser)) return envBrowser

    const searchRoots = [
      process.env.PLAYWRIGHT_BROWSERS_PATH,
      path.join(os.homedir(), '.cache', 'ms-playwright'),
      '/ms-playwright',
    ].filter((p): p is string => Boolean(p && fs.existsSync(p)))

    for (const base of searchRoots) {
      try {
        for (const entry of fs.readdirSync(base)) {
          if (!entry.startsWith('chromium')) continue
          const candidates = [
            path.join(base, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
            path.join(base, entry, 'chrome-linux', 'chrome'),
            path.join(base, entry, 'chrome-linux64', 'chrome'),
          ]
          const hit = candidates.find((c) => fs.existsSync(c))
          if (hit) return hit
        }
      } catch {
        // ignore unreadable browser cache dirs
      }
    }
    return null
  }

  private getCliEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HYPERFRAMES_NO_TELEMETRY: '1',
    }
    if (this.ffmpegBin) env.HYPERFRAMES_FFMPEG_PATH = this.ffmpegBin
    if (this.ffprobeBin) env.HYPERFRAMES_FFPROBE_PATH = this.ffprobeBin
    const browser = this.findBrowserExecutable()
    if (browser) {
      env.HYPERFRAMES_BROWSER_PATH = browser
    }
    return env
  }

  private runCli(
    args: string[],
    cwd: string,
    timeoutMs: number = 180_000,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    if (!fs.existsSync(this.cliEntry)) {
      return Promise.reject(
        new Error('hyperframes CLI not installed (node_modules/hyperframes/bin/hyperframes.mjs missing).'),
      )
    }
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [this.cliEntry, ...args], {
        cwd,
        env: this.getCliEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        reject(new Error(`HyperFrames CLI timed out after ${Math.round(timeoutMs / 1000)}s`))
      }, timeoutMs)

      child.stdout.on('data', (chunk: Buffer) => {
        stdout = (stdout + chunk.toString('utf8')).slice(-MAX_JOB_LOG_CHARS)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-MAX_JOB_LOG_CHARS)
      })
      child.on('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve({ code: code ?? 1, stdout, stderr })
      })
    })
  }

  private requireProjectDir(projectId: string): { safeId: string; projDir: string } {
    const safeId = sanitizeProjectId(projectId)
    const projDir = path.join(this.projectsDir, safeId)
    if (!fs.existsSync(projDir)) {
      throw new Error(`HyperFrames project "${safeId}" does not exist.`)
    }
    return { safeId, projDir }
  }

  createOrEditComposition(options: {
    projectId: string
    title?: string
    width?: number
    height?: number
    duration?: number
    background?: string
    audioFile?: string
    html?: string
    files?: Record<string, string>
    includeCharacterRig?: boolean
    rigCues?: unknown
    rigParts?: RigParts
    rigScale?: number
    rigX?: number
    rigY?: number
    accentColor?: string
    skinColor?: string
    suitColor?: string
  }): {
    projectId: string
    projectDir: string
    writtenFiles: string[]
    summary: HyperframesProjectSummary
  } {
    const safeId = sanitizeProjectId(options.projectId)
    const projDir = path.join(this.projectsDir, safeId)
    this.ensureDir(projDir)

    const width = validateEvenDimension(options.width, 1280, 'width')
    const height = validateEvenDimension(options.height, 720, 'height')
    const duration = validateDuration(options.duration, 5)
    const writtenFiles: string[] = []

    const cues = validateCues(options.rigCues)
    const shouldBuildRig =
      options.includeCharacterRig === true || cues.length > 0

    if (shouldBuildRig) {
      fs.writeFileSync(path.join(projDir, 'rig.css'), buildRigCss(), 'utf8')
      fs.writeFileSync(
        path.join(projDir, 'rig.js'),
        buildRigJs({
          compositionId: 'root',
          duration,
          cues,
          parts: options.rigParts,
          scale: options.rigScale,
          x: options.rigX,
          y: options.rigY,
          accentColor: options.accentColor,
          skinColor: options.skinColor,
          suitColor: options.suitColor,
        }),
        'utf8',
      )
      writtenFiles.push('rig.css', 'rig.js')
    }

    if (options.files) {
      for (const [relPath, content] of Object.entries(options.files)) {
        const target = safeResolveInside(projDir, relPath)
        const ext = path.extname(target).toLowerCase()
        if (!ALLOWED_TEXT_EXTS.has(ext)) {
          throw new Error(
            `Disallowed text file extension "${ext}" for "${relPath}".`,
          )
        }
        const byteLen = Buffer.byteLength(content, 'utf8')
        if (byteLen > MAX_TEXT_BYTES) {
          throw new Error(`File "${relPath}" exceeds 2 MB text limit.`)
        }
        this.ensureDir(path.dirname(target))
        fs.writeFileSync(target, content, 'utf8')
        writtenFiles.push(path.relative(projDir, target).replace(/\\/g, '/'))
      }
    }

    if (typeof options.html === 'string' && options.html.trim().length > 0) {
      if (Buffer.byteLength(options.html, 'utf8') > MAX_TEXT_BYTES) {
        throw new Error('html exceeds 2 MB limit.')
      }
      fs.writeFileSync(path.join(projDir, 'index.html'), options.html, 'utf8')
      if (!writtenFiles.includes('index.html')) writtenFiles.push('index.html')
    } else if (
      !fs.existsSync(path.join(projDir, 'index.html')) ||
      shouldBuildRig
    ) {
      const bg =
        options.background ||
        'radial-gradient(circle at 50% 35%, #1e293b 0%, #090d16 75%)'
      const titleText = (options.title || safeId).replace(/[<>&"]/g, '')
      const audioTag = options.audioFile
        ? `\n    <audio class="clip" src="${options.audioFile.replace(/"/g, '')}" data-start="0" data-duration="${duration}"></audio>`
        : ''
      const rigLinks = shouldBuildRig
        ? `\n    <link rel="stylesheet" href="rig.css" />`
        : ''
      const rigStage = shouldBuildRig
        ? `\n    <div id="hf-character-stage" class="hf-rig-stage clip" data-start="0" data-duration="${duration}"></div>`
        : ''
      const rigScript = shouldBuildRig
        ? `\n  <script src="rig.js"></script>`
        : ''

      const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${titleText}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
      background: ${bg};
      font-family: system-ui, -apple-system, sans-serif;
    }
    #root {
      position: relative;
      width: ${width}px;
      height: ${height}px;
    }
  </style>${rigLinks}
</head>
<body>
  <div id="root" data-composition-id="root" data-start="0" data-duration="${duration}" data-width="${width}" data-height="${height}">${rigStage}${audioTag}
  </div>${rigScript}
</body>
</html>
`
      fs.writeFileSync(path.join(projDir, 'index.html'), indexHtml, 'utf8')
      if (!writtenFiles.includes('index.html')) writtenFiles.push('index.html')
    }

    return {
      projectId: safeId,
      projectDir: projDir,
      writtenFiles: [...new Set(writtenFiles)],
      summary: this.getProjectSummary(safeId),
    }
  }

  uploadAsset(options: {
    projectId: string
    name: string
    base64?: string
    fromStagedName?: string
    targetPath?: string
  }): {
    projectId: string
    targetPath: string
    bytes: number
    mimeType: string
    relativeUrl: string
    apiUrl: string
  } {
    const safeId = sanitizeProjectId(options.projectId)
    const projDir = path.join(this.projectsDir, safeId)
    this.ensureDir(projDir)

    const cleanName = sanitizeAssetFilename(options.name)
    const relTarget = options.targetPath?.trim()
      ? options.targetPath.trim()
      : `assets/${cleanName}`
    const target = safeResolveInside(projDir, relTarget)
    const targetExt = path.extname(target).toLowerCase()
    if (!ALLOWED_ASSET_EXTS.has(targetExt)) {
      throw new Error(`Unsupported target asset extension "${targetExt}".`)
    }

    this.ensureDir(path.dirname(target))

    if (options.fromStagedName) {
      const stagedClean = sanitizeAssetFilename(options.fromStagedName)
      const src = [
        path.join(this.stagedAssetsDir, stagedClean),
        path.join(this.stagedFramesDir, stagedClean),
      ].find((p) => fs.existsSync(p) && fs.statSync(p).isFile())
      if (!src) {
        throw new Error(`Staged asset "${options.fromStagedName}" not found.`)
      }
      const size = fs.statSync(src).size
      if (size > MAX_ASSET_BYTES) {
        throw new Error(`Asset "${stagedClean}" exceeds 50 MB limit.`)
      }
      fs.copyFileSync(src, target)
    } else if (options.base64) {
      const buf = decodeBase64Payload(options.base64)
      if (buf.length === 0) {
        throw new Error('Decoded asset payload is empty.')
      }
      if (buf.length > MAX_ASSET_BYTES) {
        throw new Error('Uploaded asset exceeds 50 MB limit.')
      }
      fs.writeFileSync(target, buf)
    } else {
      throw new Error('Provide either base64 or from_staged_name.')
    }

    const rel = path.relative(projDir, target).replace(/\\/g, '/')
    const encodedRel = rel.split('/').map(encodeURIComponent).join('/')
    return {
      projectId: safeId,
      targetPath: rel,
      bytes: fs.statSync(target).size,
      mimeType: mimeTypeForName(rel),
      relativeUrl: rel,
      apiUrl: `/api/studio/hyperframes/projects/${encodeURIComponent(safeId)}/files/${encodedRel}`,
    }
  }

  async previewFrames(
    projectId: string,
    options: { timestamps?: number[]; count?: number } = {},
  ): Promise<{
    projectId: string
    frames: Array<{ name: string; base64: string; mimeType: string }>
  }> {
    const { safeId, projDir } = this.requireProjectDir(projectId)
    if (!fs.existsSync(path.join(projDir, 'index.html'))) {
      throw new Error(`Project "${safeId}" has no index.html.`)
    }

    const outDir = path.join(projDir, '.preview-stills')
    fs.rmSync(outDir, { recursive: true, force: true })
    this.ensureDir(outDir)

    const args = ['snapshot', projDir, '--out', outDir, '--no-end']
    if (options.timestamps && options.timestamps.length > 0) {
      const valid = options.timestamps
        .filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)
        .slice(0, 12)
      if (valid.length === 0) {
        throw new Error('timestamps must contain non-negative numbers.')
      }
      args.push('--at', valid.join(','))
    } else {
      const count = Math.max(1, Math.min(10, Math.round(options.count ?? 4)))
      args.push('--frames', String(count))
    }

    const res = await this.runCli(args, projDir, 180_000)
    if (res.code !== 0) {
      throw new Error(
        `HyperFrames snapshot failed (exit ${res.code}): ${res.stderr.trim() || res.stdout.trim()}`,
      )
    }

    const pngs = fs
      .readdirSync(outDir)
      .filter((f) => f.toLowerCase().endsWith('.png'))
      .sort()
    if (pngs.length === 0) {
      throw new Error('HyperFrames snapshot produced no PNG frames.')
    }

    return {
      projectId: safeId,
      frames: pngs.map((name) => ({
        name,
        mimeType: 'image/png',
        base64: fs.readFileSync(path.join(outDir, name)).toString('base64'),
      })),
    }
  }

  startRenderJob(
    projectId: string,
    options: {
      fps?: number
      width?: number
      height?: number
      quality?: HyperframesQuality
      outputName?: string
    } = {},
  ): HyperframesRenderJob {
    const { safeId, projDir } = this.requireProjectDir(projectId)
    if (!fs.existsSync(path.join(projDir, 'index.html'))) {
      throw new Error(`Project "${safeId}" has no index.html.`)
    }
    if (!fs.existsSync(this.cliEntry)) {
      throw new Error('hyperframes CLI is not installed.')
    }

    const fps = validateFps(options.fps, 24)
    const width = validateEvenDimension(options.width, 1280, 'width')
    const height = validateEvenDimension(options.height, 720, 'height')
    const quality: HyperframesQuality =
      options.quality === 'draft' ||
      options.quality === 'high' ||
      options.quality === 'standard'
        ? options.quality
        : 'standard'

    const rawOutName = options.outputName?.trim() || `${safeId}.mp4`
    const safeOutBase = path
      .basename(rawOutName)
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
    const outFileName = safeOutBase.endsWith('.mp4')
      ? safeOutBase
      : `${safeOutBase}.mp4`
    const outRelPath = `renders/${outFileName}`
    const outAbsPath = safeResolveInside(projDir, outRelPath)
    this.ensureDir(path.dirname(outAbsPath))

    const jobId = `hf_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const now = new Date().toISOString()
    const job: HyperframesRenderJob = {
      jobId,
      projectId: safeId,
      status: 'queued',
      progress: 0,
      stage: 'Queued',
      fps,
      width,
      height,
      quality,
      outputFile: outRelPath,
      downloadUrl: null,
      error: null,
      logs: '',
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    }
    this.jobs.set(jobId, job)

    // Launch background render so MCP request returns immediately
    queueMicrotask(() => {
      this.executeRenderJob(job, projDir, outAbsPath)
    })

    return { ...job }
  }

  private executeRenderJob(
    job: HyperframesRenderJob,
    projDir: string,
    outAbsPath: string,
  ) {
    job.status = 'rendering'
    job.stage = 'Starting HyperFrames renderer'
    job.progress = 5
    job.updatedAt = new Date().toISOString()

    const args = [
      this.cliEntry,
      'render',
      projDir,
      '--output',
      outAbsPath,
      '--fps',
      String(job.fps),
      '--quality',
      job.quality,
      '--workers',
      '1',
      '--no-browser-gpu',
    ]

    const child = spawn(process.execPath, args, {
      cwd: projDir,
      env: this.getCliEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    this.activeProcs.set(job.jobId, child)

    const appendLog = (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      job.logs = (job.logs + text).slice(-MAX_JOB_LOG_CHARS)
      job.updatedAt = new Date().toISOString()

      const pctMatch = /(\d{1,3})%/.exec(text)
      if (pctMatch) {
        const pct = Math.max(5, Math.min(99, Number.parseInt(pctMatch[1], 10)))
        if (pct > job.progress) job.progress = pct
      }
      if (/captur|frame|seek/i.test(text)) {
        job.stage = 'Rendering frames'
      } else if (/encod|mux|ffmpeg/i.test(text)) {
        job.stage = 'Encoding MP4'
        if (job.progress < 85) job.progress = 85
      }
    }

    child.stdout.on('data', appendLog)
    child.stderr.on('data', appendLog)

    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      job.status = 'failed'
      job.stage = 'Timed out'
      job.error = 'Render timed out after 10 minutes.'
      job.updatedAt = new Date().toISOString()
      this.activeProcs.delete(job.jobId)
    }, 600_000)

    child.on('error', (err) => {
      clearTimeout(timer)
      this.activeProcs.delete(job.jobId)
      job.status = 'failed'
      job.stage = 'Spawn failed'
      job.error = err.message
      job.updatedAt = new Date().toISOString()
    })

    child.on('close', (code) => {
      clearTimeout(timer)
      this.activeProcs.delete(job.jobId)
      job.updatedAt = new Date().toISOString()

      if (code === 0 && fs.existsSync(outAbsPath) && fs.statSync(outAbsPath).size > 0) {
        job.status = 'completed'
        job.progress = 100
        job.stage = 'Completed'
        job.completedAt = new Date().toISOString()
        const encodedRel = (job.outputFile ?? '')
          .split('/')
          .map(encodeURIComponent)
          .join('/')
        job.downloadUrl = `/api/studio/hyperframes/projects/${encodeURIComponent(job.projectId)}/files/${encodedRel}?download=1`
      } else if (job.status !== 'failed') {
        job.status = 'failed'
        job.stage = 'Failed'
        job.error = `hyperframes render exited with code ${code ?? 1}.`
      }
    })
  }

  getRenderJob(jobId: string): HyperframesRenderJob {
    const job = this.jobs.get(jobId)
    if (!job) {
      throw new Error(`Render job "${jobId}" not found.`)
    }
    return { ...job }
  }

  listRenderJobs(projectId?: string): HyperframesRenderJob[] {
    const all = [...this.jobs.values()]
    const filtered = projectId
      ? all.filter((j) => j.projectId === sanitizeProjectId(projectId))
      : all
    return filtered
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((j) => ({ ...j }))
  }

  listProjects(): HyperframesProjectSummary[] {
    if (!fs.existsSync(this.projectsDir)) return []
    return fs
      .readdirSync(this.projectsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => this.getProjectSummary(d.name))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  getProjectSummary(projectId: string): HyperframesProjectSummary {
    const { safeId, projDir } = this.requireProjectDir(projectId)
    const baseUrl = `/api/studio/hyperframes/projects/${encodeURIComponent(safeId)}/files`
    const indexPath = path.join(projDir, 'index.html')
    const hasIndexHtml = fs.existsSync(indexPath)
    let title = safeId
    let durationSec: number | null = null
    let width: number | null = null
    let height: number | null = null

    if (hasIndexHtml) {
      const html = fs.readFileSync(indexPath, 'utf8')
      const tMatch = /<title>([^<]+)<\/title>/i.exec(html)
      if (tMatch) title = tMatch[1].trim()
      const dMatch = /data-duration="([^"]+)"/.exec(html)
      if (dMatch) {
        const parsed = Number.parseFloat(dMatch[1])
        if (Number.isFinite(parsed)) durationSec = parsed
      }
      const wMatch = /data-width="([^"]+)"/.exec(html)
      if (wMatch) {
        const parsed = Number.parseInt(wMatch[1], 10)
        if (Number.isFinite(parsed)) width = parsed
      }
      const hMatch = /data-height="([^"]+)"/.exec(html)
      if (hMatch) {
        const parsed = Number.parseInt(hMatch[1], 10)
        if (Number.isFinite(parsed)) height = parsed
      }
    }

    const assetsDir = path.join(projDir, 'assets')
    const assets = fs.existsSync(assetsDir)
      ? fs
          .readdirSync(assetsDir, { withFileTypes: true })
          .filter((d) => d.isFile() && !d.name.startsWith('.'))
          .map((d) => {
            const st = fs.statSync(path.join(assetsDir, d.name))
            return {
              name: d.name,
              size: st.size,
              mimeType: mimeTypeForName(d.name),
              url: `${baseUrl}/assets/${encodeURIComponent(d.name)}`,
            }
          })
          .sort((a, b) => a.name.localeCompare(b.name))
      : []

    const rendersDir = path.join(projDir, 'renders')
    const outputs = fs.existsSync(rendersDir)
      ? fs
          .readdirSync(rendersDir, { withFileTypes: true })
          .filter((d) => d.isFile() && d.name.endsWith('.mp4'))
          .map((d) => {
            const st = fs.statSync(path.join(rendersDir, d.name))
            return {
              name: d.name,
              size: st.size,
              url: `${baseUrl}/renders/${encodeURIComponent(d.name)}`,
            }
          })
          .sort((a, b) => a.name.localeCompare(b.name))
      : []

    const stat = fs.statSync(projDir)
    return {
      id: safeId,
      title,
      hasIndexHtml,
      hasRig: fs.existsSync(path.join(projDir, 'rig.js')),
      durationSec,
      width,
      height,
      assets,
      outputs,
      latestMp4Url: outputs[0]?.url ?? null,
      updatedAt: stat.mtime.toISOString(),
    }
  }

  resolveProjectFilePath(projectId: string, relPath: string): string {
    const { projDir } = this.requireProjectDir(projectId)
    return safeResolveInside(projDir, relPath)
  }
}
