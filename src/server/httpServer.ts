import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createFramerMiddleware } from './studioRouter.ts'

const rootDir = path.resolve(process.env.FRAMER_ROOT || process.cwd())
const distDir = path.join(rootDir, 'dist')
const port = Number.parseInt(process.env.PORT || '4173', 10)

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

const { middleware } = createFramerMiddleware(rootDir)

function resolveStaticFile(urlPath: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return null
  }
  const relative = decoded.replace(/^[/\\]+/, '')
  const candidate = path.resolve(distDir, relative)
  if (candidate !== distDir && !candidate.startsWith(`${distDir}${path.sep}`)) {
    return null
  }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    const indexPath = path.join(candidate, 'index.html')
    return fs.existsSync(indexPath) ? indexPath : null
  }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return candidate
  }
  return null
}

const server = http.createServer((req, res) => {
  const rawUrl = req.url ?? '/'
  const urlPath = new URL(rawUrl, 'http://localhost').pathname

  if (urlPath === '/health') {
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end('{"ok":true}')
    return
  }

  void middleware(req, res, () => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('Method Not Allowed')
      return
    }

    let filePath = resolveStaticFile(urlPath)
    const isAssetRequest = urlPath.startsWith('/assets/')
    if (!filePath) {
      if (isAssetRequest || path.extname(urlPath) !== '') {
        res.statusCode = 404
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end('Not Found')
        return
      }
      filePath = path.join(distDir, 'index.html')
      if (!fs.existsSync(filePath)) {
        res.statusCode = 404
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end('Not Found')
        return
      }
    }

    const ext = path.extname(filePath).toLowerCase()
    res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream')
    if (ext === '.html') {
      res.setHeader('Cache-Control', 'no-cache')
    } else if (isAssetRequest || urlPath.startsWith('/ffmpeg/')) {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
    }
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    fs.createReadStream(filePath).pipe(res)
  })
})

server.requestTimeout = 0
server.headersTimeout = 60_000
server.keepAliveTimeout = 65_000

server.listen(port, '0.0.0.0', () => {
  console.log(`Framer server listening on http://0.0.0.0:${port}`)
})
