import fs from 'node:fs'
import path from 'node:path'
import {
  decodeBase64Payload,
  mimeTypeForName,
  safeResolveInside,
  sanitizeProjectId,
} from './studioService.ts'

const NVIDIA_FLUX_URL =
  'https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux-3-image-klein'

export type ImageGenTarget = 'staged' | 'hyperframes' | 'lemo'

export interface GenerateImageOptions {
  prompt: string
  width?: number
  height?: number
  steps?: number
  image?: string[]
  filename?: string
  target?: ImageGenTarget
  projectId?: string
  nvidiaApiKey?: string
}

export interface GeneratedImageResult {
  filename: string
  target: ImageGenTarget
  projectId: string | null
  targetPath: string
  mimeType: string
  bytes: number
  apiUrl: string
  base64: string
}

function detectImageFormat(buf: Buffer): { ext: string; mimeType: string } {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return { ext: '.png', mimeType: 'image/png' }
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mimeType: 'image/jpeg' }
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: '.webp', mimeType: 'image/webp' }
  }
  return { ext: '.png', mimeType: 'image/png' }
}

function clampEvenDim(value: unknown, fallback: number): number {
  const n = value === undefined || value === null ? fallback : Number(value)
  if (!Number.isFinite(n) || n < 256 || n > 2048) {
    throw new Error(`width/height must be between 256 and 2048 (got ${String(value)}).`)
  }
  const rounded = Math.round(n)
  return rounded % 2 === 0 ? rounded : rounded - 1
}

function clampSteps(value: unknown, fallback: number): number {
  const n = value === undefined || value === null ? fallback : Number(value)
  if (!Number.isFinite(n) || n < 1 || n > 50) {
    throw new Error(`steps must be between 1 and 50 (got ${String(value)}).`)
  }
  return Math.round(n)
}

function sanitizeImageFilename(rawName: string | undefined, ext: string): string {
  const base = rawName?.trim()
    ? path.basename(rawName.trim()).replace(/^\.+/, '')
    : `flux_${Date.now()}${ext}`
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_')
  if (!cleaned) return `flux_${Date.now()}${ext}`
  const existingExt = path.extname(cleaned).toLowerCase()
  if (existingExt === '.png' || existingExt === '.jpg' || existingExt === '.jpeg' || existingExt === '.webp') {
    return cleaned.slice(0, -existingExt.length) + ext
  }
  return `${cleaned}${ext}`
}

export class ImageGenService {
  readonly rootDir: string
  readonly workspaceDir: string
  readonly nvidiaKeyFile: string
  readonly stagedAssetsDir: string
  readonly hyperframesDir: string
  readonly filmsDir: string

  constructor(rootDir: string = process.cwd()) {
    this.rootDir = path.resolve(rootDir)
    this.workspaceDir = path.join(this.rootDir, '.framer-workspace')
    this.nvidiaKeyFile = path.join(this.workspaceDir, 'nvidia_key.txt')
    this.stagedAssetsDir = path.join(this.workspaceDir, 'staged', 'assets')
    this.hyperframesDir = path.join(this.workspaceDir, 'hyperframes')
    this.filmsDir = path.join(this.rootDir, 'lemo-opuscar', 'films')
  }

  getKeyStatus(): { hasEnvKey: boolean; hasStoredKey: boolean; ready: boolean } {
    const hasEnvKey = Boolean((process.env.NVIDIA_API_KEY ?? '').trim())
    let hasStoredKey = false
    try {
      hasStoredKey =
        fs.existsSync(this.nvidiaKeyFile) &&
        fs.readFileSync(this.nvidiaKeyFile, 'utf8').trim().length > 0
    } catch {
      hasStoredKey = false
    }
    return { hasEnvKey, hasStoredKey, ready: hasEnvKey || hasStoredKey }
  }

  saveApiKey(apiKey: string): void {
    const cleaned = apiKey.trim()
    if (!cleaned) {
      throw new Error('apiKey is required')
    }
    fs.mkdirSync(this.workspaceDir, { recursive: true })
    fs.writeFileSync(this.nvidiaKeyFile, cleaned, {
      encoding: 'utf8',
      mode: 0o600,
    })
  }

  private resolveApiKey(override?: string): string {
    const supplied = override?.trim()
    if (supplied) return supplied
    const envKey = (process.env.NVIDIA_API_KEY ?? '').trim()
    if (envKey) return envKey
    if (fs.existsSync(this.nvidiaKeyFile)) {
      const stored = fs.readFileSync(this.nvidiaKeyFile, 'utf8').trim()
      if (stored) return stored
    }
    throw new Error(
      'NVIDIA_API_KEY is not configured. Set NVIDIA_API_KEY in the server environment or save it in Framer Studio.',
    )
  }

  private resolveReferenceImages(inputs?: string[]): string[] | undefined {
    if (!Array.isArray(inputs) || inputs.length === 0) return undefined
    const resolved: string[] = []
    for (const item of inputs.slice(0, 4)) {
      const trimmed = String(item ?? '').trim()
      if (!trimmed) continue
      if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) {
        resolved.push(trimmed)
        continue
      }
      // Allow referencing a staged asset by filename
      const cleanName = path.basename(trimmed)
      const stagedPath = safeResolveInside(this.stagedAssetsDir, cleanName)
      if (fs.existsSync(stagedPath) && fs.statSync(stagedPath).isFile()) {
        const mime = mimeTypeForName(cleanName)
        const b64 = fs.readFileSync(stagedPath).toString('base64')
        resolved.push(`data:${mime};base64,${b64}`)
        continue
      }
      throw new Error(
        `Reference image "${trimmed}" must be a data:image/...;base64,... URL or an existing staged asset filename.`,
      )
    }
    return resolved.length > 0 ? resolved : undefined
  }

  async generateImage(options: GenerateImageOptions): Promise<GeneratedImageResult> {
    const prompt = String(options.prompt ?? '').trim()
    if (!prompt) {
      throw new Error('prompt is required.')
    }
    if (prompt.length > 4000) {
      throw new Error('prompt must be 4000 characters or fewer.')
    }

    const width = clampEvenDim(options.width, 1024)
    const height = clampEvenDim(options.height, 1024)
    const steps = clampSteps(options.steps, 28)
    const target: ImageGenTarget =
      options.target === 'hyperframes' || options.target === 'lemo'
        ? options.target
        : 'staged'

    if ((target === 'hyperframes' || target === 'lemo') && !options.projectId?.trim()) {
      throw new Error(`project_id is required when target="${target}".`)
    }

    const apiKey = this.resolveApiKey(options.nvidiaApiKey)
    const refImages = this.resolveReferenceImages(options.image)

    const body: Record<string, unknown> = {
      prompt,
      width,
      height,
      steps,
    }
    if (refImages) {
      body.image = refImages
    }

    const resp = await fetch(NVIDIA_FLUX_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    })

    const rawText = await resp.text()
    if (!resp.ok) {
      throw new Error(
        `NVIDIA Flux API failed (HTTP ${resp.status}): ${rawText.slice(0, 400)}`,
      )
    }

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>
    } catch {
      throw new Error('NVIDIA Flux API returned non-JSON response.')
    }

    let b64: string | null = null
    if (Array.isArray(parsed.artifacts) && parsed.artifacts.length > 0) {
      const first = parsed.artifacts[0] as Record<string, unknown>
      if (typeof first?.base64 === 'string') b64 = first.base64
    } else if (Array.isArray(parsed.data) && parsed.data.length > 0) {
      const first = parsed.data[0] as Record<string, unknown>
      if (typeof first?.b64_json === 'string') b64 = first.b64_json
    } else if (typeof parsed.image === 'string') {
      b64 = parsed.image
    }

    if (!b64) {
      throw new Error('NVIDIA Flux API response did not include an image payload.')
    }

    const imgBuf = decodeBase64Payload(b64)
    if (imgBuf.length === 0) {
      throw new Error('Decoded image buffer is empty.')
    }

    const { ext, mimeType } = detectImageFormat(imgBuf)
    const filename = sanitizeImageFilename(options.filename, ext)

    let safeProjId: string | null = null
    let destPath: string
    let targetPath: string
    let apiUrl: string

    if (target === 'hyperframes') {
      safeProjId = sanitizeProjectId(options.projectId!)
      const projDir = path.join(this.hyperframesDir, safeProjId)
      fs.mkdirSync(path.join(projDir, 'assets'), { recursive: true })
      targetPath = `assets/${filename}`
      destPath = safeResolveInside(projDir, targetPath)
      apiUrl = `/api/studio/hyperframes/projects/${encodeURIComponent(safeProjId)}/files/assets/${encodeURIComponent(filename)}`
    } else if (target === 'lemo') {
      safeProjId = sanitizeProjectId(options.projectId!)
      const projDir = path.join(this.filmsDir, safeProjId)
      fs.mkdirSync(path.join(projDir, 'assets'), { recursive: true })
      targetPath = `assets/${filename}`
      destPath = safeResolveInside(projDir, targetPath)
      apiUrl = `/api/studio/projects/${encodeURIComponent(safeProjId)}/files/assets/${encodeURIComponent(filename)}`
    } else {
      fs.mkdirSync(this.stagedAssetsDir, { recursive: true })
      targetPath = filename
      destPath = safeResolveInside(this.stagedAssetsDir, filename)
      apiUrl = `/api/studio/staged/assets/${encodeURIComponent(filename)}`
    }

    fs.writeFileSync(destPath, imgBuf)

    return {
      filename,
      target,
      projectId: safeProjId,
      targetPath,
      mimeType,
      bytes: imgBuf.length,
      apiUrl,
      base64: imgBuf.toString('base64'),
    }
  }
}
