export const INSTALL_FAILURE_RECOVERY_INSTRUCTIONS = [
  '安装失败先调用 vertex.install.failure_diagnose，再按 jobId/itemId 读取 vertex.install.archive.inspect；复用任务已下载文件，不让用户重复下载或手抄本地路径。',
  'packageSupport.supported=false 表示有证据确认文件不支持自动安装（例如纯 Cheat Engine 表）。说明文件类型和替代方案，禁止编造复制规则、修改游戏目录或重试相同任务。',
  '规则未命中不等于安装目录缺失：核对包内相对路径、作者说明和当前规则，读取 vertex.install_rule.reference_docs 后仅草拟当前模组需要的修正，并调用 vertex.install.rule.match_preview 验证。',
  '匹配预演通过不等于安装成功。展示修正范围、文件目标、冲突及风险；涉及保存配置、重试或部署时遵守工具确认流程。不要直接覆盖整款游戏的通用规则，也不要在规则未改变时重复重试。',
  '从任务详情发起的规则诊断用原任务样本预演完整草案；匹配成功后在任务详情核对规则差异与文件去向，保存规则和重试任务分别确认。',
  '无法确定包用途或安装目标时，说明具体缺失证据；不要把下载完成、入队或生成草案报告成修复成功。'
].join('\n')

export function canDiagnoseSourceInstallTask(task = {}) {
  return (
    task.kind === 'source' &&
    ['failed', 'partial_failed', 'precheck_blocked'].includes(task.state) &&
    Boolean(task.id)
  )
}

export function recoveryToolDescriptor(tool, evidence) {
  if (!tool || tool.name !== 'vertex.install.rule.match_preview' || evidence?.draftMode !== 'patch') return tool
  return { ...tool, argsHint: '{ rulePatch: { id, set } | { add } }', inputSchema: {
    type: 'object', required: ['rulePatch'], additionalProperties: false,
    properties: {
      jobId: { type: 'string' },
      rulePatch: { type: 'object', oneOf: [
        { required: ['add'], properties: { add: { type: 'object' } }, additionalProperties: false },
        { required: ['id', 'set'], properties: {
          id: { type: 'string' }, set: { type: 'object', properties: {
            match: { type: 'object' }, source: { type: 'object' }, target: { type: 'object' }, routes: { type: 'array', items: { type: 'object' } }
          }, additionalProperties: false }
        }, additionalProperties: false }
      ] }
    }
  } }
}

export function buildInstallFailureRecoveryPrompt(task, evidence, t) {
  const data = JSON.stringify(evidence || {})
  return [
    t('mcp.recovery.prompt', { id: JSON.stringify(String(task.id)) }),
    t(evidence?.category !== 'rule' ? 'mcp.recovery.promptOther' : evidence.draftMode === 'patch' ? 'mcp.recovery.promptPatch' : 'mcp.recovery.promptRule'),
    data
  ].join('\n')
}
