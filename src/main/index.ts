import { app, BrowserWindow, dialog, ipcMain, nativeImage, type OpenDialogOptions } from 'electron'
import { access, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, delimiter, extname, join, resolve as resolvePath } from 'node:path'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import { registerCapabilityIpcHandlers } from './capabilities'
import { registerProductIpcHandlers } from './products'
import { getIterationContext } from './products'
import {
  appendConversationMessage,
  clearEngineSession,
  getEngineSession,
  registerConversationIpcHandlers,
  setEngineSession,
  type ConversationChannel
} from './conversations'
import type { CliKind } from './index-types'
import { registerPrototypePreviewIpcHandlers, stopAllPreviews } from './preview'

const execFileAsync = promisify(execFile)
const applicationName = 'Helmline'

app.setName(applicationName)
process.title = applicationName

interface CliInstallation {
  id: string
  kind: CliKind
  name: string
  path: string
  version: string
}

interface CliRunRequest {
  requestId: string
  installationId: string
  accessLevel: 'danger-full-access'
  prompt: string
  continuationPrompt: string
  iterationId: string
  channel: ConversationChannel
  userMessage: string
  imageTokens?: string[]
}

interface CliRunResult {
  ok: boolean
  output?: string
  messages?: string[]
  error?: string
  cancelled?: boolean
  sessionId?: string
}

interface ExtractedEventText {
  text: string
  mode: 'append' | 'snapshot'
}

interface CliExecutionContext {
  cwd: string
  workspacePrompt: string
}

interface StoredImageAttachment {
  token: string
  ownerId: number
  path: string
  name: string
  mimeType: SupportedImageMimeType
  size: number
  createdAt: number
}

type SupportedImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

const cliImageLimits: Record<CliKind, number> = {
  codex: 1500,
  claude: 100
}
const imageAttachmentPolicy = {
  maxCount: Math.min(10, ...Object.values(cliImageLimits)),
  // Claude's 10MB limit applies after base64 encoding, so keep raw files at or below 7.5MB.
  maxPerImageBytes: Math.floor(10 * 1024 * 1024 * 3 / 4),
  maxTotalBytes: 20 * 1024 * 1024,
  supportedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as SupportedImageMimeType[]
}
const imageMimeByExtension = new Map<string, SupportedImageMimeType>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif']
])

const availableInstallations = new Map<string, CliInstallation>()
const activeRuns = new Map<string, ChildProcessWithoutNullStreams>()
const selectedImageAttachments = new Map<string, StoredImageAttachment>()

const cliDefinitions: Array<{ kind: CliKind; command: string; name: string; extraPaths: string[] }> = [
  {
    kind: 'codex',
    command: 'codex',
    name: 'Codex CLI',
    extraPaths: [
      join(homedir(), '.local', 'bin'),
      join(homedir(), '.npm-global', 'bin'),
      '/Applications/Codex.app/Contents/Resources',
      join(homedir(), 'Applications', 'Codex.app', 'Contents', 'Resources')
    ]
  },
  {
    kind: 'claude',
    command: 'claude',
    name: 'Claude CLI',
    extraPaths: [
      join(homedir(), '.claude', 'local', 'bin'),
      join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code')
    ]
  }
]

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

async function readVersion(filePath: string): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(filePath, ['--version'], {
      timeout: 5_000,
      maxBuffer: 128 * 1024
    })
    return (stdout || stderr).trim().split('\n')[0] || '版本未知'
  } catch {
    return '版本未知'
  }
}

async function detectCliInstallations(): Promise<CliInstallation[]> {
  const pathDirectories = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const commonDirectories = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
  const results: CliInstallation[] = []

  for (const definition of cliDefinitions) {
    const directories = [...new Set([...pathDirectories, ...commonDirectories, ...definition.extraPaths])]
    if (definition.kind === 'claude') {
      const versionRoot = join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code')
      try {
        const versionDirectories = await readdir(versionRoot, { withFileTypes: true })
        directories.push(...versionDirectories
          .filter((entry) => entry.isDirectory())
          .flatMap((entry) => [
            join(versionRoot, entry.name),
            join(versionRoot, entry.name, 'claude.app', 'Contents', 'MacOS')
          ]))
      } catch {}
    }
    const executableNames = process.platform === 'win32'
      ? [`${definition.command}.exe`, `${definition.command}.cmd`, definition.command]
      : [definition.command]
    const seenTargets = new Set<string>()

    for (const directory of directories) {
      for (const executableName of executableNames) {
        const candidate = join(directory, executableName)
        if (!(await isExecutable(candidate))) continue

        let target = candidate
        try {
          target = await realpath(candidate)
        } catch {
          // Keep the discovered path if its symlink target cannot be resolved.
        }
        if (seenTargets.has(target)) continue
        seenTargets.add(target)

        results.push({
          id: `${definition.kind}:${target}`,
          kind: definition.kind,
          name: definition.name,
          path: target,
          version: await readVersion(target)
        })
      }
    }
  }

  availableInstallations.clear()
  results.forEach((installation) => availableInstallations.set(installation.id, installation))
  return results
}

function pruneImageAttachments(): void {
  const expiresBefore = Date.now() - 30 * 60 * 1000
  for (const [token, attachment] of selectedImageAttachments) {
    if (attachment.createdAt < expiresBefore) selectedImageAttachments.delete(token)
  }
}

function ownedImageAttachments(ownerId: number, tokens: unknown): StoredImageAttachment[] {
  if (!Array.isArray(tokens)) return []
  const uniqueTokens = [...new Set(tokens.filter((token): token is string => typeof token === 'string'))]
  return uniqueTokens
    .map((token) => selectedImageAttachments.get(token))
    .filter((attachment): attachment is StoredImageAttachment => Boolean(attachment && attachment.ownerId === ownerId))
}

async function selectChatImages(
  event: Electron.IpcMainInvokeEvent,
  request?: { existingTokens?: string[] }
): Promise<{ attachments: Array<Omit<StoredImageAttachment, 'ownerId' | 'path' | 'createdAt'> & { previewUrl: string }>; error?: string }> {
  const options: OpenDialogOptions = {
    title: '选择图片',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif'] }]
  }
  const owner = BrowserWindow.fromWebContents(event.sender)
  const selection = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options)
  if (selection.canceled) return { attachments: [] }

  return registerChatImages(event.sender.id, selection.filePaths, request?.existingTokens)
}

async function registerDroppedChatImages(
  event: Electron.IpcMainInvokeEvent,
  request?: { filePaths?: unknown; existingTokens?: string[] }
): Promise<{ attachments: Array<Omit<StoredImageAttachment, 'ownerId' | 'path' | 'createdAt'> & { previewUrl: string }>; error?: string }> {
  if (!Array.isArray(request?.filePaths) || request.filePaths.some((filePath) => typeof filePath !== 'string')) {
    return { attachments: [], error: '拖入的文件无效。' }
  }
  return registerChatImages(event.sender.id, request.filePaths, request.existingTokens)
}

async function registerChatImages(
  ownerId: number,
  filePaths: string[],
  existingTokens?: string[]
): Promise<{ attachments: Array<Omit<StoredImageAttachment, 'ownerId' | 'path' | 'createdAt'> & { previewUrl: string }>; error?: string }> {
  pruneImageAttachments()
  const existing = ownedImageAttachments(ownerId, existingTokens)
  const remainingCount = imageAttachmentPolicy.maxCount - existing.length
  if (remainingCount <= 0) {
    return { attachments: [], error: `每条消息最多添加 ${imageAttachmentPolicy.maxCount} 张图片。` }
  }

  const existingPaths = new Set(existing.map((attachment) => attachment.path))
  let totalBytes = existing.reduce((total, attachment) => total + attachment.size, 0)
  const attachments: Array<Omit<StoredImageAttachment, 'ownerId' | 'path' | 'createdAt'> & { previewUrl: string }> = []
  const errors: string[] = []

  for (const selectedPath of filePaths.slice(0, imageAttachmentPolicy.maxCount + 1)) {
    if (attachments.length >= remainingCount) {
      errors.push(`每条消息最多添加 ${imageAttachmentPolicy.maxCount} 张图片。`)
      break
    }

    const extension = extname(selectedPath).toLowerCase()
    const mimeType = imageMimeByExtension.get(extension)
    if (!mimeType) {
      errors.push(`${basename(selectedPath)}：不支持该图片格式。`)
      continue
    }

    let resolvedPath: string
    let fileSize: number
    try {
      resolvedPath = await realpath(selectedPath)
      const fileStat = await stat(resolvedPath)
      if (!fileStat.isFile()) throw new Error('不是普通文件')
      fileSize = fileStat.size
    } catch {
      errors.push(`${basename(selectedPath)}：无法读取文件。`)
      continue
    }
    if (existingPaths.has(resolvedPath)) continue
    if (fileSize > imageAttachmentPolicy.maxPerImageBytes) {
      errors.push(`${basename(selectedPath)}：单张图片不能超过 7.5MB。`)
      continue
    }
    if (totalBytes + fileSize > imageAttachmentPolicy.maxTotalBytes) {
      errors.push('单条消息的图片总大小不能超过 20MB。')
      break
    }

    const token = randomUUID()
    const stored: StoredImageAttachment = {
      token,
      ownerId,
      path: resolvedPath,
      name: basename(resolvedPath),
      mimeType,
      size: fileSize,
      createdAt: Date.now()
    }
    selectedImageAttachments.set(token, stored)
    existingPaths.add(resolvedPath)
    totalBytes += fileSize
    const preview = await readFile(resolvedPath)
    attachments.push({
      token,
      name: stored.name,
      mimeType,
      size: fileSize,
      previewUrl: `data:${mimeType};base64,${preview.toString('base64')}`
    })
  }

  return { attachments, error: [...new Set(errors)].join('\n') || undefined }
}

async function resolveRequestImages(
  ownerId: number,
  tokens: unknown
): Promise<{ ok: true; attachments: StoredImageAttachment[] } | { ok: false; error: string }> {
  if (tokens === undefined) return { ok: true, attachments: [] }
  if (!Array.isArray(tokens) || tokens.some((token) => typeof token !== 'string')) {
    return { ok: false, error: '图片附件请求无效。' }
  }
  if (tokens.length > imageAttachmentPolicy.maxCount) {
    return { ok: false, error: `每条消息最多添加 ${imageAttachmentPolicy.maxCount} 张图片。` }
  }
  const attachments = ownedImageAttachments(ownerId, tokens)
  if (attachments.length !== new Set(tokens).size) {
    return { ok: false, error: '部分图片附件已失效，请重新选择。' }
  }
  let totalBytes = 0
  for (const attachment of attachments) {
    try {
      const fileStat = await stat(attachment.path)
      if (!fileStat.isFile() || fileStat.size !== attachment.size) throw new Error('文件已变化')
      totalBytes += fileStat.size
    } catch {
      return { ok: false, error: `${attachment.name} 已不可用，请重新选择。` }
    }
  }
  if (totalBytes > imageAttachmentPolicy.maxTotalBytes) {
    return { ok: false, error: '单条消息的图片总大小不能超过 20MB。' }
  }
  return { ok: true, attachments }
}

function extractEventText(event: Record<string, unknown>): ExtractedEventText | undefined {
  const item = event.item as Record<string, unknown> | undefined
  if (item?.type === 'agent_message' && typeof item.text === 'string') {
    return { text: item.text, mode: 'append' }
  }

  if (event.type === 'assistant') {
    const message = event.message as Record<string, unknown> | undefined
    const content = Array.isArray(message?.content) ? message.content : []
    const text = content
      .map((part) => {
        const block = part as Record<string, unknown>
        return block.type === 'text' && typeof block.text === 'string' ? block.text : ''
      })
      .join('')
    if (text) return { text, mode: 'snapshot' }
  }

  if (event.type === 'result' && typeof event.result === 'string') {
    return { text: event.result, mode: 'snapshot' }
  }
  return undefined
}

async function pathIsAccessible(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

async function resolveCliExecutionContext(
  iterationContext: NonNullable<Awaited<ReturnType<typeof getIterationContext>>>,
  channel: ConversationChannel
): Promise<CliExecutionContext> {
  if (channel !== 'prototype') {
    return { cwd: iterationContext.iteration.localPath, workspacePrompt: '' }
  }

  const logicalPath = resolvePath(iterationContext.iteration.prototypesPath)
  let resolvedPath: string
  try {
    resolvedPath = await realpath(logicalPath)
    if (!(await stat(resolvedPath)).isDirectory()) throw new Error('不是文件夹')
  } catch {
    throw new Error('当前迭代的产品原型目录不存在或无法读取。')
  }

  const projectMarkers = [
    '.git',
    'package.json',
    'src',
    'index.html',
    'vite.config.ts',
    'vite.config.js',
    'next.config.js',
    'next.config.mjs'
  ]
  const markerStates = await Promise.all(projectMarkers.map(async (marker) => ({
    marker,
    present: await pathIsAccessible(join(resolvedPath, marker))
  })))
  const detectedMarkers = markerStates.filter((item) => item.present).map((item) => item.marker)
  const linkedPath = logicalPath !== resolvedPath
  const existingProject = Boolean(iterationContext.product.prototypeDirectory) || detectedMarkers.length > 0

  const workspacePrompt = [
    '[Helmline 原型工作区契约——每次原型操作都必须遵守]',
    `- 工作区类型：${existingProject ? '已有项目，必须在现有实现上增量修改' : '新的原型目录，可以按需求创建入口和资源'}`,
    `- Helmline 逻辑目录：${logicalPath}`,
    `- 本次 CLI 的真实工作目录：${resolvedPath}`,
    linkedPath ? '- 目录关系：逻辑目录是指向真实工作目录的链接；两者是同一份文件，不是两个可分别实现的目录。' : '- 目录关系：逻辑目录与真实工作目录一致。',
    detectedMarkers.length > 0 ? `- 已检测到的项目标志：${detectedMarkers.join('、')}` : '- 未检测到常见项目标志。',
    '- 真实工作目录就是 Helmline 已授权的产品原型目录，即使它位于迭代工作区之外，也不应另建替代目录。',
    ...(existingProject ? [
      '- 动手前必须检查现有目录结构、项目说明文件、Git 状态、页面入口、组件体系与设计样式；不得把目录误判为空目录。',
      '- 保留现有产品的信息架构、页面骨架、视觉规范、组件和数据链路，只做满足需求所需的最小增量修改。',
      '- 除非用户明确要求重构或重做，不得创建一套平行的静态页面，不得替换现有入口文件，不得覆盖 package.json，不得删除或覆盖用户已有改动。',
      '- 验证前检查 Git 差异；如果修改范围明显超过需求，应先缩小范围，而不是继续大面积重写。'
    ] : [
      '- 创建新原型时仍应先检查目录内容，避免覆盖已有文件。'
    ]),
    '[工作区契约结束]'
  ].join('\n')

  return { cwd: resolvedPath, workspacePrompt }
}

async function runCliRequest(event: Electron.IpcMainInvokeEvent, request: CliRunRequest): Promise<CliRunResult> {
  if (!request || !/^[\w-]{8,80}$/.test(request.requestId)) {
    return Promise.resolve({ ok: false, error: '无效的请求标识。' })
  }
  if (typeof request.prompt !== 'string' || !request.prompt.trim() || request.prompt.length > 50_000) {
    return Promise.resolve({ ok: false, error: '消息为空或内容过长。' })
  }
  if (request.accessLevel !== 'danger-full-access') {
    return Promise.resolve({ ok: false, error: '当前版本仅支持完全访问模式。' })
  }

  const installation = availableInstallations.get(request.installationId)
  if (!installation) {
    return Promise.resolve({ ok: false, error: '所选 CLI 已不可用，请重新检测。' })
  }
  if (activeRuns.has(request.requestId)) {
    return Promise.resolve({ ok: false, error: '该请求正在执行。' })
  }
  if (request.channel !== 'discussion' && request.channel !== 'prototype') {
    return Promise.resolve({ ok: false, error: '无效的对话类型。' })
  }
  const iterationContext = await getIterationContext(request.iterationId)
  if (!iterationContext) return { ok: false, error: '当前迭代不存在或已被删除。' }
  let executionContext: CliExecutionContext
  try {
    executionContext = await resolveCliExecutionContext(iterationContext, request.channel)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '无法解析当前工作目录。' }
  }

  const resolvedImages = await resolveRequestImages(event.sender.id, request.imageTokens)
  if (!resolvedImages.ok) return { ok: false, error: resolvedImages.error }
  const imageAttachments = resolvedImages.attachments
  await appendConversationMessage({
    iterationId: request.iterationId,
    role: 'user',
    content: request.userMessage,
    channel: request.channel,
    engineKind: installation.kind,
    images: imageAttachments.map((attachment) => ({
      sourcePath: attachment.path,
      name: attachment.name,
      mimeType: attachment.mimeType,
      size: attachment.size
    }))
  })
  imageAttachments.forEach((attachment) => selectedImageAttachments.delete(attachment.token))

  const existingSession = await getEngineSession(request.iterationId, installation.id)
  let sessionId = existingSession?.sessionId
  if (installation.kind === 'claude' && !sessionId) sessionId = randomUUID()

  const args = installation.kind === 'codex'
    ? sessionId
      ? [
          '--ask-for-approval', 'never',
          '--sandbox', 'danger-full-access',
          '--cd', executionContext.cwd,
          'exec', 'resume',
          '--json',
          '--skip-git-repo-check',
          ...imageAttachments.flatMap((attachment) => ['--image', attachment.path]),
          sessionId,
          '-'
        ]
      : [
          '--ask-for-approval', 'never',
          '--sandbox', 'danger-full-access',
          '--cd', executionContext.cwd,
          'exec',
          ...(imageAttachments.length > 0 ? ['--image', ...imageAttachments.map((attachment) => attachment.path)] : []),
          '--json',
          '--skip-git-repo-check',
          '--color', 'never',
          '-'
        ]
    : [
        '--print',
        ...(imageAttachments.length > 0 ? ['--input-format', 'stream-json'] : []),
        '--output-format', 'stream-json',
        '--verbose',
        '--permission-mode', 'bypassPermissions',
        '--dangerously-skip-permissions',
        ...(existingSession ? ['--resume', sessionId as string] : ['--session-id', sessionId as string])
      ]

  const requestPrompt = existingSession && request.continuationPrompt.trim()
    ? request.continuationPrompt
    : request.prompt
  const effectivePrompt = executionContext.workspacePrompt
    ? `${executionContext.workspacePrompt}\n\n${requestPrompt}`
    : requestPrompt
  let stdinPayload = effectivePrompt
  if (installation.kind === 'claude' && imageAttachments.length > 0) {
    const content: Array<Record<string, unknown>> = []
    for (const attachment of imageAttachments) {
      const data = await readFile(attachment.path)
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: attachment.mimeType, data: data.toString('base64') }
      })
    }
    content.push({ type: 'text', text: effectivePrompt })
    stdinPayload = `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`
  }

  return new Promise((resolve) => {
    const child = spawn(installation.path, args, {
      cwd: executionContext.cwd,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    activeRuns.set(request.requestId, child)

    let stdoutBuffer = ''
    let stderrBuffer = ''
    const messages: string[] = []
    let pendingLine = ''
    let cancelled = false
    let processErrored = false

    const emit = (payload: Record<string, unknown>): void => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('cli:run:event', { requestId: request.requestId, ...payload })
      }
    }

    const recordMessage = ({ text, mode }: ExtractedEventText): void => {
      const content = text.trim()
      if (!content) return

      if (mode === 'snapshot' && messages.length > 0) {
        const lastIndex = messages.length - 1
        const previous = messages[lastIndex]
        if (content === previous) return
        if (content.startsWith(previous)) {
          messages[lastIndex] = content
          emit({ type: 'segment', segmentIndex: lastIndex, content, label: '正在生成回复' })
          return
        }
      }

      if (messages.at(-1) === content) return
      const segmentIndex = messages.push(content) - 1
      emit({ type: 'segment', segmentIndex, content, label: '正在生成回复' })
    }

    const handleLine = (line: string): void => {
      if (!line.trim()) return
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>
        const type = parsed.type
        if (type === 'thread.started') {
          const startedSessionId = typeof parsed.thread_id === 'string'
            ? parsed.thread_id
            : typeof parsed.threadId === 'string'
              ? parsed.threadId
              : undefined
          if (startedSessionId) {
            sessionId = startedSessionId
            void setEngineSession({
              iterationId: request.iterationId,
              installationId: installation.id,
              kind: installation.kind,
              sessionId: startedSessionId
            })
          }
          emit({ type: 'status', status: 'connected', label: existingSession ? '已恢复历史会话' : '已连接，正在准备上下文' })
        }
        if (type === 'turn.started') emit({ type: 'status', status: 'thinking', label: '正在思考和分析' })
        if (type === 'item.started') emit({ type: 'status', status: 'working', label: '正在处理任务' })

        const extractedText = extractEventText(parsed)
        if (extractedText) recordMessage(extractedText)
        if (type === 'turn.completed' || type === 'result') {
          emit({ type: 'status', status: 'finishing', label: '正在整理最终回复' })
        }
      } catch {
        stdoutBuffer += `${line}\n`
        emit({ type: 'status', status: 'responding', label: '正在生成回复' })
      }
    }

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      pendingLine += chunk
      const lines = pendingLine.split(/\r?\n/)
      pendingLine = lines.pop() ?? ''
      lines.forEach(handleLine)
    })

    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrBuffer = `${stderrBuffer}${chunk}`.slice(-64_000)
    })

    child.on('error', (error) => {
      processErrored = true
      activeRuns.delete(request.requestId)
      const message = `无法启动 ${installation.name}：${error.message}`
      void appendConversationMessage({
        iterationId: request.iterationId,
        role: 'assistant',
        content: message,
        channel: request.channel,
        engineKind: installation.kind,
        isError: true
      })
      resolve({ ok: false, error: message, sessionId })
    })

    child.on('close', async (code, signal) => {
      if (processErrored) return
      activeRuns.delete(request.requestId)
      if (pendingLine) handleLine(pendingLine)

      if (cancelled || signal === 'SIGTERM') {
        resolve({ ok: false, cancelled: true, messages, error: '已停止生成。', sessionId })
        return
      }
      if (code !== 0) {
        const error = stderrBuffer.trim().split('\n').slice(-4).join('\n') || `${installation.name} 已退出（代码 ${code}）。`
        if (existingSession) await clearEngineSession(request.iterationId, installation.id)
        await appendConversationMessage({
          iterationId: request.iterationId,
          role: 'assistant',
          content: error,
          channel: request.channel,
          engineKind: installation.kind,
          isError: true
        })
        resolve({ ok: false, messages, error, sessionId })
        return
      }

      const fallbackOutput = stdoutBuffer.trim()
      if (messages.length === 0 && fallbackOutput) messages.push(fallbackOutput)
      const output = messages.at(-1)
      if (sessionId) {
        await setEngineSession({
          iterationId: request.iterationId,
          installationId: installation.id,
          kind: installation.kind,
          sessionId
        })
      }
      if (output) {
        await appendConversationMessage({
          iterationId: request.iterationId,
          role: 'assistant',
          content: output,
          channel: request.channel,
          engineKind: installation.kind
        })
        resolve({ ok: true, output, messages, sessionId })
      } else {
        const error = `${installation.name} 未返回可显示的内容。`
        await appendConversationMessage({
          iterationId: request.iterationId,
          role: 'assistant',
          content: error,
          channel: request.channel,
          engineKind: installation.kind,
          isError: true
        })
        resolve({ ok: false, error, sessionId })
      }
    })

    child.stdin.on('error', () => {})
    child.stdin.end(stdinPayload)
    emit({ type: 'status', status: 'starting', label: `正在启动 ${installation.name}` })

    child.once('spawn', () => {
      if (installation.kind === 'claude' && sessionId && !existingSession) {
        void setEngineSession({
          iterationId: request.iterationId,
          installationId: installation.id,
          kind: installation.kind,
          sessionId
        })
      }
      const runningChild = activeRuns.get(request.requestId)
      if (runningChild !== child) cancelled = true
    })
    child.once('exit', (_code, signal) => {
      if (signal === 'SIGTERM') cancelled = true
    })
  })
}

function cancelCliRequest(requestId: string): boolean {
  const child = activeRuns.get(requestId)
  if (!child) return false
  activeRuns.delete(requestId)
  return child.kill('SIGTERM')
}

function createWindow(): void {
  const iconPath = join(app.getAppPath(), 'resources', 'helmline-icon.png')
  const window = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 960,
    minHeight: 680,
    show: false,
    backgroundColor: '#f5f7fa',
    title: applicationName,
    icon: iconPath,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  window.once('ready-to-show', () => window.show())

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    const dockIcon = nativeImage.createFromPath(join(app.getAppPath(), 'resources', 'helmline-icon.png'))
    if (app.dock && !dockIcon.isEmpty()) app.dock.setIcon(dockIcon)
  }
  app.setAboutPanelOptions({ applicationName })
  ipcMain.handle('cli:detect', detectCliInstallations)
  ipcMain.handle('cli:run', runCliRequest)
  ipcMain.handle('cli:cancel', (_event, requestId: string) => cancelCliRequest(requestId))
  ipcMain.handle('chat:images:policy', () => imageAttachmentPolicy)
  ipcMain.handle('chat:images:select', selectChatImages)
  ipcMain.handle('chat:images:drop', registerDroppedChatImages)
  registerCapabilityIpcHandlers()
  registerProductIpcHandlers()
  registerConversationIpcHandlers()
  registerPrototypePreviewIpcHandlers()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  void stopAllPreviews()
})
