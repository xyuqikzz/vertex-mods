import { z } from 'zod'
import { mcpText } from '../../../shared/mcp/messages.js'

const ref = z.string().min(1).max(100)
const text = z.string().max(200)
const page = {
  offset: z.number().int().min(0).max(10000).default(0),
  limit: z.number().int().min(1).max(50).default(20)
}
const workspace = { workspaceRef: ref }
const selection = z
  .object({ binding: z.string().min(1).max(512), selected: z.array(z.string().max(200)).max(100) })
  .strict()
const ruleJson = z.record(z.string(), z.unknown())
const rulePatch = z.union([
  z.object({ add: ruleJson }).strict(),
  z.object({ id: ref, set: ruleJson }).strict()
]).describe('For a shared recovery task, add one rule or set visible match, source, target or routes fields by rule ID.')
// 规则工具的样本包：用户在 Vertex 中选择的本地包（archiveRef）或本连接创建的下载任务（taskRef）。
const sample = { archiveRef: ref.optional(), taskRef: ref.optional() }

// [id, 所需能力, 入参, 只读, 对应的内置工具]。query 对所有连接开放；install / rules 需要连接开启对应能力。
export const MANAGEMENT_TOOLS = [
  'mod_set_enabled',
  'mod_reorder',
  'profile_switch',
  'profile_restore'
]
const management = { ...workspace, idempotencyKey: ref }
const definitions = [
  ['status', ['query'], {}, true],
  ['workspace_open', ['query'], { gameId: z.number().int().positive().optional() }, false],
  ['workspace_close', ['query'], workspace, false],
  [
    'game_list',
    ['query'],
    { ...workspace, ...page, keyword: text.default('') },
    true,
    'vertex.game.list'
  ],
  ['game_context', ['query'], workspace, true, 'vertex.game.context'],
  [
    'mod_installed_list',
    ['query'],
    { ...workspace, keyword: text.default(''), limit: page.limit },
    true,
    'vertex.mod.installed_list'
  ],
  [
    'mod_installed_detail',
    ['query'],
    { ...workspace, installedModId: z.number().int().positive() },
    true,
    'vertex.mod.installed_detail'
  ],
  [
    'mod_search',
    ['query'],
    {
      ...workspace,
      keyword: text.default(''),
      sort: z.enum(['downloads', 'updated', 'endorsements', 'newest']).default('downloads'),
      page: z.number().int().min(1).max(1000).default(1),
      limit: z.number().int().min(1).max(20).default(10)
    },
    true,
    'vertex.mod.search'
  ],
  [
    'mod_detail',
    ['query'],
    {
      ...workspace,
      modId: text.min(1),
      fileId: text.optional(),
      fileOffset: page.offset,
      fileLimit: z.number().int().min(1).max(30).default(20)
    },
    false,
    'vertex.mod.detail'
  ],
  [
    'mod_update_check',
    ['query'],
    { ...workspace, installedModId: z.number().int().positive() },
    true,
    'vertex.mod.update_check'
  ],
  [
    'dependency_resolve',
    ['query'],
    { ...workspace, candidateRef: ref },
    true,
    'vertex.install.resolve_dependencies'
  ],
  ['source_capabilities', ['query'], workspace, true, 'vertex.source.capabilities'],
  ['profile_list', ['query'], { ...workspace, ...page, profileName: text.default('') }, true],
  [
    'mod_set_enabled',
    ['manage'],
    { ...management, installedModId: z.number().int().positive(), enabled: z.boolean() },
    false,
    'vertex.mod.lifecycle_execute'
  ],
  [
    'mod_reorder',
    ['manage'],
    { ...management, ids: z.array(z.number().int().positive()).min(2).max(500) },
    false,
    'vertex.mod.lifecycle_execute'
  ],
  [
    'profile_switch',
    ['manage'],
    { ...management, profileName: z.string().trim().min(1).max(32) },
    false,
    'vertex.mod.lifecycle_execute'
  ],
  [
    'profile_restore',
    ['manage'],
    { ...management, operationId: ref },
    false,
    'vertex.mod.lifecycle_execute'
  ],
  ['conflict_detect', ['query'], workspace, true, 'vertex.conflict.detect'],
  [
    'rule_reference',
    ['query'],
    {
      ...workspace,
      docId: z
        .enum(['install-rule-reference', 'source-install-rule-user-guide'])
        .default('install-rule-reference'),
      section: text.optional(),
      sectionOffset: page.offset,
      limit: z.number().int().min(1).max(10).default(5)
    },
    true,
    'vertex.install_rule.reference_docs'
  ],
  ['operation_get', ['query'], { ...workspace, operationId: ref }, true],
  [
    'operation_wait',
    ['query'],
    {
      ...workspace,
      operationId: ref,
      timeoutSec: z.number().int().min(1).max(25).default(20)
    },
    true
  ],
  ['install_tasks', ['query'], { ...workspace, ...page }, true],
  [
    'install_task_detail',
    ['query'],
    { ...workspace, taskRef: ref },
    true,
    'vertex.install.task_detail'
  ],
  [
    'install_failure_diagnose',
    ['query'],
    { ...workspace, taskRef: ref },
    true,
    'vertex.install.failure_diagnose'
  ],
  [
    'archive_request',
    ['install', 'rules'],
    { ...workspace, purpose: z.enum(['install', 'rules']).default('install'), idempotencyKey: ref },
    false
  ],
  [
    'install_prepare',
    ['install'],
    {
      ...workspace,
      candidateRef: ref.optional(),
      planRef: ref.optional(),
      taskRef: ref.optional(),
      archiveRef: ref.optional(),
      installChoices: selection.optional(),
      idempotencyKey: ref
    },
    false,
    'vertex.install.inspect_plan'
  ],
  [
    'install_submit',
    ['install'],
    { ...workspace, planRef: ref, reason: z.string().max(300).optional(), idempotencyKey: ref },
    false,
    'vertex.install.execute_plan'
  ],
  [
    'install_control',
    ['install'],
    {
      ...workspace,
      taskRef: ref,
      action: z.enum(['pause', 'resume', 'cancel', 'retry']),
      idempotencyKey: ref
    },
    false,
    'vertex.install.control_task'
  ],
  ['rule_current', ['rules'], workspace, true],
  [
    'archive_inspect',
    ['rules'],
    {
      ...workspace,
      ...sample,
      offset: page.offset,
      limit: z.number().int().min(1).max(200).default(80),
      entryPath: z.string().max(400).optional()
    },
    true,
    'vertex.install.archive.inspect'
  ],
  [
    'location_hints',
    ['rules'],
    { ...workspace, modId: text.min(1), fileId: text.optional() },
    true,
    'vertex.install.location_hints'
  ],
  [
    'rule_preview',
    ['rules'],
    {
      ...workspace,
      ...sample,
      ruleJson: ruleJson.optional(),
      rulePatch: rulePatch.optional(),
      offset: page.offset,
      maxResults: z.number().int().min(1).max(50).default(20)
    },
    true,
    'vertex.install.rule.match_preview'
  ],
  [
    'rule_submit',
    ['rules'],
    {
      ...workspace,
      ...sample,
      ruleJson: ruleJson.optional(),
      rulePatch: rulePatch.optional(),
      reason: z.string().max(300).optional(),
      idempotencyKey: ref
    },
    false,
    'vertex.install_rule.save_config'
  ]
]
export const WRITE_TOOLS = Object.freeze([
  ...MANAGEMENT_TOOLS,
  'archive_request',
  'install_prepare',
  'install_submit',
  'install_control',
  'rule_submit'
])
export const toolDefinitions = definitions.map(([id, capabilities, shape, readonly, internal]) => ({
  id,
  capabilities,
  schema: z.object(shape).strict(),
  readonly,
  internal
}))
export const capabilityAllows = (client, definition) =>
  definition.capabilities.some(
    (capability) => capability === 'query' || client.capabilities?.[capability] === true
  )
export const resultSchema = z.object({
  apiVersion: z.literal('2'),
  status: z.string(),
  requestId: z.string(),
  data: z.record(z.string(), z.unknown()),
  errorCode: z.string().optional(),
  messageKey: z.string().optional()
})
export function publicTool(definition, locale) {
  return {
    description: mcpText(locale, `tools.${definition.id}`),
    inputSchema: definition.schema,
    outputSchema: resultSchema,
    annotations: {
      readOnlyHint: definition.readonly,
      destructiveHint: [
        ...MANAGEMENT_TOOLS,
        'install_submit',
        'install_control',
        'rule_submit'
      ].includes(definition.id),
      idempotentHint: definition.readonly || WRITE_TOOLS.includes(definition.id),
      openWorldHint: [
        'mod_search',
        'mod_detail',
        'mod_update_check',
        'dependency_resolve',
        'location_hints',
        'install_prepare',
        'install_submit',
        'install_control'
      ].includes(definition.id)
    }
  }
}
