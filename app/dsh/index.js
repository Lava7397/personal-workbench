import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const ROUTE = '/workbench'

/** Host half: mount the workbench HTTP handler on DSH's own web server. */
export const name = 'personal-workbench'
export const inject = ['webServer', 'tools']

export function apply(ctx) {
  const vaultRoot = process.env.WB_VAULT
    ? path.resolve(process.env.WB_VAULT)
    : path.resolve(here, '..', '..')

  const { createHandler } = require('../handler.js')
  const vault = require('../vault.js')
  const handler = createHandler({ root: vaultRoot, prefix: ROUTE })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler,
  }), 'personal-workbench: /workbench route')

  ctx.effect(() => ctx.tools.register({
    name: 'workbench_capture',
    description:
      'Record one item in the user\'s personal workbench. '
      + 'The content is stored verbatim; keep the user\'s wording. '
      + 'Only content is required; title, tags, and target are optional. '
      + 'Files cannot be attached here; use the /workbench panel.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['content'],
      properties: {
        content: {
          type: 'string',
          description: 'The note body. Required.',
        },
        title: {
          type: 'string',
          description: 'Optional title; omit to derive one from the content.',
        },
        tags: {
          type: 'string',
          description: 'Optional comma-separated tags.',
        },
        target: {
          type: 'string',
          enum: ['inbox', 'card'],
          description: 'inbox (default) for a quick entry, card for a card under 10-卡片/.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'id', 'message'],
        properties: {
          path: { type: 'string' },
          id: { type: 'string' },
          message: { type: 'string' },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: value.message }]
      },
    },
    async execute(args) {
      const content = String(args.content || '').trim()
      if (!content) throw new Error('content 不能为空')
      const tags = String(args.tags || '').split(/[,，\s]+/).filter(Boolean)
      const target = args.target === 'card' ? 'card' : 'inbox'
      const created = target === 'card'
        ? await vault.createSimpleCard({ content, title: String(args.title || ''), tags, attachments: [] })
        : await vault.createSimpleInbox({ content, title: String(args.title || ''), tags, attachments: [] })
      return {
        path: created.path,
        id: created.id,
        message: target === 'card' ? `已成卡：${created.path}` : `已收进收件箱：${created.path}`,
      }
    },
  }), 'personal-workbench: capture tool')
}
