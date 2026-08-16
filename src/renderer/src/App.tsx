import { type DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bot,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  CirclePlus,
  Cloud,
  Code2,
  CornerDownLeft,
  FileText,
  ExternalLink,
  Eye,
  FolderKanban,
  FolderOpen,
  GitBranchPlus,
  HardDrive,
  ImagePlus,
  LoaderCircle,
  MessageSquareText,
  PanelBottomClose,
  PanelBottomOpen,
  PackagePlus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Terminal,
  UserRound,
  X
} from 'lucide-react'
import { CapabilityCenter } from './CapabilityCenter'

type ScanState = 'scanning' | 'complete' | 'error'
type AccessLevel = 'danger-full-access'

interface Product {
  id: number
  name: string
  updatedAt: string
  backendId: string
  storageMode: ProductStorageMode
  localPath: string
  manifestPath: string
  contextFilePath: string
  documentsDirectory?: string
  prototypeDirectory?: string
  feishuFolder?: CreatedProductRecord['feishuFolder']
  iterations: ProductIterationRecord[]
  createdAt: string
}

interface ChatMessage {
  id: number | string
  role: 'assistant' | 'user'
  content: string
  channel?: ConversationChannel
  createdAt?: string
  isError?: boolean
  images?: ChatImageAttachment[]
}

interface ActiveRun {
  requestId: string
  productId: number
  iterationId: string
  channel: ConversationChannel
  label: string
  targetSegments: string[]
  displayedSegments: string[]
  result?: CliRunResult
}

const providerMeta: Record<CliKind, { name: string; description: string; monogram: string }> = {
  codex: {
    name: 'Codex CLI',
    description: 'OpenAI 编码智能体命令行工具',
    monogram: 'CX'
  },
  claude: {
    name: 'Claude CLI',
    description: 'Anthropic Claude Code 命令行工具',
    monogram: 'CL'
  }
}

const initialProducts: Product[] = []

const initialMessages: ChatMessage[] = [
  {
    id: 1,
    role: 'assistant',
    channel: 'discussion',
    content: '你好，我已经准备好协助你完善这个产品。你可以描述目标、补充需求，或者直接告诉我下一步要完成什么。'
  }
]

const initialPrototypeMessages: ChatMessage[] = [{
  id: 'prototype-welcome',
  role: 'assistant',
  channel: 'prototype',
  content: '你可以直接描述希望调整的页面、流程或交互。完成修改后，原型预览会自动刷新。'
}]

function formatCreatedAt(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date).replaceAll('/', '-')
}

function mapProductRecord(record: CreatedProductRecord, id: number): Product {
  return {
    id,
    name: record.name,
    updatedAt: record.iterations.length > 0 ? formatCreatedAt(record.iterations.at(-1)?.createdAt ?? record.createdAt) : formatCreatedAt(record.createdAt),
    backendId: record.id,
    storageMode: record.storageMode,
    localPath: record.localPath,
    manifestPath: record.manifestPath,
    contextFilePath: record.contextFilePath,
    documentsDirectory: record.documentsDirectory,
    prototypeDirectory: record.prototypeDirectory,
    feishuFolder: record.feishuFolder,
    iterations: [...record.iterations].sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
    createdAt: record.createdAt
  }
}

function createCliPrompt(
  product: Product,
  iteration: ProductIterationRecord,
  history: ChatMessage[],
  latestMessage: string,
  channel: ConversationChannel
): string {
  const transcript = history
    .slice(-12)
    .map((message) => {
      const imageNote = message.images?.length
        ? `\n[附加图片：${message.images.map((image) => image.name).join('、')}]`
        : ''
      return `${message.role === 'user' ? '用户' : '助手'}：${message.content}${imageNote}`
    })
    .join('\n')
    .slice(-12_000)

  return [
    '你正在 Helmline Studio 的产品工作台中与用户对话。',
    channel === 'discussion'
      ? [
          '当前是“方案讨论”模式。请以产品经理的角色探讨本次产品迭代。',
          '优先关注用户问题、业务目标、使用场景、功能边界、流程、状态、异常处理和验收标准。',
          '默认不要展开类、函数、接口或代码实现细节。用户明确询问技术可行性时，可以检查代码作为证据，但请用产品语言给出结论；只有用户明确要求开发或修复时才进入技术执行。'
        ].join('\n')
      : [
          '当前是“原型预览”模式。请以产品经理和原型设计协作者的角色理解用户输入，并直接修改当前迭代的产品原型目录。',
          'Helmline 主进程会提供经过真实路径解析的原型工作区契约。若目录是已有项目，必须先检查现有工程、Git 状态、页面入口、组件与视觉体系，在原实现上做最小增量修改；只有新目录才创建新的入口和资源。',
          '除非用户明确要求重做，不要创建平行静态页面，不要替换已有项目入口，不要覆盖用户已有改动。',
          '完成后简要说明用户能看到的产品变化，不要用大段代码细节代替结果。不要修改本地文档目录或产品工作区之外的文件。'
        ].join('\n'),
    `当前产品：${product.name}`,
    [
          '以下是 Helmline 在本迭代会话启动时提供的文件目录上下文：',
          `- 当前迭代：${iteration.name}`,
          `- 迭代工作区：${iteration.localPath}`,
          `- 本地文档目录：${iteration.documentsPath}`,
          product.documentsDirectory ? `- 本地文档关联目标：${product.documentsDirectory}` : '',
          `- 产品原型目录：${iteration.prototypesPath}`,
          product.prototypeDirectory ? `- 产品原型关联目标：${product.prototypeDirectory}` : '',
          `- 迭代说明文件：${iteration.contextFilePath}`,
          product.storageMode === 'feishu' && product.feishuFolder
            ? `- 最终产品文档存储：飞书文档（${iteration.feishuFolder?.url ?? iteration.feishuFolder?.displayPath ?? product.feishuFolder.displayPath}）`
            : '- 最终产品文档存储：本地文档',
          '目录使用规则：本迭代产生的需求、设计、分析、测试和交付文档写入本地文档目录；原型产物写入产品原型目录。若该目录关联已有工程，保持其现有技术栈、入口、组件和视觉体系；若是新目录，再按可在浏览器运行的方式创建入口与资源。不要写入其他迭代或临时目录。'
        ].filter(Boolean).join('\n'),
    '默认使用中文直接、清晰地回答。你拥有完全访问权限，可以运行本机命令，并在用户明确要求修改或构建时编辑当前项目。不要执行用户未授权的破坏性、外部或扩大范围的操作。',
    transcript ? `最近对话：\n${transcript}` : '',
    `${channel === 'prototype' ? '用户的原型修改要求' : '用户的新消息'}：\n${latestMessage}`,
    '请给出对用户有帮助的最终回复，不要只描述思考过程。'
  ].filter(Boolean).join('\n\n')
}

function createContinuationPrompt(channel: ConversationChannel, latestMessage: string): string {
  return channel === 'discussion'
    ? [
        '继续当前 Helmline 产品迭代会话。仍以产品经理视角讨论，优先输出用户价值、产品流程、功能边界和验收标准；除非用户明确要求，不展开代码实现细节。',
        `用户的新消息：\n${latestMessage}`
      ].join('\n\n')
    : [
        '切换或继续“原型预览”模式。严格遵守 Helmline 本次请求附带的原型工作区契约：已有项目必须基于现有入口、组件和视觉体系做最小增量修改，不得另建平行静态页面或重做整个原型。完成后只需概述可见变化。',
        `用户的原型修改要求：\n${latestMessage}`
      ].join('\n\n')
}

export function App(): React.JSX.Element {
  const desktopBridge = window.helmline
  const [scanState, setScanState] = useState<ScanState>('scanning')
  const [installations, setInstallations] = useState<CliInstallation[]>([])
  const [selectedCli, setSelectedCli] = useState<CliInstallation | null>(null)
  const [isWorkspaceOpen, setIsWorkspaceOpen] = useState(false)
  const [products, setProducts] = useState<Product[]>(initialProducts)
  const [visibleProductIds, setVisibleProductIds] = useState<number[]>([])
  const [selectedProductId, setSelectedProductId] = useState(0)
  const [workspaceView, setWorkspaceView] = useState<'iterations' | 'chat'>('iterations')
  const [selectedIterationId, setSelectedIterationId] = useState<string | null>(null)
  const [editingProductId, setEditingProductId] = useState<number | null>(null)
  const [editingProductSource, setEditingProductSource] = useState<'sidebar' | 'header' | null>(null)
  const [editingProductName, setEditingProductName] = useState('')
  const [productCreationOpen, setProductCreationOpen] = useState(false)
  const [productCreationDefaults, setProductCreationDefaults] = useState<ProductCreationDefaults | null>(null)
  const [productCreationName, setProductCreationName] = useState('')
  const [productCreationParent, setProductCreationParent] = useState('')
  const [productCreationDocumentsDirectory, setProductCreationDocumentsDirectory] = useState('')
  const [productCreationPrototypeDirectory, setProductCreationPrototypeDirectory] = useState('')
  const [productStorageMode, setProductStorageMode] = useState<ProductStorageMode>('local')
  const [productCreationLoading, setProductCreationLoading] = useState(false)
  const [productCreationSubmitting, setProductCreationSubmitting] = useState(false)
  const [productCreationError, setProductCreationError] = useState('')
  const [productPickerOpen, setProductPickerOpen] = useState(false)
  const [productContextMenu, setProductContextMenu] = useState<{ productId: number; x: number; y: number } | null>(null)
  const [iterationCreationOpen, setIterationCreationOpen] = useState(false)
  const [iterationCreationProductId, setIterationCreationProductId] = useState(0)
  const [iterationCreationFixed, setIterationCreationFixed] = useState(false)
  const [iterationCreationName, setIterationCreationName] = useState('')
  const [iterationCreationSubmitting, setIterationCreationSubmitting] = useState(false)
  const [iterationCreationError, setIterationCreationError] = useState('')
  const [messagesByIteration, setMessagesByIteration] = useState<Record<string, ChatMessage[]>>({})
  const [conversationTab, setConversationTab] = useState<ConversationChannel>('discussion')
  const [prototypeComposerCollapsed, setPrototypeComposerCollapsed] = useState(false)
  const [previewState, setPreviewState] = useState<'idle' | 'starting' | 'approval' | 'ready' | 'error'>('idle')
  const [previewError, setPreviewError] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [previewCommand, setPreviewCommand] = useState('')
  const [previewRestartToken, setPreviewRestartToken] = useState(0)
  const [draft, setDraft] = useState('')
  const [selectedImages, setSelectedImages] = useState<ChatImageAttachment[]>([])
  const [imagePolicy, setImagePolicy] = useState<ImageAttachmentPolicy>({
    maxCount: 10,
    maxPerImageBytes: Math.floor(10 * 1024 * 1024 * 3 / 4),
    maxTotalBytes: 20 * 1024 * 1024,
    supportedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
  })
  const [imageError, setImageError] = useState('')
  const [isDraggingImages, setIsDraggingImages] = useState(false)
  const [previewImage, setPreviewImage] = useState<ChatImageAttachment | null>(null)
  const [accessLevel, setAccessLevel] = useState<AccessLevel>('danger-full-access')
  const [activeRun, setActiveRun] = useState<ActiveRun | null>(null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [capabilityCenterOpen, setCapabilityCenterOpen] = useState(false)
  const messageEndRef = useRef<HTMLDivElement>(null)
  const productListRef = useRef<HTMLDivElement>(null)
  const productPickerRef = useRef<HTMLDivElement>(null)
  const productContextMenuRef = useRef<HTMLDivElement>(null)
  const previewHostRef = useRef<HTMLDivElement>(null)
  const nextProductIdRef = useRef(1)
  const nextProductNumberRef = useRef(1)
  const nextMessageIdRef = useRef(10)
  const imageDragDepthRef = useRef(0)
  const cancelRenameRef = useRef(false)
  const approvedPrototypeCommandsRef = useRef(new Set<string>())

  const selectedProduct = products.find((product) => product.id === selectedProductId) ?? products[0]
  const visibleProducts = products.filter((product) => visibleProductIds.includes(product.id))
  const contextMenuProduct = products.find((product) => product.id === productContextMenu?.productId)
  const selectedIteration = selectedProduct?.iterations.find((iteration) => iteration.id === selectedIterationId)
  const storedIterationMessages = selectedIteration ? messagesByIteration[selectedIteration.id] : undefined
  const messages = selectedIteration
    ? storedIterationMessages && storedIterationMessages.length > 0
      ? conversationTab === 'discussion'
        ? storedIterationMessages
        : storedIterationMessages.filter((message) => (message.channel ?? 'discussion') === 'prototype')
      : conversationTab === 'discussion'
        ? initialMessages
        : initialPrototypeMessages
    : []
  const pathSeparator = desktopBridge?.platform === 'win32' ? '\\' : '/'
  const productCreationWorkspacePath = productCreationParent
    ? `${productCreationParent.replace(/[\\/]+$/, '')}${pathSeparator}${productCreationName.trim() || '产品名称'}`
    : ''
  const productCreationDocumentsPath = productCreationDocumentsDirectory || (productCreationWorkspacePath
    ? `${productCreationWorkspacePath}${pathSeparator}迭代名称${pathSeparator}documents`
    : '')
  const productCreationPrototypePath = productCreationPrototypeDirectory || (productCreationWorkspacePath
    ? `${productCreationWorkspacePath}${pathSeparator}迭代名称${pathSeparator}prototypes`
    : '')

  const installationsByKind = useMemo(
    () => ({
      codex: installations.filter((item) => item.kind === 'codex'),
      claude: installations.filter((item) => item.kind === 'claude')
    }),
    [installations]
  )

  async function scanCli(): Promise<void> {
    setScanState('scanning')
    setSelectedCli(null)
    if (!desktopBridge) {
      await new Promise((resolve) => window.setTimeout(resolve, 700))
      setInstallations([])
      setScanState('error')
      return
    }
    try {
      const [detected] = await Promise.all([
        desktopBridge.detectCliInstallations(),
        new Promise((resolve) => window.setTimeout(resolve, 1_200))
      ])
      setInstallations(detected)
      setScanState('complete')
    } catch {
      setInstallations([])
      setScanState('error')
    }
  }

  useEffect(() => {
    void scanCli()
    if (desktopBridge) {
      void desktopBridge.getImageAttachmentPolicy().then(setImagePolicy).catch(() => {})
      void desktopBridge.listProducts().then((records) => {
        nextProductIdRef.current = 1
        const restored = records.map((record) => mapProductRecord(record, nextProductIdRef.current++))
        setProducts(restored)
        setVisibleProductIds(restored.map((product) => product.id))
        setSelectedProductId(restored[0]?.id ?? 0)
        setWorkspaceView('iterations')
        setSelectedIterationId(null)
        nextProductNumberRef.current = restored.length + 1
      }).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!previewImage) return
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPreviewImage(null)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [previewImage])

  useEffect(() => {
    if (!desktopBridge || workspaceView !== 'chat' || !selectedIterationId) return
    let cancelled = false
    void desktopBridge.listConversationMessages(selectedIterationId).then((history) => {
      if (cancelled) return
      setMessagesByIteration((current) => ({
        ...current,
        [selectedIterationId]: history.map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          channel: message.channel,
          createdAt: message.createdAt,
          isError: message.isError,
          images: message.images?.map((image) => ({
            token: image.id,
            name: image.name,
            mimeType: image.mimeType,
            size: image.size,
            previewUrl: image.previewUrl
          }))
        }))
      }))
    }).catch(() => {})
    return () => { cancelled = true }
  }, [desktopBridge, selectedIterationId, workspaceView])

  useEffect(() => {
    if (!desktopBridge || workspaceView !== 'chat' || conversationTab !== 'prototype' || !selectedIterationId) return
    let cancelled = false
    setPreviewState('starting')
    setPreviewError('')
    setPreviewUrl('')
    setPreviewCommand('')
    void desktopBridge.startPrototypePreview(
      selectedIterationId,
      approvedPrototypeCommandsRef.current.has(selectedIterationId)
    ).then((result) => {
      if (cancelled) {
        void desktopBridge.setPrototypePreviewVisible(false)
        return
      }
      if (!result.ok) {
        if (result.requiresCommandApproval) {
          setPreviewState('approval')
          setPreviewCommand(result.command ?? '')
          setPreviewError(result.error ?? '')
          return
        }
        setPreviewState('error')
        setPreviewError(result.error ?? '无法启动原型预览。')
        return
      }
      setPreviewState('ready')
      setPreviewUrl(result.url ?? '')
    }).catch((error) => {
      if (cancelled) return
      setPreviewState('error')
      setPreviewError(error instanceof Error ? error.message : '无法启动原型预览。')
    })
    return () => {
      cancelled = true
      void desktopBridge.setPrototypePreviewVisible(false)
    }
  }, [conversationTab, desktopBridge, previewRestartToken, selectedIterationId, workspaceView])

  useEffect(() => {
    if (!desktopBridge || previewState !== 'ready' || !previewHostRef.current) return
    const host = previewHostRef.current
    const syncBounds = (): void => {
      const bounds = host.getBoundingClientRect()
      void desktopBridge.setPrototypePreviewBounds({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height
      })
    }
    const observer = new ResizeObserver(syncBounds)
    observer.observe(host)
    window.addEventListener('resize', syncBounds)
    syncBounds()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
    }
  }, [desktopBridge, previewState, prototypeComposerCollapsed])

  useEffect(() => {
    if (!desktopBridge || previewState !== 'ready') return
    const visible = workspaceView === 'chat'
      && conversationTab === 'prototype'
      && !capabilityCenterOpen
      && !productCreationOpen
      && !iterationCreationOpen
      && !previewImage
    void desktopBridge.setPrototypePreviewVisible(visible)
  }, [
    capabilityCenterOpen,
    conversationTab,
    desktopBridge,
    iterationCreationOpen,
    previewImage,
    previewState,
    productCreationOpen,
    workspaceView
  ])

  useEffect(() => {
    if (!desktopBridge || workspaceView === 'chat') return
    setPreviewState('idle')
    setPreviewUrl('')
    void desktopBridge.stopPrototypePreview()
  }, [desktopBridge, workspaceView])

  useEffect(() => {
    if (!productPickerOpen) return
    const closePicker = (event: PointerEvent): void => {
      if (!productPickerRef.current?.contains(event.target as Node)) setProductPickerOpen(false)
    }
    window.addEventListener('pointerdown', closePicker)
    return () => window.removeEventListener('pointerdown', closePicker)
  }, [productPickerOpen])

  useEffect(() => {
    if (!productContextMenu) return
    const closeMenu = (event: PointerEvent): void => {
      if (!productContextMenuRef.current?.contains(event.target as Node)) setProductContextMenu(null)
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setProductContextMenu(null)
    }
    window.addEventListener('pointerdown', closeMenu)
    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('pointerdown', closeMenu)
      window.removeEventListener('keydown', closeOnEscape)
    }
  }, [productContextMenu])

  useEffect(() => {
    messageEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, selectedProductId, activeRun?.label, activeRun?.displayedSegments.join('').length])

  useEffect(() => {
    productListRef.current
      ?.querySelector<HTMLElement>('[aria-current="true"]')
      ?.closest<HTMLElement>('.product-item')
      ?.scrollIntoView({ block: 'nearest' })
  }, [selectedProductId, products.length])

  useEffect(() => {
    if (!activeRun) {
      setElapsedSeconds(0)
      return
    }
    const startedAt = Date.now()
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000))
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [activeRun?.requestId])

  useEffect(() => {
    if (!activeRun) return
    const timer = window.setInterval(() => {
      setActiveRun((current) => {
        if (!current) return current
        const displayedSegments = [...current.displayedSegments]

        for (let index = 0; index < current.targetSegments.length; index += 1) {
          const targetCharacters = Array.from(current.targetSegments[index] ?? '')
          const displayedCharacters = Array.from(displayedSegments[index] ?? '')
          if (displayedCharacters.length >= targetCharacters.length) continue
          displayedSegments[index] = displayedCharacters.concat(targetCharacters[displayedCharacters.length]).join('')
          return { ...current, displayedSegments }
        }
        return current
      })
    }, 14)
    return () => window.clearInterval(timer)
  }, [activeRun?.requestId])

  useEffect(() => {
    const result = activeRun?.result
    if (!activeRun || !result) return
    const fullyDisplayed = activeRun.targetSegments.every((segment, index) => (
      activeRun.displayedSegments[index] === segment
    ))
    if (!fullyDisplayed) return

    const run = activeRun
    const resultSegments = (result.messages?.length
      ? result.messages
      : result.output
        ? [result.output]
        : [])
      .map((segment) => segment.trim())
      .filter(Boolean)
    const responseMessages: ChatMessage[] = result.ok && resultSegments.length > 0
      ? [{
          id: nextMessageIdRef.current++,
          role: 'assistant',
          channel: run.channel,
          content: resultSegments[resultSegments.length - 1]
        }]
      : [{
        id: nextMessageIdRef.current++,
        role: 'assistant',
        channel: run.channel,
        content: result.error ?? '本地 CLI 执行失败。',
        isError: !result.cancelled
      }]

    setMessagesByIteration((current) => ({
      ...current,
      [run.iterationId]: [...(current[run.iterationId] ?? []), ...responseMessages]
    }))
    if (run.channel === 'prototype' && result.ok) {
      void desktopBridge?.refreshPrototypePreview()
    }
    setActiveRun((current) => current?.requestId === run.requestId ? null : current)
  }, [activeRun])

  async function openProductCreation(): Promise<void> {
    const suggestedName = `未命名产品 ${nextProductNumberRef.current}`
    setProductCreationDefaults(null)
    setProductCreationName(suggestedName)
    setProductCreationParent('')
    setProductCreationDocumentsDirectory('')
    setProductCreationPrototypeDirectory('')
    setProductStorageMode('local')
    setProductCreationError('')
    setProductCreationOpen(true)
    setProductCreationLoading(true)

    if (!desktopBridge) {
      setProductCreationError('普通浏览器无法创建本地产品目录，请在 Helmline 桌面应用中操作。')
      setProductCreationLoading(false)
      return
    }
    try {
      const defaults = await desktopBridge.getProductCreationDefaults()
      setProductCreationDefaults(defaults)
      setProductCreationParent(defaults.localParentDirectory)
      setProductStorageMode(defaults.feishuCliInstalled ? 'feishu' : 'local')
    } catch (error) {
      setProductCreationError(error instanceof Error ? error.message : '无法读取产品创建环境。')
    } finally {
      setProductCreationLoading(false)
    }
  }

  async function chooseProductParent(): Promise<void> {
    if (!desktopBridge || productCreationSubmitting) return
    const selected = await desktopBridge.chooseProductParentDirectory()
    if (selected) setProductCreationParent(selected)
  }

  async function chooseProductContentDirectory(kind: 'documents' | 'prototype'): Promise<void> {
    if (!desktopBridge || productCreationSubmitting) return
    const selected = await desktopBridge.chooseProductContentDirectory(kind)
    if (!selected) return
    if (kind === 'documents') setProductCreationDocumentsDirectory(selected)
    else setProductCreationPrototypeDirectory(selected)
  }

  async function confirmProductCreation(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!desktopBridge || productCreationSubmitting || productCreationLoading) return
    const name = productCreationName.trim()
    if (!name || !productCreationParent) {
      setProductCreationError('请填写产品名称并选择本地工作目录。')
      return
    }

    setProductCreationSubmitting(true)
    setProductCreationError('')
    try {
      const result = await desktopBridge.createProduct({
        name,
        parentDirectory: productCreationParent,
        storageMode: productStorageMode,
        documentsDirectory: productCreationDocumentsDirectory || undefined,
        prototypeDirectory: productCreationPrototypeDirectory || undefined
      })
      if (!result.ok || !result.data) {
        setProductCreationError(result.error ?? '产品创建失败。')
        return
      }

      const productId = nextProductIdRef.current++
      const product = mapProductRecord(result.data, productId)
      setProducts((current) => [product, ...current])
      setVisibleProductIds((current) => [productId, ...current])
      setSelectedProductId(productId)
      setWorkspaceView('iterations')
      setSelectedIterationId(null)
      nextProductNumberRef.current += 1
      setProductCreationOpen(false)
    } catch (error) {
      setProductCreationError(error instanceof Error ? error.message : '产品创建失败。')
    } finally {
      setProductCreationSubmitting(false)
    }
  }

  function beginProductRename(product: Product, source: 'sidebar' | 'header' = 'sidebar'): void {
    cancelRenameRef.current = false
    setEditingProductId(product.id)
    setEditingProductSource(source)
    setEditingProductName(product.name)
  }

  async function commitProductRename(productId: number): Promise<void> {
    const name = editingProductName.trim()
    const product = products.find((item) => item.id === productId)
    setEditingProductId(null)
    setEditingProductSource(null)
    setEditingProductName('')
    if (!name || !product || name === product.name) return
    if (!desktopBridge) return
    const result = await desktopBridge.renameProduct({ productId: product.backendId, name })
    if (!result.ok || !result.data) {
      window.alert(result.error ?? '产品重命名失败。')
      return
    }
    setProducts((current) => current.map((item) => (
      item.id === productId ? { ...item, name: result.data?.name ?? name, updatedAt: '刚刚' } : item
    )))
  }

  function cancelProductRename(): void {
    cancelRenameRef.current = true
    setEditingProductId(null)
    setEditingProductSource(null)
    setEditingProductName('')
  }

  function toggleProductVisibility(productId: number): void {
    setVisibleProductIds((current) => {
      if (!current.includes(productId)) return [...current, productId]
      if (current.length <= 1) return current
      const next = current.filter((id) => id !== productId)
      if (selectedProductId === productId) {
        setSelectedProductId(next[0])
        setWorkspaceView('iterations')
        setSelectedIterationId(null)
      }
      return next
    })
  }

  function openProductContextMenu(event: React.MouseEvent, productId: number): void {
    event.preventDefault()
    setProductContextMenu({
      productId,
      x: Math.min(event.clientX, window.innerWidth - 150),
      y: Math.min(event.clientY, window.innerHeight - 74)
    })
  }

  async function deleteProduct(product: Product): Promise<void> {
    if (activeRun?.productId === product.id) return
    if (!window.confirm(`确定删除“${product.name}”吗？该产品的对话记录也会被删除；本地工作目录和飞书文件夹会保留。`)) return

    if (!desktopBridge) return
    const result = await desktopBridge.removeProduct(product.backendId)
    if (!result.ok) {
      window.alert(result.error ?? '产品删除失败。')
      return
    }

    const remainingProducts = products.filter((item) => item.id !== product.id)
    const remainingVisibleIds = visibleProductIds.filter((id) => id !== product.id)
    if (remainingVisibleIds.length === 0 && remainingProducts.length > 0) remainingVisibleIds.push(remainingProducts[0].id)
    setProducts(remainingProducts)
    setVisibleProductIds(remainingVisibleIds)
    setMessagesByIteration((current) => {
      const next = { ...current }
      product.iterations.forEach((iteration) => delete next[iteration.id])
      return next
    })
    if (editingProductId === product.id) cancelProductRename()
    setProductContextMenu(null)
    if (selectedProductId === product.id) {
      setSelectedProductId(remainingVisibleIds[0] ?? 0)
      setWorkspaceView('iterations')
      setSelectedIterationId(null)
      setDraft('')
      setSelectedImages([])
      setImageError('')
    }
  }

  async function chooseImages(): Promise<void> {
    if (!desktopBridge || activeRun || selectedImages.length >= imagePolicy.maxCount) return
    setImageError('')
    try {
      const result = await desktopBridge.selectChatImages(selectedImages.map((image) => image.token))
      if (result.attachments.length > 0) {
        setSelectedImages((current) => [...current, ...result.attachments].slice(0, imagePolicy.maxCount))
      }
      if (result.error) setImageError(result.error)
    } catch (error) {
      setImageError(error instanceof Error ? error.message : '无法添加图片。')
    }
  }

  function handleImageDragEnter(event: DragEvent<HTMLFormElement>): void {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    imageDragDepthRef.current += 1
    if (!activeRun && selectedImages.length < imagePolicy.maxCount) setIsDraggingImages(true)
  }

  function handleImageDragOver(event: DragEvent<HTMLFormElement>): void {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = activeRun ? 'none' : 'copy'
  }

  function handleImageDragLeave(event: DragEvent<HTMLFormElement>): void {
    if (!event.dataTransfer.types.includes('Files')) return
    imageDragDepthRef.current = Math.max(0, imageDragDepthRef.current - 1)
    if (imageDragDepthRef.current === 0) setIsDraggingImages(false)
  }

  async function handleImageDrop(event: DragEvent<HTMLFormElement>): Promise<void> {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    imageDragDepthRef.current = 0
    setIsDraggingImages(false)
    if (!desktopBridge || activeRun || selectedImages.length >= imagePolicy.maxCount) return

    const files = Array.from(event.dataTransfer.files)
    if (files.length === 0) return
    setImageError('')
    try {
      const result = await desktopBridge.addDroppedChatImages(
        files,
        selectedImages.map((image) => image.token)
      )
      if (result.attachments.length > 0) {
        setSelectedImages((current) => [...current, ...result.attachments].slice(0, imagePolicy.maxCount))
      }
      if (result.error) setImageError(result.error)
    } catch (error) {
      setImageError(error instanceof Error ? error.message : '无法添加拖入的图片。')
    }
  }

  function removeImage(token: string): void {
    setSelectedImages((current) => current.filter((image) => image.token !== token))
    setImageError('')
  }

  function selectProduct(productId: number): void {
    setSelectedProductId(productId)
    setWorkspaceView('iterations')
    setSelectedIterationId(null)
    setConversationTab('discussion')
    setDraft('')
    setSelectedImages([])
    setImageError('')
  }

  function enterIteration(iteration: ProductIterationRecord): void {
    setSelectedIterationId(iteration.id)
    setWorkspaceView('chat')
    setConversationTab('discussion')
    setPrototypeComposerCollapsed(false)
    setDraft('')
    setSelectedImages([])
    setImageError('')
  }

  function approvePrototypeCommand(): void {
    if (!selectedIterationId) return
    approvedPrototypeCommandsRef.current.add(selectedIterationId)
    setPreviewRestartToken((current) => current + 1)
  }

  function openIterationCreation(fixedProductId?: number): void {
    const defaultProduct = fixedProductId
      ? products.find((product) => product.id === fixedProductId)
      : visibleProducts[0] ?? products[0]
    if (!defaultProduct) return
    setIterationCreationProductId(defaultProduct.id)
    setIterationCreationFixed(Boolean(fixedProductId))
    setIterationCreationName(`迭代 ${defaultProduct.iterations.length + 1}`)
    setIterationCreationError('')
    setIterationCreationOpen(true)
  }

  async function confirmIterationCreation(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!desktopBridge || iterationCreationSubmitting) return
    const product = products.find((item) => item.id === iterationCreationProductId)
    const name = iterationCreationName.trim()
    if (!product || !name) {
      setIterationCreationError('请选择产品并填写迭代名称。')
      return
    }

    setIterationCreationSubmitting(true)
    setIterationCreationError('')
    try {
      const result = await desktopBridge.createIteration({ productId: product.backendId, name })
      if (!result.ok || !result.data) {
        setIterationCreationError(result.error ?? '迭代创建失败。')
        return
      }
      const iteration = result.data
      setProducts((current) => current.map((item) => item.id === product.id
        ? {
            ...item,
            updatedAt: '刚刚',
            iterations: [...item.iterations, iteration].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
          }
        : item))
      setVisibleProductIds((current) => current.includes(product.id) ? current : [product.id, ...current])
      setSelectedProductId(product.id)
      setSelectedIterationId(null)
      setWorkspaceView('iterations')
      setIterationCreationOpen(false)
    } catch (error) {
      setIterationCreationError(error instanceof Error ? error.message : '迭代创建失败。')
    } finally {
      setIterationCreationSubmitting(false)
    }
  }

  async function sendMessage(event: FormEvent): Promise<void> {
    event.preventDefault()
    const draftContent = draft.trim()
    const messageImages = selectedImages
    if ((!draftContent && messageImages.length === 0) || !selectedProduct || !selectedIteration || !selectedCli || activeRun) return
    const promptContent = draftContent || '请分析我附加的图片。'
    const visibleContent = draftContent || `已发送 ${messageImages.length} 张图片`

    const productId = selectedProduct.id
    const iterationId = selectedIteration.id
    const channel = conversationTab
    const previousMessages = (messagesByIteration[iterationId] ?? (channel === 'discussion' ? initialMessages : initialPrototypeMessages))
      .filter((item) => (item.channel ?? 'discussion') === channel)
    const message: ChatMessage = {
      id: nextMessageIdRef.current++,
      role: 'user',
      content: visibleContent,
      channel,
      images: messageImages
    }
    setMessagesByIteration((current) => ({
      ...current,
      [iterationId]: [...(current[iterationId] ?? initialMessages), message]
    }))
    setProducts((current) => current.map((product) => (
      product.id === productId ? { ...product, updatedAt: '刚刚' } : product
    )))
    setDraft('')
    setSelectedImages([])
    setImageError('')

    if (!desktopBridge) {
      setMessagesByIteration((current) => ({
        ...current,
        [iterationId]: [...(current[iterationId] ?? []), {
          id: nextMessageIdRef.current++,
          role: 'assistant',
          channel,
          content: '普通浏览器无法调用本地 CLI，请在 Helmline 桌面应用中发送消息。',
          isError: true
        }]
      }))
      return
    }

    const requestId = crypto.randomUUID()
    setActiveRun({
      requestId,
      productId,
      iterationId,
      channel,
      label: `正在启动 ${selectedCli.name}`,
      targetSegments: [],
      displayedSegments: []
    })

    try {
      const result = await desktopBridge.runCliRequest({
        requestId,
        installationId: selectedCli.id,
        accessLevel,
        prompt: createCliPrompt(selectedProduct, selectedIteration, previousMessages, promptContent, channel),
        continuationPrompt: createContinuationPrompt(channel, promptContent),
        iterationId,
        channel,
        userMessage: visibleContent,
        imageTokens: messageImages.map((image) => image.token)
      }, (cliEvent) => {
        setActiveRun((current) => {
          if (!current || current.requestId !== cliEvent.requestId) return current
          const targetSegments = [...current.targetSegments]
          const displayedSegments = [...current.displayedSegments]
          if (cliEvent.type === 'segment' && typeof cliEvent.segmentIndex === 'number' && cliEvent.content) {
            targetSegments[cliEvent.segmentIndex] = cliEvent.content
            displayedSegments[cliEvent.segmentIndex] ??= ''
          }
          return {
            ...current,
            label: cliEvent.label ?? current.label,
            targetSegments,
            displayedSegments
          }
        })
      })
      setActiveRun((current) => {
        if (!current || current.requestId !== requestId) return current
        const resultSegments = result.messages?.length
          ? result.messages
          : result.output
            ? [result.output]
            : []
        const targetSegments = [...current.targetSegments]
        const displayedSegments = [...current.displayedSegments]
        resultSegments.forEach((segment, index) => {
          targetSegments[index] = segment
          displayedSegments[index] ??= ''
        })
        return {
          ...current,
          label: targetSegments.some((segment, index) => displayedSegments[index] !== segment)
            ? '正在呈现回复'
            : '回复已完成',
          targetSegments,
          displayedSegments,
          result
        }
      })
    } catch (error) {
      setActiveRun((current) => current?.requestId === requestId
        ? {
            ...current,
            result: {
              ok: false,
              error: error instanceof Error ? error.message : '调用本地 CLI 时发生未知错误。'
            }
          }
        : current)
    }
  }

  async function cancelActiveRun(): Promise<void> {
    if (!activeRun || !desktopBridge) return
    const requestId = activeRun.requestId
    setActiveRun((current) => current?.requestId === requestId ? { ...current, label: '正在停止生成' } : current)
    await desktopBridge.cancelCliRequest(requestId)
  }

  if (!isWorkspaceOpen) {
    return (
      <>
      <div className="launch-page">
        <header className="launch-header">
          <div className="brand-mark"><span>H</span></div>
          <div className="launch-brand">HELM<span>LINE</span></div>
          <button className="capability-trigger launch" onClick={() => setCapabilityCenterOpen(true)}>
            <Boxes size={16} /> 能力中心
          </button>
          <div className="version">v{desktopBridge?.version ?? '0.1.0'}</div>
        </header>

        <main className="launch-main">
          <section className="launch-intro">
            <div className={`scanner ${scanState}`} aria-hidden="true">
              <div className="scanner-ring ring-one" />
              <div className="scanner-ring ring-two" />
              <div className="scanner-core">
                {scanState === 'scanning' ? <Search size={28} /> : <Terminal size={28} />}
              </div>
            </div>
            <p className="launch-eyebrow">
              {scanState === 'scanning'
                ? '正在发现本地能力'
                : scanState === 'error'
                  ? '请在桌面应用中完成检测'
                  : '本地能力检测完成'}
            </p>
            <h1>选择你的工作端</h1>
            <p className="launch-copy">
              Helmline 会检测本机已安装的编码智能体。选择一个可用端，开始你的产品工作。
            </p>
          </section>

          <section className="cli-list" aria-live="polite">
            {(['codex', 'claude'] as CliKind[]).map((kind) => {
              const meta = providerMeta[kind]
              const detected = installationsByKind[kind]
              return (
                <div className="provider-group" key={kind}>
                  <div className="provider-heading">
                    <div className={`provider-logo ${kind}`}>{meta.monogram}</div>
                    <div>
                      <h2>{meta.name}</h2>
                      <p>{meta.description}</p>
                    </div>
                    <div className={`provider-state ${scanState === 'scanning' ? 'is-scanning' : detected.length ? 'is-ready' : 'is-missing'}`}>
                      {scanState === 'scanning' ? (
                        <><LoaderCircle size={14} /> 检测中</>
                      ) : detected.length ? (
                        <><Check size={14} /> 已发现 {detected.length} 个</>
                      ) : (
                        '未检测到'
                      )}
                    </div>
                  </div>

                  {scanState === 'scanning' ? (
                    <div className="cli-skeleton"><span /><span /><span /></div>
                  ) : detected.length ? (
                    <div className="installation-list">
                      {detected.map((installation) => (
                        <button
                          className={`installation ${selectedCli?.id === installation.id ? 'selected' : ''}`}
                          key={installation.id}
                          onClick={() => setSelectedCli(installation)}
                        >
                          <span className="status-dot" />
                          <span className="installation-info">
                            <strong>{installation.version}</strong>
                            <small title={installation.path}>{installation.path}</small>
                          </span>
                          <span className="installation-action">
                            {selectedCli?.id === installation.id ? <Check size={18} /> : <ChevronRight size={18} />}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="missing-note">未在系统 PATH 和常用安装目录中找到 {meta.name}</div>
                  )}
                </div>
              )
            })}
          </section>

          <div className="launch-actions">
            <button className="rescan-button" onClick={() => void scanCli()} disabled={scanState === 'scanning'}>
              <RefreshCw size={16} /> 重新检测
            </button>
            <button
              className="enter-button"
              disabled={!selectedCli || scanState === 'scanning'}
              onClick={() => setIsWorkspaceOpen(true)}
            >
              进入工作台 <ChevronRight size={18} />
            </button>
          </div>
        </main>
      </div>
      <CapabilityCenter
        open={capabilityCenterOpen}
        onClose={() => setCapabilityCenterOpen(false)}
        installations={installations}
        selectedCli={selectedCli}
      />
      </>
    )
  }

  return (
    <>
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <div className="workspace-brand-row">
          <div className="brand-mark small"><span>H</span></div>
          <div className="workspace-brand">HELM<span>LINE</span></div>
        </div>

        <div className="work-label">我的工作</div>
        <nav className="work-nav">
          <button className="nav-action" onClick={() => void openProductCreation()}>
            <CirclePlus size={19} />
            <span>新增产品</span>
          </button>
          <button className="nav-action" disabled={products.length === 0} onClick={() => openIterationCreation()}>
            <GitBranchPlus size={19} />
            <span>新增迭代</span>
          </button>
          <div className="product-nav-control" ref={productPickerRef}>
            <div className="nav-action active">
              <FolderKanban size={19} />
              <span>我的产品</span>
              <span className="product-count">{visibleProductIds.length}/{products.length}</span>
              <button
                className={productPickerOpen ? 'product-picker-trigger open' : 'product-picker-trigger'}
                type="button"
                aria-label="选择要显示的产品"
                aria-expanded={productPickerOpen}
                onClick={() => setProductPickerOpen((current) => !current)}
              >
                <ChevronDown size={15} />
              </button>
            </div>
            {productPickerOpen && (
              <div className="product-picker-menu">
                <div className="product-picker-heading">
                  <strong>显示产品</strong>
                  <span>可多选</span>
                </div>
                <div className="product-picker-options">
                  {products.length > 0 ? products.map((product) => {
                    const checked = visibleProductIds.includes(product.id)
                    return (
                      <button
                        type="button"
                        className={checked ? 'selected' : ''}
                        key={product.id}
                        disabled={checked && visibleProductIds.length === 1}
                        onClick={() => toggleProductVisibility(product.id)}
                      >
                        <i>{checked && <Check size={11} />}</i>
                        <span>{product.name}</span>
                      </button>
                    )
                  }) : <p>暂无产品</p>}
                </div>
              </div>
            )}
          </div>
        </nav>

        <div className="product-list" ref={productListRef}>
          {visibleProducts.map((product) => (
            <div
              className={`product-item ${selectedProductId === product.id ? 'selected' : ''}`}
              key={product.id}
              onContextMenu={(event) => openProductContextMenu(event, product.id)}
            >
              {editingProductId === product.id && editingProductSource === 'sidebar' ? (
                <div className="product-select editing">
                  <span className="product-icon"><PackagePlus size={16} /></span>
                  <span className="product-info">
                    <input
                      value={editingProductName}
                      maxLength={60}
                      autoFocus
                      aria-label="产品名称"
                      onFocus={(event) => event.currentTarget.select()}
                      onChange={(event) => setEditingProductName(event.target.value)}
                      onBlur={() => {
                        if (cancelRenameRef.current) {
                          cancelRenameRef.current = false
                          return
                        }
                        void commitProductRename(product.id)
                      }}
                      onKeyDown={(event) => {
                        const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
                        if (event.key === 'Enter' && !isComposing) {
                          event.preventDefault()
                          void commitProductRename(product.id)
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          cancelProductRename()
                        }
                      }}
                    />
                    <small>Enter 保存 · Esc 取消</small>
                  </span>
                </div>
              ) : (
                <button
                  className="product-select"
                  type="button"
                  aria-current={selectedProductId === product.id ? 'true' : undefined}
                  onClick={() => selectProduct(product.id)}
                  onDoubleClick={() => beginProductRename(product)}
                >
                  <span className="product-icon"><PackagePlus size={16} /></span>
                  <span className="product-info">
                    <strong>{product.name}</strong>
                    <small>{product.updatedAt}</small>
                  </span>
                </button>
              )}
            </div>
          ))}
        </div>

        <div className="cli-profile">
          <div className={`provider-logo ${selectedCli?.kind} compact`}>
            {selectedCli ? providerMeta[selectedCli.kind].monogram : 'AI'}
          </div>
          <div>
            <strong>{selectedCli?.name}</strong>
            <span><i /> 本地可用</span>
          </div>
          <button title="更换工作端" onClick={() => setIsWorkspaceOpen(false)}><ArrowLeft size={16} /></button>
        </div>
      </aside>

      <main className="chat-workspace">
        <header className="chat-header">
          <div className="chat-header-title">
            {workspaceView === 'chat' && selectedIteration ? (
              <>
                <button className="iteration-back" type="button" onClick={() => {
                  setWorkspaceView('iterations')
                  setSelectedIterationId(null)
                }}>
                  <ArrowLeft size={15} /> 返回迭代
                </button>
                <p className="chat-eyebrow">{selectedProduct?.name}</p>
                <h1>{selectedIteration.name}</h1>
                <p className="chat-product-path" title={selectedIteration.localPath}>{selectedIteration.localPath}</p>
              </>
            ) : selectedProduct && editingProductId === selectedProduct.id && editingProductSource === 'header' ? (
              <input
                className="chat-product-name-input"
                value={editingProductName}
                maxLength={60}
                autoFocus
                aria-label="当前产品名称"
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setEditingProductName(event.target.value)}
                onBlur={() => {
                  if (cancelRenameRef.current) {
                    cancelRenameRef.current = false
                    return
                  }
                  void commitProductRename(selectedProduct.id)
                }}
                onKeyDown={(event) => {
                  const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
                  if (event.key === 'Enter' && !isComposing) {
                    event.preventDefault()
                    void commitProductRename(selectedProduct.id)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    cancelProductRename()
                  }
                }}
              />
            ) : (
              <>
                <p className="chat-eyebrow">当前产品</p>
                <h1 title={selectedProduct ? '双击修改产品名称' : undefined} onDoubleClick={() => selectedProduct && beginProductRename(selectedProduct, 'header')}>
                  {selectedProduct?.name ?? '我的产品'}
                </h1>
                {selectedProduct?.localPath && <p className="chat-product-path" title={selectedProduct.localPath}>{selectedProduct.localPath}</p>}
              </>
            )}
          </div>
          <div className="chat-header-actions">
            <button className="capability-trigger" onClick={() => setCapabilityCenterOpen(true)}>
              <Boxes size={15} /> 能力中心
            </button>
            <div className="agent-chip">
              <Sparkles size={15} />
              <span>{selectedCli?.name}</span>
              <i />
            </div>
          </div>
        </header>

        {workspaceView === 'iterations' ? (
          <section className="iteration-overview" aria-label="产品迭代">
            {selectedProduct ? (
              <div className="iteration-overview-inner">
                <div className="iteration-overview-heading">
                  <div>
                    <p>需求变更记录</p>
                    <h2>产品迭代</h2>
                    <span>每次需求变更对应一个独立工作区，按创建时间由早到晚排列。</span>
                  </div>
                  <button type="button" onClick={() => openIterationCreation(selectedProduct.id)}>
                    <GitBranchPlus size={17} /> 新增迭代
                  </button>
                </div>

                {selectedProduct.iterations.length > 0 ? (
                  <div className="iteration-timeline">
                    {selectedProduct.iterations.map((iteration, index) => (
                      <button className="iteration-card" type="button" key={iteration.id} onClick={() => enterIteration(iteration)}>
                        <span className="iteration-index">{String(index + 1).padStart(2, '0')}</span>
                        <span className="iteration-card-main">
                          <strong>{iteration.name}</strong>
                          <small><FolderOpen size={13} /> {iteration.localPath}</small>
                        </span>
                        <span className="iteration-card-meta">
                          <time>{formatCreatedAt(iteration.createdAt)}</time>
                          <em>{iteration.feishuFolder ? '本地 + 飞书' : '本地文档'}</em>
                        </span>
                        <ChevronRight size={18} />
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="iteration-empty">
                    <span><GitBranchPlus size={27} /></span>
                    <h3>从第一个迭代开始</h3>
                    <p>创建迭代后，Helmline 才会建立该迭代的 documents、prototypes 以及可选的飞书目录。</p>
                    <button type="button" onClick={() => openIterationCreation(selectedProduct.id)}>
                      <CirclePlus size={16} /> 新增迭代
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="iteration-empty product-empty">
                <span><FolderKanban size={29} /></span>
                <h3>还没有产品工作区</h3>
                <p>先创建产品，再以迭代方式组织需求变更、文档和产品原型。</p>
                <button type="button" onClick={() => void openProductCreation()}>
                  <CirclePlus size={16} /> 新增产品
                </button>
              </div>
            )}
          </section>
        ) : (
          <>
        <section className="iteration-chat-surface">
          <nav className="iteration-chat-tabs" aria-label="迭代工作区视图">
            <button
              type="button"
              className={conversationTab === 'discussion' ? 'active' : ''}
              onClick={() => setConversationTab('discussion')}
            >
              <MessageSquareText size={15} />
              <span>方案讨论</span>
              <small>产品经理模式</small>
            </button>
            <button
              type="button"
              className={conversationTab === 'prototype' ? 'active' : ''}
              onClick={() => setConversationTab('prototype')}
            >
              <Eye size={15} />
              <span>原型预览</span>
              <small>修改后自动刷新</small>
            </button>
          </nav>

          {conversationTab === 'discussion' ? (
        <section className="conversation" aria-label="方案讨论对话内容">
          <div className="conversation-inner">
            <div className="day-divider"><span>今天</span></div>
            {messages.map((message) => (
              <article className={`message ${message.role} ${message.isError ? 'error' : ''}`} key={message.id}>
                <div className="avatar">
                  {message.role === 'assistant' ? <Bot size={18} /> : <UserRound size={18} />}
                </div>
                <div className="message-body">
                  <div className="message-author">
                    {message.role === 'assistant' ? selectedCli?.name : '你'}
                    {message.channel === 'prototype' && <span className="message-channel">原型修改</span>}
                  </div>
                  {message.images && message.images.length > 0 && (
                    <div className="message-image-grid">
                      {message.images.map((image) => (
                        <button
                          className="message-image-card"
                          type="button"
                          key={image.token}
                          title={`查看 ${image.name}`}
                          onClick={() => setPreviewImage(image)}
                        >
                          <img src={image.previewUrl} alt={image.name} />
                        </button>
                      ))}
                    </div>
                  )}
                  <p>{message.content}</p>
                </div>
              </article>
            ))}
            {activeRun?.productId === selectedProduct?.id && activeRun.iterationId === selectedIteration?.id && (
              <article className="message assistant pending" aria-live="polite">
                <div className="avatar active"><Bot size={18} /></div>
                <div className="message-body">
                  <div className="message-author">
                    {selectedCli?.name}
                    {activeRun.channel === 'prototype' && <span className="message-channel active">原型修改中</span>}
                  </div>
                  {activeRun.displayedSegments.map((segment, index) => segment ? (
                    <p
                      className={`streaming-response ${activeRun.result?.ok && index === activeRun.targetSegments.length - 1 ? 'final' : 'intermediate'}`}
                      key={`${activeRun.requestId}-${index}`}
                    >
                      {segment}
                      {segment !== activeRun.targetSegments[index] && <span className="streaming-cursor" />}
                    </p>
                  ) : null)}
                  {activeRun.displayedSegments.some(Boolean) ? (
                    <div className="streaming-status">
                      <LoaderCircle size={13} />
                      <span>{activeRun.label}</span>
                      <small>{elapsedSeconds > 0 ? `已用时 ${elapsedSeconds} 秒` : '正在处理'}</small>
                    </div>
                  ) : (
                    <div className="thinking-card">
                      <div className="thinking-orbit"><span /><span /><span /></div>
                      <div className="thinking-copy">
                        <strong>{activeRun.label}</strong>
                        <span>{elapsedSeconds > 0 ? `已用时 ${elapsedSeconds} 秒` : '正在建立本地会话'}</span>
                      </div>
                      <div className="thinking-wave"><i /><i /><i /><i /></div>
                    </div>
                  )}
                </div>
              </article>
            )}
            <div ref={messageEndRef} />
          </div>
        </section>
          ) : (
            <section className="prototype-preview-shell" aria-label="原型预览">
              <div className="prototype-preview-toolbar">
                <div>
                  <span className={`preview-state-dot ${previewState}`} />
                  <strong>{previewState === 'ready' ? '沙箱预览运行中' : previewState === 'starting' ? '正在启动沙箱预览' : previewState === 'approval' ? '等待启动确认' : previewState === 'error' ? '原型预览启动失败' : '原型预览'}</strong>
                  {previewUrl && <small>{previewUrl}</small>}
                </div>
                <div>
                  <button type="button" disabled={previewState !== 'ready'} onClick={() => void desktopBridge?.refreshPrototypePreview()}>
                    <RefreshCw size={14} /> 刷新
                  </button>
                  <button type="button" disabled={previewState !== 'ready'} onClick={() => void desktopBridge?.openPrototypePreviewExternally()}>
                    <ExternalLink size={14} /> 浏览器打开
                  </button>
                </div>
              </div>
              <div className="prototype-preview-notices">
                {activeRun && activeRun.iterationId === selectedIteration?.id && activeRun.channel === 'prototype' && (
                  <div className="prototype-run-status">
                    <LoaderCircle className="composer-loader" size={14} />
                    <span>{activeRun.label}</span>
                    <small>{elapsedSeconds > 0 ? `已用时 ${elapsedSeconds} 秒` : '正在修改原型'}</small>
                  </div>
                )}
                {(previewState === 'error' || previewState === 'approval') && <div className={`prototype-preview-error ${previewState}`}>{previewError}</div>}
              </div>
              <div className="prototype-preview-host" ref={previewHostRef}>
                {previewState !== 'ready' && (
                  <div className="prototype-preview-placeholder">
                    {previewState === 'approval' ? <ShieldAlert size={24} /> : <LoaderCircle className={previewState === 'starting' ? 'spin' : ''} size={24} />}
                    <span>{previewState === 'starting' ? '正在建立隔离的 Chromium 预览环境…' : previewState === 'approval' ? '这个原型需要启动本地 Vite 开发服务' : previewError || '准备原型预览'}</span>
                    {previewState === 'approval' && (
                      <>
                        <code>{previewCommand}</code>
                        <button type="button" onClick={approvePrototypeCommand}>确认并启动</button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}
        </section>

        {conversationTab === 'prototype' && prototypeComposerCollapsed ? (
          <footer className="prototype-composer-collapsed">
            <div><Eye size={15} /><span>原型预览模式</span><small>展开输入框以继续修改原型</small></div>
            <button type="button" onClick={() => setPrototypeComposerCollapsed(false)}><PanelBottomOpen size={15} /> 展开对话框</button>
          </footer>
        ) : (
        <footer className={`composer-area ${conversationTab === 'prototype' ? 'prototype-mode' : ''}`}>
          <form
            className={`composer${isDraggingImages ? ' is-dragging-images' : ''}`}
            onSubmit={sendMessage}
            onDragEnter={handleImageDragEnter}
            onDragOver={handleImageDragOver}
            onDragLeave={handleImageDragLeave}
            onDrop={(event) => void handleImageDrop(event)}
          >
            {conversationTab === 'prototype' && (
              <button className="prototype-composer-collapse" type="button" onClick={() => setPrototypeComposerCollapsed(true)}>
                <PanelBottomClose size={14} /> 收起对话框
              </button>
            )}
            {isDraggingImages && (
              <div className="image-drop-overlay" aria-hidden="true">
                <ImagePlus size={23} />
                <strong>松开以添加图片</strong>
                <span>支持 PNG、JPEG、WebP、GIF</span>
              </div>
            )}
            {selectedImages.length > 0 && (
              <div className="attachment-strip" aria-label="待发送图片">
                {selectedImages.map((image) => (
                  <div className="attachment-preview" key={image.token} title={image.name}>
                    <img src={image.previewUrl} alt={image.name} />
                    <button type="button" onClick={() => removeImage(image.token)} aria-label={`移除 ${image.name}`}>
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <textarea
              aria-label="输入消息"
              placeholder={conversationTab === 'prototype'
                ? '描述希望修改的页面、流程或交互，完成后原型会自动刷新…'
                : `给 ${selectedCli?.name ?? '智能体'} 发送产品需求…`}
              value={draft}
              disabled={Boolean(activeRun)}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                const isComposing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
                if (event.key === 'Enter' && !event.shiftKey && !isComposing) {
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }
              }}
            />
            {imageError && <div className="attachment-error">{imageError}</div>}
            <div className="composer-toolbar">
              <div className="composer-context">
                <button
                  className="attach-image-button"
                  type="button"
                  disabled={Boolean(activeRun) || selectedImages.length >= imagePolicy.maxCount}
                  onClick={() => void chooseImages()}
                  title={`添加图片，最多 ${imagePolicy.maxCount} 张`}
                >
                  <ImagePlus size={15} />
                  <span>图片</span>
                  <small>{selectedImages.length}/{imagePolicy.maxCount}</small>
                </button>
                <div className="composer-hint">
                  {activeRun ? <LoaderCircle className="composer-loader" size={15} /> : <MessageSquareText size={15} />}
                  <span>{activeRun ? activeRun.label : `使用本地 ${selectedCli?.name}`}</span>
                </div>
                <div className="conversation-role" title="当前以产品经理角色讨论本次产品迭代">
                  <UserRound size={14} />
                  <span>产品经理</span>
                </div>
                <label className="access-control" title="允许智能体读取、修改本机文件并执行命令，操作不会请求批准">
                  <ShieldAlert size={14} />
                  <select
                    aria-label="访问权限等级"
                    value={accessLevel}
                    disabled={Boolean(activeRun)}
                    onChange={(event) => setAccessLevel(event.target.value as AccessLevel)}
                  >
                    <option value="danger-full-access">完全访问</option>
                  </select>
                </label>
              </div>
              <div className="send-row">
                {activeRun ? (
                  <button className="stop-button" type="button" onClick={() => void cancelActiveRun()} aria-label="停止生成"><Square size={13} fill="currentColor" /></button>
                ) : (
                  <>
                    <span><CornerDownLeft size={14} /> Enter 发送</span>
                    <button type="submit" disabled={!draft.trim() && selectedImages.length === 0} aria-label="发送消息"><Send size={17} /></button>
                  </>
                )}
              </div>
            </div>
          </form>
          <p className="workspace-footnote">Helmline 可能会生成不准确的信息，请检查重要内容。</p>
        </footer>
        )}
          </>
        )}
      </main>
    </div>
    <CapabilityCenter
      open={capabilityCenterOpen}
      onClose={() => setCapabilityCenterOpen(false)}
      installations={installations}
      selectedCli={selectedCli}
    />
    {productContextMenu && contextMenuProduct && (
      <div
        className="product-context-menu"
        ref={productContextMenuRef}
        style={{ left: productContextMenu.x, top: productContextMenu.y }}
      >
        <button
          type="button"
          disabled={activeRun?.productId === contextMenuProduct.id}
          onClick={() => deleteProduct(contextMenuProduct)}
        >
          {activeRun?.productId === contextMenuProduct.id ? '对话进行中，无法删除' : '删除'}
        </button>
      </div>
    )}
    {productCreationOpen && (
      <div
        className="product-create-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-create-title"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !productCreationSubmitting) setProductCreationOpen(false)
        }}
      >
        <form className="product-create-panel" onSubmit={confirmProductCreation}>
          <header className="product-create-header">
            <span><FolderKanban size={18} /></span>
            <div>
              <small>新增产品</small>
              <h2 id="product-create-title">创建产品工作区</h2>
            </div>
            <button type="button" aria-label="关闭" disabled={productCreationSubmitting} onClick={() => setProductCreationOpen(false)}>
              <X size={17} />
            </button>
          </header>

          <div className="product-create-body">
            <label className="product-create-field">
              <span>产品名称</span>
              <input
                value={productCreationName}
                maxLength={60}
                autoFocus
                disabled={productCreationSubmitting}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setProductCreationName(event.target.value)}
                placeholder="输入产品名称"
              />
            </label>

            <fieldset className="storage-mode-picker" disabled={productCreationLoading || productCreationSubmitting}>
              <legend>最终产品文档存储方式</legend>
              <div>
                <button
                  type="button"
                  className={productStorageMode === 'feishu' ? 'selected' : ''}
                  disabled={!productCreationDefaults?.feishuCliInstalled}
                  onClick={() => setProductStorageMode('feishu')}
                >
                  <span className="storage-icon feishu"><Cloud size={18} /></span>
                  <span>
                    <strong>飞书文档</strong>
                    <small>{productCreationDefaults?.feishuCliInstalled ? '在我的空间创建同名文件夹' : '未检测到飞书 CLI，暂不可用'}</small>
                  </span>
                  <i>{productStorageMode === 'feishu' && <Check size={12} />}</i>
                </button>
                <button
                  type="button"
                  className={productStorageMode === 'local' ? 'selected' : ''}
                  onClick={() => setProductStorageMode('local')}
                >
                  <span className="storage-icon local"><HardDrive size={18} /></span>
                  <span>
                    <strong>本地文档</strong>
                    <small>最终文档保存在项目 documents 目录</small>
                  </span>
                  <i>{productStorageMode === 'local' && <Check size={12} />}</i>
                </button>
              </div>
            </fieldset>

            <div className="product-create-field">
              <span>本地工作目录</span>
              <div className="directory-picker">
                <FolderOpen size={15} />
                <code>{productCreationParent || (productCreationLoading ? '正在读取默认目录…' : '尚未选择')}</code>
                <button type="button" disabled={productCreationLoading || productCreationSubmitting} onClick={() => void chooseProductParent()}>更改</button>
              </div>
              <p>确认后创建产品根工作区。你也可以将迭代中的文档或原型目录链接到已有目录。</p>
            </div>

            <div className="product-path-preview">
              <div>
                <FolderOpen size={14} />
                <span>产品工作区</span>
                <code>{productCreationWorkspacePath || '—'}</code>
                <em>新建</em>
              </div>
              <div className={productCreationDocumentsDirectory ? 'associated' : ''}>
                <FileText size={14} />
                <span>本地文档</span>
                <code title={productCreationDocumentsPath}>{productCreationDocumentsPath || '—'}</code>
                <span className="path-row-actions">
                  {productCreationDocumentsDirectory && <button type="button" disabled={productCreationSubmitting} onClick={() => setProductCreationDocumentsDirectory('')}>使用默认</button>}
                  <button type="button" disabled={productCreationSubmitting} onClick={() => void chooseProductContentDirectory('documents')}>关联已有目录</button>
                </span>
              </div>
              <div className={productCreationPrototypeDirectory ? 'associated' : ''}>
                <Code2 size={14} />
                <span>产品原型</span>
                <code title={productCreationPrototypePath}>{productCreationPrototypePath || '—'}</code>
                <span className="path-row-actions">
                  {productCreationPrototypeDirectory && <button type="button" disabled={productCreationSubmitting} onClick={() => setProductCreationPrototypeDirectory('')}>使用默认</button>}
                  <button type="button" disabled={productCreationSubmitting} onClick={() => void chooseProductContentDirectory('prototype')}>关联已有目录</button>
                </span>
              </div>
              {productStorageMode === 'feishu' && <div><Cloud size={14} /><span>飞书文档</span><code>我的空间/{productCreationName.trim() || '产品名称'}/迭代名称</code></div>}
            </div>

            {productCreationError && <div className="product-create-error">{productCreationError}</div>}
          </div>

          <footer className="product-create-footer">
            <span>只有确认创建后才会写入本地或飞书目录。</span>
            <div>
              <button type="button" className="cancel" disabled={productCreationSubmitting} onClick={() => setProductCreationOpen(false)}>取消</button>
              <button type="submit" className="confirm" disabled={productCreationLoading || productCreationSubmitting || !productCreationName.trim() || !productCreationParent}>
                {productCreationSubmitting ? <><LoaderCircle size={14} className="spin" /> 正在创建</> : '确认创建'}
              </button>
            </div>
          </footer>
        </form>
      </div>
    )}
    {iterationCreationOpen && (
      <div
        className="product-create-overlay"
        role="dialog"
        aria-modal="true"
        aria-labelledby="iteration-create-title"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget && !iterationCreationSubmitting) setIterationCreationOpen(false)
        }}
      >
        <form className="product-create-panel iteration-create-panel" onSubmit={confirmIterationCreation}>
          <header className="product-create-header">
            <span><GitBranchPlus size={18} /></span>
            <div>
              <small>需求变更</small>
              <h2 id="iteration-create-title">新增迭代</h2>
            </div>
            <button type="button" aria-label="关闭" disabled={iterationCreationSubmitting} onClick={() => setIterationCreationOpen(false)}>
              <X size={17} />
            </button>
          </header>

          <div className="product-create-body iteration-create-body">
            <label className="product-create-field">
              <span>产品名称</span>
              {iterationCreationFixed ? (
                <div className="iteration-fixed-product">
                  <FolderKanban size={16} />
                  <strong>{products.find((product) => product.id === iterationCreationProductId)?.name}</strong>
                  <small>当前产品</small>
                </div>
              ) : (
                <select
                  value={iterationCreationProductId}
                  disabled={iterationCreationSubmitting}
                  onChange={(event) => {
                    const productId = Number(event.target.value)
                    const product = products.find((item) => item.id === productId)
                    setIterationCreationProductId(productId)
                    setIterationCreationName(`迭代 ${(product?.iterations.length ?? 0) + 1}`)
                  }}
                >
                  {products.map((product) => <option value={product.id} key={product.id}>{product.name}</option>)}
                </select>
              )}
            </label>

            <label className="product-create-field">
              <span>迭代名称</span>
              <input
                value={iterationCreationName}
                maxLength={80}
                autoFocus
                disabled={iterationCreationSubmitting}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setIterationCreationName(event.target.value)}
                placeholder="例如：首版需求梳理"
              />
            </label>

            {(() => {
              const product = products.find((item) => item.id === iterationCreationProductId)
              const iterationName = iterationCreationName.trim() || '迭代名称'
              if (!product) return null
              return (
                <div className="iteration-create-preview">
                  <div><FolderOpen size={14} /><span>迭代工作区</span><code>{product.localPath}{pathSeparator}{iterationName}</code></div>
                  <div><FileText size={14} /><span>本地文档</span><code>{product.documentsDirectory ? `链接 → ${product.documentsDirectory}` : `documents${pathSeparator}`}</code></div>
                  <div><Code2 size={14} /><span>产品原型</span><code>{product.prototypeDirectory ? `链接 → ${product.prototypeDirectory}` : `prototypes${pathSeparator}`}</code></div>
                  {product.storageMode === 'feishu' && <div><Cloud size={14} /><span>飞书文档</span><code>{product.feishuFolder?.displayPath ?? product.name}/{iterationName}</code></div>}
                </div>
              )
            })()}

            {iterationCreationError && <div className="product-create-error">{iterationCreationError}</div>}
          </div>

          <footer className="product-create-footer">
            <span>确认后才会创建本地目录{products.find((product) => product.id === iterationCreationProductId)?.storageMode === 'feishu' ? '和飞书迭代文件夹' : ''}。</span>
            <div>
              <button type="button" className="cancel" disabled={iterationCreationSubmitting} onClick={() => setIterationCreationOpen(false)}>取消</button>
              <button type="submit" className="confirm" disabled={iterationCreationSubmitting || !iterationCreationName.trim()}>
                {iterationCreationSubmitting ? <><LoaderCircle size={14} className="spin" /> 正在创建</> : '确认创建'}
              </button>
            </div>
          </footer>
        </form>
      </div>
    )}
    {previewImage && (
      <div className="image-lightbox" role="dialog" aria-modal="true" aria-label={`预览 ${previewImage.name}`} onClick={() => setPreviewImage(null)}>
        <button className="image-lightbox-close" type="button" onClick={() => setPreviewImage(null)} aria-label="关闭图片预览">
          <X size={19} />
        </button>
        <div className="image-lightbox-content" onClick={(event) => event.stopPropagation()}>
          <img src={previewImage.previewUrl} alt={previewImage.name} />
          <span>{previewImage.name}</span>
        </div>
      </div>
    )}
    </>
  )
}
