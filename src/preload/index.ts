import { contextBridge, ipcRenderer, webUtils } from 'electron'

contextBridge.exposeInMainWorld('helmline', {
  platform: process.platform,
  version: '0.1.0',
  detectCliInstallations: () => ipcRenderer.invoke('cli:detect'),
  runCliRequest: (
    request: {
      requestId: string
      installationId: string
      accessLevel: 'danger-full-access'
      prompt: string
      continuationPrompt: string
      iterationId: string
      channel: 'discussion' | 'prototype'
      userMessage: string
      imageTokens?: string[]
    },
    onEvent: (event: unknown) => void
  ) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown): void => {
      const message = payload as { requestId?: string }
      if (message.requestId === request.requestId) onEvent(payload)
    }
    ipcRenderer.on('cli:run:event', listener)
    return ipcRenderer.invoke('cli:run', request).finally(() => {
      ipcRenderer.removeListener('cli:run:event', listener)
    })
  },
  cancelCliRequest: (requestId: string) => ipcRenderer.invoke('cli:cancel', requestId),
  getImageAttachmentPolicy: () => ipcRenderer.invoke('chat:images:policy'),
  selectChatImages: (existingTokens: string[]) => ipcRenderer.invoke('chat:images:select', { existingTokens }),
  addDroppedChatImages: (files: File[], existingTokens: string[]) => {
    const filePaths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)
    if (filePaths.length === 0) {
      return Promise.resolve({ attachments: [], error: '无法读取拖入的文件。' })
    }
    return ipcRenderer.invoke('chat:images:drop', { filePaths, existingTokens })
  },
  getCapabilitySnapshot: () => ipcRenderer.invoke('capability:snapshot'),
  setSkillEnabled: (request: { skillId: string; target: 'codex' | 'claude'; enabled: boolean }) =>
    ipcRenderer.invoke('capability:skill:toggle', request),
  getProductCreationDefaults: () => ipcRenderer.invoke('product:create:defaults'),
  chooseProductParentDirectory: () => ipcRenderer.invoke('product:create:choose-directory'),
  chooseProductContentDirectory: (kind: 'documents' | 'prototype') =>
    ipcRenderer.invoke('product:create:choose-content-directory', { kind }),
  listProducts: () => ipcRenderer.invoke('product:list'),
  createProduct: (request: {
    name: string
    parentDirectory: string
    storageMode: 'local' | 'feishu'
    documentsDirectory?: string
    prototypeDirectory?: string
  }) =>
    ipcRenderer.invoke('product:create', request),
  createIteration: (request: { productId: string; name: string }) => ipcRenderer.invoke('iteration:create', request),
  renameProduct: (request: { productId: string; name: string }) => ipcRenderer.invoke('product:rename', request),
  removeProduct: (productId: string) => ipcRenderer.invoke('product:remove', { productId }),
  listConversationMessages: (iterationId: string) => ipcRenderer.invoke('conversation:list', { iterationId }),
  startPrototypePreview: (iterationId: string, allowProjectCommand = false) =>
    ipcRenderer.invoke('prototype-preview:start', { iterationId, allowProjectCommand }),
  setPrototypePreviewBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
    ipcRenderer.invoke('prototype-preview:set-bounds', bounds),
  setPrototypePreviewVisible: (visible: boolean) => ipcRenderer.invoke('prototype-preview:set-visible', visible),
  refreshPrototypePreview: () => ipcRenderer.invoke('prototype-preview:refresh'),
  openPrototypePreviewExternally: () => ipcRenderer.invoke('prototype-preview:open-external'),
  stopPrototypePreview: () => ipcRenderer.invoke('prototype-preview:stop')
})
