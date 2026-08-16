import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, parse, resolve } from 'node:path'
import { findLarkCli, runCommand, type CommandResult } from './capabilities'

type ProductStorageMode = 'local' | 'feishu'

interface FeishuFolderRecord {
  token: string
  url?: string
  displayPath: string
}

export interface IterationRecord {
  id: string
  productId: string
  name: string
  createdAt: string
  localPath: string
  documentsPath: string
  prototypesPath: string
  manifestPath: string
  contextFilePath: string
  feishuFolder?: FeishuFolderRecord
}

export interface ProductRecord {
  id: string
  name: string
  storageMode: ProductStorageMode
  localPath: string
  manifestPath: string
  contextFilePath: string
  documentsDirectory?: string
  prototypeDirectory?: string
  feishuFolder?: FeishuFolderRecord
  iterations: IterationRecord[]
  createdAt: string
}

interface KernelRegistry {
  version: 1
  products: ProductRecord[]
}

interface ProductCreationRequest {
  name: string
  parentDirectory: string
  storageMode: ProductStorageMode
  documentsDirectory?: string
  prototypeDirectory?: string
}

interface IterationCreationRequest {
  productId: string
  name: string
}

interface ProductCreationDefaults {
  localParentDirectory: string
  feishuCliInstalled: boolean
  feishuCliPath?: string
}

interface ProductActionResult<T = undefined> {
  ok: boolean
  data?: T
  error?: string
}

const emptyRegistry = (): KernelRegistry => ({ version: 1, products: [] })
let registryQueue: Promise<unknown> = Promise.resolve()

function kernelRoot(): string {
  return join(app.getPath('userData'), 'kernel')
}

function registryPath(): string {
  return join(kernelRoot(), 'products.json')
}

function validFileName(name: string): boolean {
  return name.length > 0 && Buffer.byteLength(name, 'utf8') <= 200 && !/[\x00-\x1f/\\:*?"<>|]/.test(name)
}

function markdownPath(path: string): string {
  return path.replace(/`/g, '\\`')
}

function parseJsonEnvelope(result: CommandResult): Record<string, unknown> | null {
  try {
    return JSON.parse(result.stdout || result.stderr) as Record<string, unknown>
  } catch {
    return null
  }
}

function commandError(result: CommandResult): string {
  const payload = parseJsonEnvelope(result)
  const error = payload?.error as Record<string, unknown> | undefined
  if (typeof error?.message === 'string') {
    const hint = typeof error.hint === 'string' ? ` ${error.hint}` : ''
    return `${error.message}${hint}`.trim()
  }
  return result.error ?? '飞书文件夹创建失败，请检查飞书 CLI 的配置与授权状态。'
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory()
  } catch {
    return false
  }
}

function normalizeIteration(value: unknown, productId: string): IterationRecord | null {
  const item = value as Partial<IterationRecord> | null
  if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.localPath !== 'string') return null
  return {
    id: item.id,
    productId,
    name: item.name,
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date(0).toISOString(),
    localPath: item.localPath,
    documentsPath: typeof item.documentsPath === 'string' ? item.documentsPath : join(item.localPath, 'documents'),
    prototypesPath: typeof item.prototypesPath === 'string' ? item.prototypesPath : join(item.localPath, 'prototypes'),
    manifestPath: typeof item.manifestPath === 'string' ? item.manifestPath : join(item.localPath, '.helmline-iteration.json'),
    contextFilePath: typeof item.contextFilePath === 'string' ? item.contextFilePath : join(item.localPath, 'ITERATION.md'),
    feishuFolder: item.feishuFolder
  }
}

function normalizeProduct(value: unknown): ProductRecord | null {
  const item = value as Partial<ProductRecord> | null
  if (!item || typeof item.id !== 'string' || typeof item.name !== 'string' || typeof item.localPath !== 'string') return null
  const iterations = Array.isArray(item.iterations)
    ? item.iterations.map((iteration) => normalizeIteration(iteration, item.id as string)).filter((iteration): iteration is IterationRecord => Boolean(iteration))
    : []
  return {
    id: item.id,
    name: item.name,
    storageMode: item.storageMode === 'feishu' ? 'feishu' : 'local',
    localPath: item.localPath,
    manifestPath: typeof item.manifestPath === 'string' ? item.manifestPath : join(item.localPath, '.helmline-product.json'),
    contextFilePath: typeof item.contextFilePath === 'string' ? item.contextFilePath : join(item.localPath, 'PRODUCT.md'),
    documentsDirectory: typeof item.documentsDirectory === 'string' ? item.documentsDirectory : undefined,
    prototypeDirectory: typeof item.prototypeDirectory === 'string' ? item.prototypeDirectory : undefined,
    feishuFolder: item.feishuFolder,
    iterations: iterations.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date(0).toISOString()
  }
}

async function discoverDefaultProducts(): Promise<ProductRecord[]> {
  const root = join(app.getPath('documents'), 'Helmline')
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const products: ProductRecord[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    try {
      const parsed = JSON.parse(await readFile(join(root, entry.name, '.helmline-product.json'), 'utf8')) as unknown
      const product = normalizeProduct(parsed)
      if (product) products.push(product)
    } catch {}
  }
  return products.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

async function readRegistry(): Promise<KernelRegistry> {
  try {
    const parsed = JSON.parse(await readFile(registryPath(), 'utf8')) as Partial<KernelRegistry>
    const products = Array.isArray(parsed.products)
      ? parsed.products.map(normalizeProduct).filter((product): product is ProductRecord => Boolean(product))
      : []
    return { version: 1, products }
  } catch {
    const products = await discoverDefaultProducts()
    const registry = { ...emptyRegistry(), products }
    if (products.length > 0) await writeRegistry(registry)
    return registry
  }
}

async function writeRegistry(registry: KernelRegistry): Promise<void> {
  await mkdir(kernelRoot(), { recursive: true })
  const temporaryPath = join(kernelRoot(), `products.${process.pid}.${randomUUID()}.tmp`)
  await writeFile(temporaryPath, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
  await rename(temporaryPath, registryPath())
}

function serializeRegistryOperation<T>(operation: () => Promise<T>): Promise<T> {
  const task = registryQueue.then(operation, operation)
  registryQueue = task.then(() => undefined, () => undefined)
  return task
}

function productMarkdown(product: ProductRecord): string {
  const iterationLines = product.iterations.length > 0
    ? product.iterations.map((iteration) => `- ${iteration.createdAt} · ${iteration.name} · \`${markdownPath(iteration.localPath)}\``)
    : ['- 暂无迭代']
  return [
    `# ${product.name}`,
    '',
    '此文件由 Helmline Local Kernel 维护，用于记录产品工作区和迭代目录。',
    '',
    '## 产品',
    '',
    `- 产品工作区：\`${markdownPath(product.localPath)}\``,
    `- 最终产品文档存储方式：${product.storageMode === 'feishu' ? '飞书文档' : '本地文档'}`,
    `- 本地文档目录：${product.documentsDirectory ? `关联 \`${markdownPath(product.documentsDirectory)}\`` : '按迭代使用工作区内 documents'}`,
    `- 产品原型目录：${product.prototypeDirectory ? `关联 \`${markdownPath(product.prototypeDirectory)}\`` : '按迭代使用工作区内 prototypes'}`,
    ...(product.feishuFolder ? [`- 飞书产品目录：${product.feishuFolder.url ?? product.feishuFolder.displayPath}`] : []),
    '',
    '## 目录约定',
    '',
    '- 每次需求变更必须创建独立迭代。',
    '- 本地结构为：产品工作区 / 迭代名称 / documents 与 prototypes。',
    '- 关联已有目录时，迭代中的 documents 或 prototypes 是指向已有目录的链接，不复制和覆盖原目录。',
    '- documents 用于存放该迭代产生的需求、设计、分析、测试和交付文档。',
    '- prototypes 用于存放或关联产品原型工程；关联已有工程时保持其技术栈、入口、组件与视觉体系，只做增量修改。',
    '',
    '## 迭代',
    '',
    ...iterationLines,
    ''
  ].join('\n')
}

function iterationMarkdown(product: ProductRecord, iteration: IterationRecord): string {
  return [
    `# ${iteration.name}`,
    '',
    `所属产品：${product.name}`,
    `创建时间：${iteration.createdAt}`,
    '',
    '## 目录',
    '',
    `- 迭代工作区：\`${markdownPath(iteration.localPath)}\``,
    `- 本地文档目录：\`${markdownPath(iteration.documentsPath)}\``,
    ...(product.documentsDirectory ? [`- 本地文档关联目标：\`${markdownPath(product.documentsDirectory)}\``] : []),
    `- 产品原型目录：\`${markdownPath(iteration.prototypesPath)}\``,
    ...(product.prototypeDirectory ? [`- 产品原型关联目标：\`${markdownPath(product.prototypeDirectory)}\``] : []),
    ...(iteration.feishuFolder ? [`- 飞书文档目录：${iteration.feishuFolder.url ?? iteration.feishuFolder.displayPath}`] : []),
    '',
    '## 执行约束',
    '',
    '- 本迭代产生的需求、设计、分析、测试、交付文档写入 documents。',
    product.prototypeDirectory
      ? '- 产品原型目录关联已有工程；必须基于该工程的现有技术栈、入口、组件和视觉体系增量修改，不要另建平行静态页面。'
      : '- 产品原型写入 prototypes；先检查目录现状，新目录应创建可在浏览器运行的入口和所需资源。',
    '- 不要把本迭代产物写入其他迭代或临时目录。',
    ''
  ].join('\n')
}

async function writeProductFiles(product: ProductRecord): Promise<void> {
  await writeFile(product.contextFilePath, productMarkdown(product), 'utf8')
  await writeFile(product.manifestPath, `${JSON.stringify(product, null, 2)}\n`, 'utf8')
}

async function createFeishuFolder(name: string, parentToken?: string): Promise<{ token: string; url?: string } | { error: string }> {
  const cli = await findLarkCli()
  if (!cli) return { error: '本机未安装飞书 CLI，无法使用飞书存储。' }
  const args = ['drive', '+create-folder', '--name', name, '--as', 'user', '--format', 'json']
  if (parentToken) args.push('--folder-token', parentToken)
  const result = await runCommand(cli.path, args, { timeout: 30_000 })
  const payload = parseJsonEnvelope(result)
  const data = payload?.data as Record<string, unknown> | undefined
  const token = data?.folder_token
  if (!result.ok || payload?.ok !== true || typeof token !== 'string' || !token) return { error: commandError(result) }
  return { token, url: typeof data.url === 'string' ? data.url : undefined }
}

async function productCreationDefaults(): Promise<ProductCreationDefaults> {
  const cli = await findLarkCli()
  return {
    localParentDirectory: join(app.getPath('documents'), 'Helmline'),
    feishuCliInstalled: Boolean(cli),
    feishuCliPath: cli?.path
  }
}

async function chooseProductParentDirectory(event: Electron.IpcMainInvokeEvent): Promise<string | null> {
  const options: Electron.OpenDialogOptions = {
    title: '选择 Helmline 产品工作目录',
    defaultPath: join(app.getPath('documents'), 'Helmline'),
    properties: ['openDirectory', 'createDirectory']
  }
  const owner = BrowserWindow.fromWebContents(event.sender)
  const selection = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
  return selection.canceled ? null : selection.filePaths[0] ?? null
}

async function chooseProductContentDirectory(
  event: Electron.IpcMainInvokeEvent,
  request: { kind?: 'documents' | 'prototype' }
): Promise<string | null> {
  const kind = request?.kind === 'prototype' ? 'prototype' : 'documents'
  const options: Electron.OpenDialogOptions = {
    title: kind === 'prototype' ? '关联已有产品原型项目目录' : '关联已有本地文档目录',
    properties: ['openDirectory']
  }
  const owner = BrowserWindow.fromWebContents(event.sender)
  const selection = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
  return selection.canceled ? null : selection.filePaths[0] ?? null
}

async function listProducts(): Promise<ProductRecord[]> {
  await registryQueue
  return (await readRegistry()).products
}

export async function getIterationContext(iterationId: string): Promise<{ product: ProductRecord; iteration: IterationRecord } | null> {
  if (typeof iterationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(iterationId)) return null
  await registryQueue
  const registry = await readRegistry()
  for (const product of registry.products) {
    const iteration = product.iterations.find((item) => item.id === iterationId)
    if (iteration) return { product, iteration }
  }
  return null
}

async function createProduct(request: ProductCreationRequest): Promise<ProductActionResult<ProductRecord>> {
  return serializeRegistryOperation(async () => {
    const name = typeof request?.name === 'string' ? request.name.trim() : ''
    if (!validFileName(name)) return { ok: false, error: '产品名称不能为空，且不能包含 / \\ : * ? " < > | 等路径字符。' }
    if (request.storageMode !== 'local' && request.storageMode !== 'feishu') return { ok: false, error: '请选择有效的文档存储方式。' }
    if (typeof request.parentDirectory !== 'string' || !isAbsolute(request.parentDirectory)) return { ok: false, error: '请选择有效的本地工作目录。' }

    const documentsDirectory = typeof request.documentsDirectory === 'string' && request.documentsDirectory
      ? resolve(request.documentsDirectory)
      : undefined
    const prototypeDirectory = typeof request.prototypeDirectory === 'string' && request.prototypeDirectory
      ? resolve(request.prototypeDirectory)
      : undefined
    if (documentsDirectory && (!isAbsolute(request.documentsDirectory as string) || !(await isDirectory(documentsDirectory)))) {
      return { ok: false, error: '关联的本地文档目录不存在或不是文件夹。' }
    }
    if (prototypeDirectory && (!isAbsolute(request.prototypeDirectory as string) || !(await isDirectory(prototypeDirectory)))) {
      return { ok: false, error: '关联的产品原型目录不存在或不是文件夹。' }
    }

    const parentDirectory = resolve(request.parentDirectory)
    if (parentDirectory === parse(parentDirectory).root) return { ok: false, error: '不能直接将磁盘根目录作为产品工作目录。' }
    const localPath = join(parentDirectory, name)
    if (await pathExists(localPath)) return { ok: false, error: `本地目录已存在：${localPath}` }

    const product: ProductRecord = {
      id: randomUUID(),
      name,
      storageMode: request.storageMode,
      localPath,
      manifestPath: join(localPath, '.helmline-product.json'),
      contextFilePath: join(localPath, 'PRODUCT.md'),
      documentsDirectory,
      prototypeDirectory,
      iterations: [],
      createdAt: new Date().toISOString()
    }
    let localWorkspaceCreated = false
    try {
      await mkdir(parentDirectory, { recursive: true })
      await mkdir(localPath)
      localWorkspaceCreated = true
      if (request.storageMode === 'feishu') {
        const remote = await createFeishuFolder(name)
        if ('error' in remote) throw new Error(remote.error)
        product.feishuFolder = { token: remote.token, url: remote.url, displayPath: `我的空间/${name}` }
      }
      await writeProductFiles(product)
      const registry = await readRegistry()
      registry.products.unshift(product)
      await writeRegistry(registry)
      return { ok: true, data: product }
    } catch (error) {
      if (localWorkspaceCreated) await rm(localPath, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: error instanceof Error ? error.message : '产品创建失败。' }
    }
  })
}

async function createIteration(request: IterationCreationRequest): Promise<ProductActionResult<IterationRecord>> {
  return serializeRegistryOperation(async () => {
    const name = typeof request?.name === 'string' ? request.name.trim() : ''
    if (!validFileName(name)) return { ok: false, error: '迭代名称不能为空，且不能包含 / \\ : * ? " < > | 等路径字符。' }
    const registry = await readRegistry()
    const product = registry.products.find((item) => item.id === request?.productId)
    if (!product) return { ok: false, error: '产品不存在或已被删除。' }

    const localPath = join(product.localPath, name)
    if (await pathExists(localPath)) return { ok: false, error: `迭代目录已存在：${localPath}` }
    const iteration: IterationRecord = {
      id: randomUUID(),
      productId: product.id,
      name,
      createdAt: new Date().toISOString(),
      localPath,
      documentsPath: join(localPath, 'documents'),
      prototypesPath: join(localPath, 'prototypes'),
      manifestPath: join(localPath, '.helmline-iteration.json'),
      contextFilePath: join(localPath, 'ITERATION.md')
    }
    let localIterationCreated = false
    try {
      await mkdir(localPath)
      localIterationCreated = true
      if (product.documentsDirectory) {
        await symlink(product.documentsDirectory, iteration.documentsPath, process.platform === 'win32' ? 'junction' : 'dir')
      } else {
        await mkdir(iteration.documentsPath)
      }
      if (product.prototypeDirectory) {
        await symlink(product.prototypeDirectory, iteration.prototypesPath, process.platform === 'win32' ? 'junction' : 'dir')
      } else {
        await mkdir(iteration.prototypesPath)
      }
      if (product.storageMode === 'feishu') {
        if (!product.feishuFolder?.token) throw new Error('产品缺少飞书父文件夹信息，无法创建迭代目录。')
        const remote = await createFeishuFolder(name, product.feishuFolder.token)
        if ('error' in remote) throw new Error(remote.error)
        iteration.feishuFolder = {
          token: remote.token,
          url: remote.url,
          displayPath: `${product.feishuFolder.displayPath}/${name}`
        }
      }
      await writeFile(iteration.contextFilePath, iterationMarkdown(product, iteration), 'utf8')
      await writeFile(iteration.manifestPath, `${JSON.stringify(iteration, null, 2)}\n`, 'utf8')
      product.iterations.push(iteration)
      product.iterations.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      await writeProductFiles(product)
      await writeRegistry(registry)
      return { ok: true, data: iteration }
    } catch (error) {
      if (localIterationCreated) await rm(localPath, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: error instanceof Error ? error.message : '迭代创建失败。' }
    }
  })
}

async function renameProduct(request: { productId: string; name: string }): Promise<ProductActionResult<ProductRecord>> {
  return serializeRegistryOperation(async () => {
    const name = typeof request?.name === 'string' ? request.name.trim() : ''
    if (!validFileName(name)) return { ok: false, error: '产品名称无效。' }
    const registry = await readRegistry()
    const product = registry.products.find((item) => item.id === request?.productId)
    if (!product) return { ok: false, error: '产品不存在或已被删除。' }
    product.name = name
    await writeProductFiles(product)
    await writeRegistry(registry)
    return { ok: true, data: product }
  })
}

async function removeProduct(request: { productId: string }): Promise<ProductActionResult> {
  return serializeRegistryOperation(async () => {
    const registry = await readRegistry()
    const nextProducts = registry.products.filter((product) => product.id !== request?.productId)
    if (nextProducts.length === registry.products.length) return { ok: false, error: '产品不存在或已被删除。' }
    await writeRegistry({ ...registry, products: nextProducts })
    return { ok: true }
  })
}

export function registerProductIpcHandlers(): void {
  ipcMain.handle('product:list', listProducts)
  ipcMain.handle('product:create:defaults', productCreationDefaults)
  ipcMain.handle('product:create:choose-directory', chooseProductParentDirectory)
  ipcMain.handle('product:create:choose-content-directory', chooseProductContentDirectory)
  ipcMain.handle('product:create', (_event, request: ProductCreationRequest) => createProduct(request))
  ipcMain.handle('iteration:create', (_event, request: IterationCreationRequest) => createIteration(request))
  ipcMain.handle('product:rename', (_event, request: { productId: string; name: string }) => renameProduct(request))
  ipcMain.handle('product:remove', (_event, request: { productId: string }) => removeProduct(request))
}
