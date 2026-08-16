/// <reference types="vite/client" />

type CliKind = 'codex' | 'claude'

interface CliInstallation {
  id: string
  kind: CliKind
  name: string
  path: string
  version: string
}

interface CliRunEvent {
  requestId: string
  type: 'status' | 'segment'
  status?: 'starting' | 'connected' | 'thinking' | 'working' | 'responding' | 'finishing'
  label?: string
  content?: string
  segmentIndex?: number
}

interface CliRunResult {
  ok: boolean
  output?: string
  messages?: string[]
  error?: string
  cancelled?: boolean
  sessionId?: string
}

type ConversationChannel = 'discussion' | 'prototype'

interface ConversationMessageView {
  id: string
  role: 'user' | 'assistant'
  content: string
  channel: ConversationChannel
  createdAt: string
  engineKind?: CliKind
  isError?: boolean
  images?: Array<{
    id: string
    name: string
    mimeType: string
    size: number
    previewUrl: string
  }>
}

interface PrototypePreviewResult {
  ok: boolean
  url?: string
  root?: string
  hasIndex?: boolean
  requiresCommandApproval?: boolean
  command?: string
  error?: string
}

interface ImageAttachmentPolicy {
  maxCount: number
  maxPerImageBytes: number
  maxTotalBytes: number
  supportedMimeTypes: string[]
}

interface ChatImageAttachment {
  token: string
  name: string
  mimeType: string
  size: number
  previewUrl: string
}

interface ChatImageSelectionResult {
  attachments: ChatImageAttachment[]
  error?: string
}

type SkillTarget = 'codex' | 'claude'
type SkillLinkState = 'linked' | 'installed' | 'disabled' | 'different'

interface SkillCapability {
  id: string
  name: string
  description: string
  version?: string
  sourcePath: string
  sourceLabel: string
  sourceUrl?: string
  codexState: SkillLinkState
  claudeState: SkillLinkState
  codexVersion?: string
  claudeVersion?: string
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

interface CapabilityActionResult {
  ok: boolean
  cancelled?: boolean
  error?: string
  output?: string
}

type ProductStorageMode = 'local' | 'feishu'

interface ProductCreationDefaults {
  localParentDirectory: string
  feishuCliInstalled: boolean
  feishuCliPath?: string
}

interface FeishuFolderRecord {
  token: string
  url?: string
  displayPath: string
}

interface ProductIterationRecord {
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

interface CreatedProductRecord {
  id: string
  name: string
  storageMode: ProductStorageMode
  localPath: string
  manifestPath: string
  contextFilePath: string
  documentsDirectory?: string
  prototypeDirectory?: string
  feishuFolder?: FeishuFolderRecord
  iterations: ProductIterationRecord[]
  createdAt: string
}

interface ProductActionResult<T = undefined> {
  ok: boolean
  data?: T
  error?: string
}

interface Window {
  helmline?: {
    platform: string
    version: string
    detectCliInstallations: () => Promise<CliInstallation[]>
    runCliRequest: (
      request: {
        requestId: string
        installationId: string
        accessLevel: 'danger-full-access'
        prompt: string
        continuationPrompt: string
        iterationId: string
        channel: ConversationChannel
        userMessage: string
        imageTokens?: string[]
      },
      onEvent: (event: CliRunEvent) => void
    ) => Promise<CliRunResult>
    cancelCliRequest: (requestId: string) => Promise<boolean>
    getImageAttachmentPolicy: () => Promise<ImageAttachmentPolicy>
    selectChatImages: (existingTokens: string[]) => Promise<ChatImageSelectionResult>
    addDroppedChatImages: (files: File[], existingTokens: string[]) => Promise<ChatImageSelectionResult>
    getCapabilitySnapshot: () => Promise<CapabilitySnapshot>
    setSkillEnabled: (request: { skillId: string; target: SkillTarget; enabled: boolean }) => Promise<CapabilityActionResult>
    getProductCreationDefaults: () => Promise<ProductCreationDefaults>
    chooseProductParentDirectory: () => Promise<string | null>
    chooseProductContentDirectory: (kind: 'documents' | 'prototype') => Promise<string | null>
    listProducts: () => Promise<CreatedProductRecord[]>
    createProduct: (request: {
      name: string
      parentDirectory: string
      storageMode: ProductStorageMode
      documentsDirectory?: string
      prototypeDirectory?: string
    }) => Promise<ProductActionResult<CreatedProductRecord>>
    createIteration: (request: { productId: string; name: string }) => Promise<ProductActionResult<ProductIterationRecord>>
    renameProduct: (request: { productId: string; name: string }) => Promise<ProductActionResult<CreatedProductRecord>>
    removeProduct: (productId: string) => Promise<ProductActionResult>
    listConversationMessages: (iterationId: string) => Promise<ConversationMessageView[]>
    startPrototypePreview: (iterationId: string, allowProjectCommand?: boolean) => Promise<PrototypePreviewResult>
    setPrototypePreviewBounds: (bounds: { x: number; y: number; width: number; height: number }) => Promise<boolean>
    setPrototypePreviewVisible: (visible: boolean) => Promise<boolean>
    refreshPrototypePreview: () => Promise<boolean>
    openPrototypePreviewExternally: () => Promise<boolean>
    stopPrototypePreview: () => Promise<boolean>
  }
}
