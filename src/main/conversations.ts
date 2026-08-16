import { app, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { CliKind } from './index-types'

export type ConversationChannel = 'discussion' | 'prototype'

export interface ConversationImageInput {
  sourcePath: string
  name: string
  mimeType: string
  size: number
}

export interface ConversationImageRecord {
  id: string
  name: string
  mimeType: string
  size: number
  path: string
}

export interface ConversationMessageRecord {
  id: string
  role: 'user' | 'assistant'
  content: string
  channel: ConversationChannel
  createdAt: string
  engineKind?: CliKind
  isError?: boolean
  images?: ConversationImageRecord[]
}

export interface ConversationMessageView extends Omit<ConversationMessageRecord, 'images'> {
  images?: Array<Omit<ConversationImageRecord, 'path'> & { previewUrl: string }>
}

interface EngineSessionRecord {
  installationId: string
  kind: CliKind
  sessionId: string
  updatedAt: string
}

interface ConversationFile {
  version: 1
  iterationId: string
  messages: ConversationMessageRecord[]
  sessions: Record<string, EngineSessionRecord>
}

const conversationQueues = new Map<string, Promise<unknown>>()

function validIterationId(iterationId: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(iterationId)
}

function conversationRoot(iterationId: string): string {
  return join(app.getPath('userData'), 'kernel', 'conversations', iterationId)
}

function conversationFilePath(iterationId: string): string {
  return join(conversationRoot(iterationId), 'conversation.json')
}

function emptyConversation(iterationId: string): ConversationFile {
  return { version: 1, iterationId, messages: [], sessions: {} }
}

async function readConversation(iterationId: string): Promise<ConversationFile> {
  try {
    const parsed = JSON.parse(await readFile(conversationFilePath(iterationId), 'utf8')) as Partial<ConversationFile>
    return {
      version: 1,
      iterationId,
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
      sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {}
    }
  } catch {
    return emptyConversation(iterationId)
  }
}

async function writeConversation(conversation: ConversationFile): Promise<void> {
  const root = conversationRoot(conversation.iterationId)
  await mkdir(root, { recursive: true })
  const temporaryPath = join(root, `conversation.${process.pid}.${randomUUID()}.tmp`)
  await writeFile(temporaryPath, `${JSON.stringify(conversation, null, 2)}\n`, 'utf8')
  await rename(temporaryPath, conversationFilePath(conversation.iterationId))
}

function serializeConversation<T>(iterationId: string, operation: () => Promise<T>): Promise<T> {
  const previous = conversationQueues.get(iterationId) ?? Promise.resolve()
  const task = previous.then(operation, operation)
  conversationQueues.set(iterationId, task.then(() => undefined, () => undefined))
  return task
}

export async function appendConversationMessage(request: {
  iterationId: string
  role: 'user' | 'assistant'
  content: string
  channel: ConversationChannel
  engineKind?: CliKind
  isError?: boolean
  images?: ConversationImageInput[]
}): Promise<ConversationMessageRecord | null> {
  if (!validIterationId(request.iterationId) || !request.content.trim()) return null
  return serializeConversation(request.iterationId, async () => {
    const root = conversationRoot(request.iterationId)
    const storedImages: ConversationImageRecord[] = []
    for (const image of request.images ?? []) {
      const id = randomUUID()
      const extension = extname(image.name).toLowerCase().slice(0, 10)
      const targetPath = join(root, 'attachments', `${id}${extension}`)
      await mkdir(join(root, 'attachments'), { recursive: true })
      await copyFile(image.sourcePath, targetPath)
      storedImages.push({ id, name: image.name, mimeType: image.mimeType, size: image.size, path: targetPath })
    }
    const message: ConversationMessageRecord = {
      id: randomUUID(),
      role: request.role,
      content: request.content.trim(),
      channel: request.channel,
      createdAt: new Date().toISOString(),
      engineKind: request.engineKind,
      isError: request.isError || undefined,
      images: storedImages.length > 0 ? storedImages : undefined
    }
    const conversation = await readConversation(request.iterationId)
    conversation.messages.push(message)
    await writeConversation(conversation)
    return message
  })
}

export async function getEngineSession(iterationId: string, installationId: string): Promise<EngineSessionRecord | undefined> {
  if (!validIterationId(iterationId)) return undefined
  await conversationQueues.get(iterationId)
  return (await readConversation(iterationId)).sessions[installationId]
}

export async function setEngineSession(request: {
  iterationId: string
  installationId: string
  kind: CliKind
  sessionId: string
}): Promise<void> {
  if (!validIterationId(request.iterationId) || !request.sessionId) return
  await serializeConversation(request.iterationId, async () => {
    const conversation = await readConversation(request.iterationId)
    conversation.sessions[request.installationId] = {
      installationId: request.installationId,
      kind: request.kind,
      sessionId: request.sessionId,
      updatedAt: new Date().toISOString()
    }
    await writeConversation(conversation)
  })
}

export async function clearEngineSession(iterationId: string, installationId: string): Promise<void> {
  if (!validIterationId(iterationId)) return
  await serializeConversation(iterationId, async () => {
    const conversation = await readConversation(iterationId)
    delete conversation.sessions[installationId]
    await writeConversation(conversation)
  })
}

async function listConversationMessages(iterationId: string): Promise<ConversationMessageView[]> {
  if (!validIterationId(iterationId)) return []
  await conversationQueues.get(iterationId)
  const conversation = await readConversation(iterationId)
  return Promise.all(conversation.messages.map(async (message) => ({
    ...message,
    images: message.images ? await Promise.all(message.images.map(async ({ path, ...image }) => ({
      ...image,
      previewUrl: `data:${image.mimeType};base64,${(await readFile(path)).toString('base64')}`
    }))) : undefined
  })))
}

export function registerConversationIpcHandlers(): void {
  ipcMain.handle('conversation:list', (_event, request: { iterationId?: string }) => (
    typeof request?.iterationId === 'string' ? listConversationMessages(request.iterationId) : []
  ))
}
