import { app, ipcMain } from 'electron'
import { constants, type Dirent } from 'node:fs'
import { access, lstat, mkdir, readFile, readdir, realpath, symlink, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const supportedSkillTargets = new Set(['codex', 'claude'])

type SkillTarget = 'codex' | 'claude'
type LinkState = 'linked' | 'installed' | 'disabled' | 'different'

export interface CommandResult {
  ok: boolean
  stdout: string
  stderr: string
  error?: string
}

interface SkillCapability {
  id: string
  name: string
  description: string
  version?: string
  sourcePath: string
  sourceLabel: string
  sourceUrl?: string
  codexState: LinkState
  claudeState: LinkState
  codexVersion?: string
  claudeVersion?: string
}

interface SkillLockEntry {
  source?: string
  sourceUrl?: string
  sourceType?: string
}

interface CapabilitySnapshot {
  feishu: {
    installed: boolean
    path?: string
    realpath?: string
    version?: string
    configurationStatus: 'ready' | 'not-configured' | 'error'
    accountStatus: 'ready' | 'not-authorized' | 'error'
    configuration?: {
      appId?: string
      brand?: string
      profile?: string
      profileSource?: string
      workspace?: string
    }
    account?: {
      userName?: string
      openId?: string
      scopeCount: number
      expiresAt?: string
    }
    authMessage?: string
  }
  skills: SkillCapability[]
}

interface SkillToggleRequest {
  skillId: string
  target: SkillTarget
  enabled: boolean
}

function isSafeSkillId(value: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(value)
}

async function canExecute(filePath: string): Promise<boolean> {
  try {
    await access(filePath, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function findLarkCli(): Promise<{ path: string; realpath: string; version: string } | null> {
  const pathDirectories = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const platformDirectories = process.platform === 'win32'
    ? [
        process.env.APPDATA ? join(process.env.APPDATA, 'npm') : '',
        process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Programs') : ''
      ]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', join(homedir(), '.local', 'bin'), join(homedir(), '.npm-global', 'bin')]
  const names = process.platform === 'win32' ? ['lark-cli.exe', 'lark-cli.cmd', 'lark-cli'] : ['lark-cli']

  for (const directory of [...new Set([...pathDirectories, ...platformDirectories].filter(Boolean))]) {
    for (const name of names) {
      const discoveredPath = join(directory, name)
      if (!(await canExecute(discoveredPath))) continue
      let targetPath = discoveredPath
      try {
        targetPath = await realpath(discoveredPath)
      } catch {}
      try {
        const { stdout, stderr } = await execFileAsync(discoveredPath, ['--version'], {
          timeout: 5_000,
          maxBuffer: 128 * 1024
        })
        return {
          path: discoveredPath,
          realpath: targetPath,
          version: (stdout || stderr).trim().split(/\r?\n/)[0] || '版本未知'
        }
      } catch {
        return { path: discoveredPath, realpath: targetPath, version: '版本未知' }
      }
    }
  }
  return null
}

export async function runCommand(
  executable: string,
  args: string[],
  options: { stdin?: string; timeout?: number; cwd?: string } = {}
): Promise<CommandResult> {
  return new Promise((resolveResult) => {
    const child = spawn(executable, args, {
      cwd: options.cwd ?? app.getAppPath(),
      env: {
        ...process.env,
        LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
        LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result: CommandResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveResult(result)
    }
    const timer = setTimeout(() => {
      child.kill('SIGTERM')
      finish({ ok: false, stdout, stderr, error: '操作超时，请稍后重试。' })
    }, options.timeout ?? 30_000)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout = `${stdout}${chunk}`.slice(-512_000) })
    child.stderr.on('data', (chunk: string) => { stderr = `${stderr}${chunk}`.slice(-512_000) })
    child.on('error', (error) => finish({ ok: false, stdout, stderr, error: error.message }))
    child.on('close', (code) => finish({
      ok: code === 0,
      stdout,
      stderr,
      error: code === 0 ? undefined : (stderr || stdout).trim() || `命令退出，代码 ${code ?? '未知'}。`
    }))
    child.stdin.on('error', () => {})
    child.stdin.end(options.stdin ?? '')
  })
}

function parseFrontmatter(content: string, fallbackId: string): Pick<SkillCapability, 'name' | 'description' | 'version'> {
  const block = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/)
  const frontmatter = block?.[1] ?? ''
  const readValue = (key: string): string | undefined => {
    const match = frontmatter.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))
    if (!match) return undefined
    return match[1].trim().replace(/^["']|["']$/g, '')
  }
  return {
    name: readValue('name') ?? fallbackId,
    description: (readValue('description') ?? 'Helmline 管理的 Skill').slice(0, 2_000),
    version: readValue('version')
  }
}

function skillTargetRoot(target: SkillTarget): string {
  return target === 'codex'
    ? join(homedir(), '.agents', 'skills')
    : join(homedir(), '.claude', 'skills')
}

async function linkState(sourcePath: string, targetPath: string): Promise<LinkState> {
  try {
    await lstat(targetPath)
  } catch {
    return 'disabled'
  }
  try {
    const [sourceTarget, linkedTarget] = await Promise.all([realpath(sourcePath), realpath(targetPath)])
    if (sourceTarget === linkedTarget) return 'linked'
    const [sourceSkill, targetSkill] = await Promise.all([
      readFile(join(sourcePath, 'SKILL.md')),
      readFile(join(targetPath, 'SKILL.md'))
    ])
    return sourceSkill.equals(targetSkill) ? 'installed' : 'different'
  } catch {
    return 'different'
  }
}

async function installedSkillVersion(targetPath: string): Promise<string | undefined> {
  try {
    const content = await readFile(join(targetPath, 'SKILL.md'), 'utf8')
    return parseFrontmatter(content, '').version
  } catch {
    return undefined
  }
}

async function listSkills(): Promise<SkillCapability[]> {
  let lockedSources: Record<string, SkillLockEntry> = {}
  for (const lockPath of [join(app.getAppPath(), 'skills-lock.json'), join(app.getAppPath(), 'resources', 'skills-lock.json')]) {
    try {
      const lock = JSON.parse(await readFile(lockPath, 'utf8')) as { skills?: Record<string, SkillLockEntry> }
      lockedSources = lock.skills ?? {}
      break
    } catch {}
  }
  const sourceRoots = [
    { path: join(homedir(), '.agents', 'skills'), label: 'Codex 全局目录', managed: false },
    { path: join(homedir(), '.codex', 'skills'), label: 'Codex 兼容目录', managed: false },
    { path: join(homedir(), '.claude', 'skills'), label: 'Claude 全局目录', managed: false },
    { path: join(app.getAppPath(), 'resources', 'skills'), label: 'Helmline 内置', managed: true },
    { path: join(app.getPath('userData'), 'skills'), label: 'Helmline 用户目录', managed: true }
  ]
  const found = new Map<string, SkillCapability>()

  for (const sourceRoot of sourceRoots) {
    let entries: Dirent[]
    try {
      entries = await readdir(sourceRoot.path, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if ((!entry.isDirectory() && !entry.isSymbolicLink()) || !isSafeSkillId(entry.name) || found.has(entry.name)) continue
      const sourcePath = resolve(sourceRoot.path, entry.name)
      let content = ''
      try {
        content = await readFile(join(sourcePath, 'SKILL.md'), 'utf8')
      } catch {
        continue
      }
      const metadata = parseFrontmatter(content, entry.name)
      const lockedSource = lockedSources[entry.name]
      const codexTarget = join(skillTargetRoot('codex'), entry.name)
      const claudeTarget = join(skillTargetRoot('claude'), entry.name)
      const codexState = await linkState(sourcePath, codexTarget)
      const claudeState = await linkState(sourcePath, claudeTarget)
      found.set(entry.name, {
        id: entry.name,
        ...metadata,
        sourcePath,
        sourceLabel: lockedSource?.sourceType === 'well-known' && lockedSource.source
          ? `飞书开放平台官方 · ${lockedSource.source}`
          : sourceRoot.label,
        sourceUrl: lockedSource?.sourceUrl,
        codexState: !sourceRoot.managed && codexState === 'linked' ? 'installed' : codexState,
        claudeState: !sourceRoot.managed && claudeState === 'linked' ? 'installed' : claudeState,
        codexVersion: await installedSkillVersion(codexTarget),
        claudeVersion: await installedSkillVersion(claudeTarget)
      })
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function parseCommandJson(result: CommandResult): Record<string, unknown> | null {
  try {
    return JSON.parse(result.stdout || result.stderr) as Record<string, unknown>
  } catch {
    return null
  }
}

function hasAppConfiguration(payload: Record<string, unknown> | null): boolean {
  if (!payload || payload.ok === false || payload.reason === 'not_configured') return false
  return !/not_configured|not configured/i.test(JSON.stringify(payload))
}

function readAccount(payload: Record<string, unknown> | null): CapabilitySnapshot['feishu']['account'] | undefined {
  const identities = payload?.identities as Record<string, unknown> | undefined
  const user = identities?.user as Record<string, unknown> | undefined
  if (!user || user.status !== 'ready' || user.verified !== true || user.tokenStatus !== 'valid') return undefined
  const scope = typeof user.scope === 'string' ? user.scope.trim().split(/\s+/).filter(Boolean) : []
  return {
    userName: typeof user.userName === 'string' ? user.userName : undefined,
    openId: typeof user.openId === 'string' ? user.openId : undefined,
    scopeCount: scope.length,
    expiresAt: typeof user.expiresAt === 'string' ? user.expiresAt : undefined
  }
}

function readConfiguration(payload: Record<string, unknown> | null): CapabilitySnapshot['feishu']['configuration'] | undefined {
  if (!hasAppConfiguration(payload)) return undefined
  return {
    appId: typeof payload?.appId === 'string' ? payload.appId : undefined,
    brand: typeof payload?.brand === 'string' ? payload.brand : undefined,
    profile: typeof payload?.profile === 'string' ? payload.profile : undefined,
    profileSource: typeof payload?.profileSource === 'string' ? payload.profileSource : undefined,
    workspace: typeof payload?.workspace === 'string' ? payload.workspace : undefined
  }
}

async function capabilitySnapshot(): Promise<CapabilitySnapshot> {
  const [cli, skills] = await Promise.all([findLarkCli(), listSkills()])
  if (!cli) {
    return {
      feishu: { installed: false, configurationStatus: 'not-configured', accountStatus: 'not-authorized' },
      skills
    }
  }

  const [configResult, accountResult] = await Promise.all([
    runCommand(cli.path, ['config', 'show'], { timeout: 8_000 }),
    runCommand(cli.path, ['auth', 'status', '--json', '--verify'], { timeout: 12_000 })
  ])
  const configuration = readConfiguration(parseCommandJson(configResult))
  const account = readAccount(parseCommandJson(accountResult))
  return {
    feishu: {
      installed: true,
      path: cli.path,
      realpath: cli.realpath,
      version: cli.version,
      configurationStatus: configuration ? 'ready' : 'not-configured',
      accountStatus: account ? 'ready' : 'not-authorized',
      configuration,
      account,
      authMessage: configuration ? undefined : '飞书 CLI 尚未配置'
    },
    skills
  }
}

async function toggleSkill(request: SkillToggleRequest): Promise<{ ok: boolean; error?: string }> {
  if (!request || !isSafeSkillId(request.skillId) || !supportedSkillTargets.has(request.target) || typeof request.enabled !== 'boolean') {
    return { ok: false, error: '无效的 Skill 操作请求。' }
  }
  const skill = (await listSkills()).find((item) => item.id === request.skillId)
  if (!skill) return { ok: false, error: 'Skill 已不存在，请刷新能力中心。' }

  const targetPath = join(skillTargetRoot(request.target), skill.id)
  const state = await linkState(skill.sourcePath, targetPath)
  if (request.enabled) {
    if (state === 'linked' || state === 'installed') return { ok: true }
    if (state === 'different') return { ok: false, error: '目标目录中已有另一个版本。Helmline 不会覆盖外部安装的 Skill。' }
    try {
      await mkdir(skillTargetRoot(request.target), { recursive: true })
      await symlink(skill.sourcePath, targetPath, process.platform === 'win32' ? 'junction' : 'dir')
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '无法启用 Skill。' }
    }
  }

  if (state === 'disabled') return { ok: true }
  if (state === 'installed' || state === 'different') return { ok: false, error: '该 Skill 由外部安装管理，Helmline 不会删除或停用它。' }
  try {
    await unlink(targetPath)
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '无法停用 Skill。' }
  }
}

export function registerCapabilityIpcHandlers(): void {
  ipcMain.handle('capability:snapshot', capabilitySnapshot)
  ipcMain.handle('capability:skill:toggle', (_event, request: SkillToggleRequest) => toggleSkill(request))
}
