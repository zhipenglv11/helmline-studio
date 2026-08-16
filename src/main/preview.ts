import { BrowserWindow, WebContentsView, ipcMain, shell } from 'electron'
import { createServer, type Server } from 'node:http'
import { readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { getIterationContext } from './products'

interface PreviewController {
  iterationId: string
  root: string
  server?: Server
  process?: ChildProcessWithoutNullStreams
  port: number
  url: string
  view: WebContentsView
  visible: boolean
}

interface PreviewResult {
  ok: boolean
  url?: string
  root?: string
  hasIndex?: boolean
  requiresCommandApproval?: boolean
  command?: string
  error?: string
}

const previews = new Map<number, PreviewController>()

function terminateProcess(child: ChildProcessWithoutNullStreams): void {
  if (child.killed) return
  if (process.platform !== 'win32' && child.pid) {
    try {
      process.kill(-child.pid, 'SIGTERM')
      return
    } catch {}
  }
  child.kill('SIGTERM')
}

const mimeTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

function emptyPrototypePage(root: string): string {
  const escapedRoot = root.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character] as string)
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f9fc;color:#536277;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.empty{max-width:560px;padding:42px;text-align:center}.mark{width:58px;height:58px;margin:0 auto 18px;display:grid;place-items:center;border-radius:17px;background:#e8f3ff;color:#287bd8;font-size:25px}h1{margin:0 0 10px;color:#253247;font-size:20px}p{margin:0;line-height:1.7;color:#7d8999}code{display:block;margin-top:16px;padding:10px 12px;overflow:hidden;border:1px solid #e0e6ed;border-radius:9px;background:white;color:#596a80;font:11px ui-monospace,SFMono-Regular,Menlo,monospace;text-overflow:ellipsis;white-space:nowrap}
  </style></head><body><div class="empty"><div class="mark">◇</div><h1>还没有可预览的原型</h1><p>在下方输入原型需求，执行引擎会在产品原型目录生成或修改 HTML。完成后 Helmline 将自动刷新这里。</p><code>${escapedRoot}</code></div></body></html>`
}

async function createStaticServer(root: string): Promise<{ server: Server; port: number; hasIndex: boolean }> {
  const indexPath = join(root, 'index.html')
  const hasIndex = await stat(indexPath).then((entry) => entry.isFile()).catch(() => false)
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'")
    try {
      const requestedUrl = new URL(request.url ?? '/', 'http://127.0.0.1')
      const requestedPath = decodeURIComponent(requestedUrl.pathname)
      let filePath = resolve(root, `.${requestedPath}`)
      const relativePath = relative(root, filePath)
      if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
        response.writeHead(403).end('Forbidden')
        return
      }
      const entry = await stat(filePath).catch(() => null)
      if (entry?.isDirectory()) filePath = join(filePath, 'index.html')
      let content = await readFile(filePath).catch(() => null)
      if (!content && hasIndex) {
        filePath = indexPath
        content = await readFile(indexPath)
      }
      if (!content) {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        response.end(emptyPrototypePage(root))
        return
      }
      response.writeHead(200, { 'Content-Type': mimeTypes[extname(filePath).toLowerCase()] ?? 'application/octet-stream' })
      response.end(content)
    } catch {
      response.writeHead(500).end('Preview server error')
    }
  })
  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolvePromise())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('无法分配原型预览端口。')
  return { server, port: address.port, hasIndex }
}

async function findViteScript(root: string): Promise<string | null> {
  try {
    const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, unknown> }
    for (const name of ['dev', 'start']) {
      const script = packageJson.scripts?.[name]
      if (typeof script === 'string' && /(^|\s|\/)vite(?:\s|$)/.test(script)) return name
    }
  } catch {}
  return null
}

async function startViteServer(root: string, script: string): Promise<{ process: ChildProcessWithoutNullStreams; url: string; port: number }> {
  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  const child = spawn(npmCommand, ['run', script, '--', '--host', '127.0.0.1', '--port', '0', '--strictPort'], {
    cwd: root,
    env: { ...process.env, BROWSER: 'none', NO_OPEN: '1' },
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe']
  })
  child.stdin.end()
  return new Promise((resolvePromise, reject) => {
    let output = ''
    let settled = false
    const finishWithError = (message: string): void => {
      if (settled) return
      settled = true
      terminateProcess(child)
      reject(new Error(message))
    }
    const timer = setTimeout(() => finishWithError('Vite 原型服务启动超时，请检查项目依赖和 start/dev 脚本。'), 20_000)
    const inspect = (chunk: string): void => {
      output = `${output}${chunk}`.slice(-32_000)
      const normalized = output.replace(/\x1b\[[0-9;]*m/g, '')
      const match = normalized.match(/https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?/)
      if (!match || settled) return
      settled = true
      clearTimeout(timer)
      const port = Number(match[1])
      resolvePromise({ process: child, url: `http://127.0.0.1:${port}/`, port })
    }
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', inspect)
    child.stderr.on('data', inspect)
    child.once('error', (error) => finishWithError(`无法启动 Vite：${error.message}`))
    child.once('close', (code) => {
      if (!settled) finishWithError(output.trim().split('\n').slice(-5).join('\n') || `Vite 已退出（代码 ${code}）。`)
    })
  })
}

async function destroyPreview(windowId: number): Promise<void> {
  const preview = previews.get(windowId)
  if (!preview) return
  previews.delete(windowId)
  const owner = BrowserWindow.getAllWindows().find((window) => window.id === windowId)
  if (owner && !owner.isDestroyed()) owner.contentView.removeChildView(preview.view)
  if (!preview.view.webContents.isDestroyed()) preview.view.webContents.close()
  if (preview.process) terminateProcess(preview.process)
  if (preview.server) {
    await new Promise<void>((resolvePromise) => preview.server?.close(() => resolvePromise())).catch(() => {})
  }
}

async function startPreview(
  event: Electron.IpcMainInvokeEvent,
  request: { iterationId?: string; allowProjectCommand?: boolean }
): Promise<PreviewResult> {
  const owner = BrowserWindow.fromWebContents(event.sender)
  if (!owner || typeof request?.iterationId !== 'string') return { ok: false, error: '无法确定原型预览窗口。' }
  const context = await getIterationContext(request.iterationId)
  if (!context) return { ok: false, error: '当前迭代不存在或已被删除。' }
  await destroyPreview(owner.id)
  try {
    const root = await realpath(context.iteration.prototypesPath)
    const viteScript = await findViteScript(root)
    if (viteScript && request.allowProjectCommand !== true) {
      return {
        ok: false,
        root,
        requiresCommandApproval: true,
        command: `npm run ${viteScript}`,
        error: '检测到 Vite 原型项目。确认后 Helmline 才会启动本地开发服务。'
      }
    }
    const vite = viteScript ? await startViteServer(root, viteScript) : undefined
    const staticPreview = vite ? undefined : await createStaticServer(root)
    const port = vite?.port ?? staticPreview?.port
    const url = vite?.url ?? `http://127.0.0.1:${port}/`
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        partition: `helmline-preview-${request.iterationId}`
      }
    })
    view.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    view.webContents.on('will-navigate', (navigationEvent, navigationUrl) => {
      if (!navigationUrl.startsWith(url)) navigationEvent.preventDefault()
    })
    view.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const allowed = details.url.startsWith(url) || details.url.startsWith('data:') || details.url.startsWith('blob:')
      callback({ cancel: !allowed })
    })
    view.setVisible(false)
    owner.contentView.addChildView(view)
    previews.set(owner.id, {
      iterationId: request.iterationId,
      root,
      server: staticPreview?.server,
      process: vite?.process,
      port: port as number,
      url,
      view,
      visible: false
    })
    owner.once('closed', () => void destroyPreview(owner.id))
    await view.webContents.loadURL(url)
    return { ok: true, url, root, hasIndex: vite ? true : staticPreview?.hasIndex }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '无法启动原型预览。' }
  }
}

function setPreviewBounds(event: Electron.IpcMainInvokeEvent, request: { x?: number; y?: number; width?: number; height?: number }): boolean {
  const owner = BrowserWindow.fromWebContents(event.sender)
  const preview = owner ? previews.get(owner.id) : undefined
  if (!preview) return false
  const values = [request.x, request.y, request.width, request.height]
  if (values.some((value) => typeof value !== 'number' || !Number.isFinite(value))) return false
  preview.view.setBounds({
    x: Math.max(0, Math.round(request.x as number)),
    y: Math.max(0, Math.round(request.y as number)),
    width: Math.max(1, Math.round(request.width as number)),
    height: Math.max(1, Math.round(request.height as number))
  })
  return true
}

function setPreviewVisible(event: Electron.IpcMainInvokeEvent, visible: boolean): boolean {
  const owner = BrowserWindow.fromWebContents(event.sender)
  const preview = owner ? previews.get(owner.id) : undefined
  if (!preview) return false
  preview.visible = visible
  preview.view.setVisible(visible)
  return true
}

async function refreshPreview(event: Electron.IpcMainInvokeEvent): Promise<boolean> {
  const owner = BrowserWindow.fromWebContents(event.sender)
  const preview = owner ? previews.get(owner.id) : undefined
  if (!preview) return false
  await preview.view.webContents.reload()
  return true
}

async function openPreviewExternally(event: Electron.IpcMainInvokeEvent): Promise<boolean> {
  const owner = BrowserWindow.fromWebContents(event.sender)
  const preview = owner ? previews.get(owner.id) : undefined
  if (!preview) return false
  await shell.openExternal(preview.url)
  return true
}

export async function stopAllPreviews(): Promise<void> {
  await Promise.all([...previews.keys()].map(destroyPreview))
}

export function registerPrototypePreviewIpcHandlers(): void {
  ipcMain.handle('prototype-preview:start', startPreview)
  ipcMain.handle('prototype-preview:set-bounds', setPreviewBounds)
  ipcMain.handle('prototype-preview:set-visible', (event, visible: boolean) => setPreviewVisible(event, visible === true))
  ipcMain.handle('prototype-preview:refresh', refreshPreview)
  ipcMain.handle('prototype-preview:open-external', openPreviewExternally)
  ipcMain.handle('prototype-preview:stop', async (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) return false
    await destroyPreview(owner.id)
    return true
  })
}
