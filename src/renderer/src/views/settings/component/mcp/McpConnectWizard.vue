<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  VxButton,
  VxCheckbox,
  VxConfirmModal,
  VxInput,
  VxModal,
  VxSegmented,
  VxSwitch
} from '@renderer/component/vertex-ui'
import { ToolIcon, ToolNotice } from '@renderer/component/tool-page'
import { mcpRequest, mcpState, refreshMcpState } from '@renderer/component/mcp/mcp-state.js'
import {
  MCP_CLIENTS,
  agentCommand,
  clientConfigLabel,
  clientSnippets,
  copyText,
  formatCountdown
} from '@renderer/component/mcp/mcp-view.js'

// 连接向导：create = 新建（选客户端 → 权限 → 连接）；edit = 修改已有连接的权限；
// connect = 为已有连接重新生成接入指令。连接这一步给出一段“发给智能体的话”：
// 智能体执行其中的命令，用一次性配对码向本机 Vertex 领取令牌或让 Vertex 写好配置，令牌不进聊天。
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  mode: { type: String, default: 'create' },
  connection: { type: Object, default: null }
})
const emit = defineEmits(['update:modelValue'])
const { t, locale } = useI18n()

const step = ref(1)
const clientType = ref('claude-code')
const name = ref('')
const capabilities = ref({ install: true, rules: false, manage: false })
const gamesMode = ref('all')
const gameIds = ref([])
const gameQuery = ref('')
const token = ref('')
const connectionId = ref('')
const issuedAt = ref(0)
const pairing = ref(null)
const copied = ref('')
const busy = ref(false)
const errorCode = ref('')
const nameError = ref('')
const detected = ref({})
const closeGuard = ref(false)
const revealConfirm = ref(false)
const showManual = ref(false)
const serviceStarted = ref(false)
const viewMode = ref('create')
const now = ref(Date.now())
let clock = null

const snapshot = computed(() => mcpState.snapshot)
const service = computed(() => snapshot.value?.service || {})
const address = computed(() => service.value.address || 'http://127.0.0.1:38477/mcp')
const base = computed(() => address.value.replace(/\/mcp$/, ''))
const games = computed(() => snapshot.value?.games || [])
const filteredGames = computed(() => {
  const query = gameQuery.value.trim().toLowerCase()
  return query ? games.value.filter((game) => game.name.toLowerCase().includes(query)) : games.value
})
const live = computed(() =>
  (snapshot.value?.clients || []).find((client) => client.id === connectionId.value)
)
const paired = computed(() =>
  Boolean(live.value?.pairedAt && live.value.pairedAt >= issuedAt.value)
)
const pairError = computed(() => (paired.value ? live.value?.pairError || '' : ''))
const connectedClient = computed(() => {
  const info = live.value?.lastClient
  if (!info || info.at < issuedAt.value) return ''
  return [info.name, info.version].filter(Boolean).join(' ')
})
const clientLabel = computed(() => t(`mcp.wizard.clients.${clientType.value}`))
const clientOptions = computed(() =>
  MCP_CLIENTS.map((client) => ({ value: client, label: t(`mcp.wizard.clients.${client}`) }))
)
const remaining = computed(() => (pairing.value ? pairing.value.expiresAt - now.value : 0))
const pairingExpired = computed(
  () => Boolean(pairing.value) && remaining.value <= 0 && !paired.value
)
// 发给智能体的完整文字：说明 + 命令 + 执行后的提醒。命令不放进语言资源（含 $ { } 等字符）。
const agentPrompt = computed(() => {
  if (!pairing.value) return ''
  const command = agentCommand(clientType.value, base.value, pairing.value.code)
  const params = { client: clientLabel.value, file: clientConfigLabel(clientType.value) }
  const after =
    clientType.value === 'claude-code'
      ? t('mcp.pair.afterClaude', params)
      : clientType.value === 'other'
        ? t('mcp.pair.afterOther', params)
        : t('mcp.pair.afterWrite', params)
  return `${t('mcp.pair.intro')}\n\n${command}\n\n${after}`
})
const snippets = computed(() =>
  clientSnippets(clientType.value, address.value, token.value || '<VERTEX_MCP_TOKEN>')
)
const steps = computed(() => [
  t('mcp.wizard.stepClient'),
  t('mcp.wizard.stepPermissions'),
  t('mcp.wizard.stepConnect')
])
const title = computed(() =>
  viewMode.value === 'edit'
    ? t('mcp.wizard.editTitle')
    : viewMode.value === 'connect'
      ? t('mcp.wizard.connectionMethod')
      : t('mcp.wizard.title')
)
const gamesModeOptions = computed(() => [
  { value: 'all', label: t('mcp.wizard.allGames') },
  { value: 'selected', label: t('mcp.wizard.selectedGames') }
])
const gamesInvalid = computed(() => gamesMode.value === 'selected' && !gameIds.value.length)
const error = computed(() => (errorCode.value ? t(`mcp.errors.${errorCode.value}`) : ''))
const runState = computed(() => {
  if (pairError.value) return 'error'
  if (paired.value) return 'done'
  if (pairingExpired.value) return 'expired'
  return 'waiting'
})

function reset() {
  errorCode.value = ''
  nameError.value = ''
  gameQuery.value = ''
  copied.value = ''
  token.value = ''
  pairing.value = null
  closeGuard.value = false
  showManual.value = false
  serviceStarted.value = false
  viewMode.value = props.mode
  const connection = props.connection
  if (connection) {
    connectionId.value = connection.id
    name.value = connection.name
    capabilities.value = {
      install: false,
      rules: false,
      manage: false,
      ...(connection.capabilities || {})
    }
    gamesMode.value = connection.allGames ? 'all' : 'selected'
    gameIds.value = [...(connection.gameIds || [])]
    clientType.value = MCP_CLIENTS.includes(connection.clientType)
      ? connection.clientType
      : 'claude-code'
    issuedAt.value = Date.now()
  } else {
    connectionId.value = ''
    name.value = ''
    capabilities.value = { install: true, rules: false, manage: false }
    gamesMode.value = 'all'
    gameIds.value = []
  }
  step.value = props.mode === 'connect' ? 3 : props.mode === 'edit' ? 2 : 1
  if (props.mode === 'connect') void issuePairing()
}

async function detect() {
  try {
    detected.value = (await mcpRequest({ action: 'detect' })).clients || {}
    const found = MCP_CLIENTS.find((client) => detected.value[client])
    if (found && !props.connection) clientType.value = found
  } catch {
    detected.value = {}
  }
}

watch(
  () => props.modelValue,
  (open) => {
    clearInterval(clock)
    if (!open) return
    reset()
    if (props.mode === 'create') void detect()
    clock = setInterval(() => (now.value = Date.now()), 1000)
  }
)

onBeforeUnmount(() => clearInterval(clock))

function chooseClient(client) {
  clientType.value = client
  if (!name.value || MCP_CLIENTS.some((key) => t(`mcp.wizard.clients.${key}`) === name.value))
    name.value = t(`mcp.wizard.clients.${client}`)
}

function next() {
  if (step.value === 1 && !name.value) name.value = clientLabel.value
  step.value += 1
}

function toggleGame(id, selected) {
  gameIds.value = selected
    ? [...new Set([...gameIds.value, id])]
    : gameIds.value.filter((value) => value !== id)
}

function validate() {
  nameError.value = name.value.trim() ? '' : t('mcp.wizard.nameRequired')
  return !nameError.value && !gamesInvalid.value
}

function payload() {
  return {
    name: name.value.trim(),
    capabilities: {
      install: capabilities.value.install,
      rules: capabilities.value.rules,
      manage: capabilities.value.manage
    },
    allGames: gamesMode.value === 'all',
    gameIds: gamesMode.value === 'all' ? [] : gameIds.value,
    locale: locale.value === 'zh-CN' ? 'zh-CN' : 'en-US'
  }
}

async function run(action) {
  if (busy.value) return
  busy.value = true
  errorCode.value = ''
  try {
    await action()
    await refreshMcpState()
  } catch (failure) {
    errorCode.value = failure.code || 'internal_error'
  } finally {
    busy.value = false
  }
}

function create() {
  if (!validate()) return
  return run(async () => {
    const wasRunning = service.value.status === 'running'
    const result = await mcpRequest({
      action: 'create',
      client: { ...payload(), clientType: clientType.value }
    })
    token.value = result.token
    connectionId.value = result.client.id
    pairing.value = result.pairing
    issuedAt.value = Date.now()
    serviceStarted.value = !wasRunning && result.service?.status === 'running'
    step.value = 3
  })
}

// 已有连接：生成新的配对码，领取时轮换令牌。
function issuePairing() {
  return run(async () => {
    const wasRunning = service.value.status === 'running'
    const result = await mcpRequest({
      action: 'pair',
      id: connectionId.value,
      clientType: clientType.value
    })
    pairing.value = result.pairing
    token.value = ''
    copied.value = ''
    issuedAt.value = Date.now()
    serviceStarted.value = !wasRunning && result.service?.status === 'running'
  })
}

// 重新生成配对码：领取时会轮换出新令牌，这里先清掉界面上旧的明文令牌。
function regenerate() {
  return issuePairing()
}

function changeClient(value) {
  clientType.value = value
  if (viewMode.value === 'connect') void issuePairing()
}

function save() {
  if (!validate()) return
  return run(async () => {
    await mcpRequest({ action: 'update', id: connectionId.value, client: payload() })
    close(true)
  })
}

// 手动配置：需要明文令牌时才轮换出一个新的。
function reveal() {
  revealConfirm.value = false
  return run(async () => {
    const result = await mcpRequest({ action: 'rotate', id: connectionId.value })
    token.value = result.token
    pairing.value = null
    issuedAt.value = Date.now()
    showManual.value = true
  })
}

function showConnect() {
  viewMode.value = 'connect'
  step.value = 3
  void issuePairing()
}

async function copy(text, key) {
  // 复制失败时仍可在代码框里手动选中复制，不当作错误。
  if (await copyText(text)) copied.value = key
}

function close(force = false) {
  if (!force && step.value === 3 && pairing.value && !copied.value && !paired.value) {
    closeGuard.value = true
    return
  }
  token.value = ''
  pairing.value = null
  closeGuard.value = false
  emit('update:modelValue', false)
}
</script>

<template>
  <VxModal
    :model-value="modelValue"
    :title="title"
    :width="680"
    :close-on-esc="!busy"
    :show-close="!busy"
    @update:model-value="(value) => !value && close()"
  >
    <ol v-if="viewMode === 'create'" class="mcp-wizard__steps" :aria-label="title">
      <li
        v-for="(label, position) in steps"
        :key="label"
        :class="{ 'is-current': step === position + 1, 'is-done': step > position + 1 }"
        :aria-current="step === position + 1 ? 'step' : undefined"
      >
        <span class="mcp-wizard__step-index">
          <ToolIcon v-if="step > position + 1" name="check" :size="12" />
          <template v-else>{{ position + 1 }}</template>
        </span>
        {{ label }}
      </li>
    </ol>

    <ToolNotice v-if="error" tone="danger" class="mcp-wizard__notice">{{ error }}</ToolNotice>

    <!-- 1 选择客户端 -->
    <section v-if="step === 1" class="mcp-wizard__body">
      <p class="mcp-wizard__lead">{{ t('mcp.wizard.chooseClient') }}</p>
      <div class="mcp-wizard__clients" role="radiogroup" :aria-label="t('mcp.wizard.chooseClient')">
        <button
          v-for="client in MCP_CLIENTS"
          :key="client"
          type="button"
          role="radio"
          class="mcp-wizard__client"
          :class="{ 'is-selected': clientType === client }"
          :aria-checked="clientType === client"
          @click="chooseClient(client)"
        >
          <ToolIcon :name="client === 'other' ? 'link' : 'terminal'" :size="18" />
          <span>{{ t(`mcp.wizard.clients.${client}`) }}</span>
          <span v-if="detected[client]" class="tool-tag is-accent">{{
            t('mcp.wizard.detected')
          }}</span>
        </button>
      </div>
    </section>

    <!-- 2 权限 -->
    <section v-else-if="step === 2" class="mcp-wizard__body">
      <VxInput v-model="name" :label="t('mcp.wizard.name')" :error="nameError" :disabled="busy" />
      <fieldset class="mcp-wizard__group">
        <legend>{{ t('mcp.wizard.capabilitiesTitle') }}</legend>
        <div class="mcp-wizard__capability">
          <div>
            <strong>{{ t('mcp.capabilities.query') }}</strong>
            <p>{{ t('mcp.capabilities.queryHint') }}</p>
          </div>
          <VxSwitch
            :model-value="true"
            disabled
            :label="t('mcp.capabilities.query')"
            class="mcp-wizard__switch"
          />
        </div>
        <div class="mcp-wizard__capability">
          <div>
            <strong>{{ t('mcp.capabilities.install') }}</strong>
            <p>{{ t('mcp.capabilities.installHint') }}</p>
          </div>
          <VxSwitch
            v-model="capabilities.install"
            :disabled="busy"
            :label="t('mcp.capabilities.install')"
            class="mcp-wizard__switch"
          />
        </div>
        <div class="mcp-wizard__capability">
          <div>
            <strong>{{ t('mcp.capabilities.rules') }}</strong>
            <p>{{ t('mcp.capabilities.rulesHint') }}</p>
          </div>
          <VxSwitch
            v-model="capabilities.rules"
            :disabled="busy"
            :label="t('mcp.capabilities.rules')"
            class="mcp-wizard__switch"
          />
        </div>
        <div class="mcp-wizard__capability">
          <div>
            <strong>{{ t('mcp.capabilities.manage') }}</strong>
            <p>{{ t('mcp.capabilities.manageHint') }}</p>
          </div>
          <VxSwitch
            v-model="capabilities.manage"
            :disabled="busy"
            :label="t('mcp.capabilities.manage')"
            class="mcp-wizard__switch"
          />
        </div>
      </fieldset>
      <fieldset class="mcp-wizard__group">
        <legend>{{ t('mcp.wizard.gamesTitle') }}</legend>
        <div class="mcp-wizard__games-head">
          <VxSegmented v-model="gamesMode" :options="gamesModeOptions" />
          <span v-if="gamesMode === 'selected'" class="mcp-wizard__muted">
            {{ t('mcp.wizard.selectedCount', { count: gameIds.length }) }}
          </span>
        </div>
        <template v-if="gamesMode === 'selected'">
          <VxInput v-model="gameQuery" :placeholder="t('mcp.wizard.searchGames')" clearable />
          <div class="mcp-wizard__games vx-ui-scrollbar">
            <VxCheckbox
              v-for="game in filteredGames"
              :key="game.id"
              :label="game.name"
              :model-value="gameIds.includes(game.id)"
              :disabled="busy"
              @update:model-value="toggleGame(game.id, $event)"
            />
            <p v-if="!filteredGames.length" class="mcp-wizard__muted">
              {{ t('mcp.wizard.noGames') }}
            </p>
          </div>
          <p v-if="gamesInvalid" class="mcp-wizard__error" role="alert">
            {{ t('mcp.wizard.gamesRequired') }}
          </p>
        </template>
      </fieldset>
      <p class="mcp-wizard__note">
        <ToolIcon name="shield" :size="14" /> {{ t('mcp.wizard.permissionNote') }}
      </p>
      <section v-if="viewMode === 'edit'" class="mcp-wizard__group mcp-wizard__setup">
        <strong>{{ t('mcp.wizard.connectionMethod') }}</strong>
        <div class="mcp-wizard__setup-actions">
          <VxButton variant="secondary" size="sm" :disabled="busy" @click="showConnect">{{
            t('mcp.connections.showConnect')
          }}</VxButton>
        </div>
      </section>
    </section>

    <!-- 3 连接：把一段话发给智能体 -->
    <section v-else class="mcp-wizard__body">
      <div v-if="viewMode === 'connect'" class="mcp-wizard__client-pick">
        <VxSegmented
          :model-value="clientType"
          :options="clientOptions"
          @update:model-value="changeClient"
        />
      </div>
      <ToolNotice v-if="serviceStarted" tone="info">{{ t('mcp.pair.serviceStarted') }}</ToolNotice>

      <template v-if="pairing">
        <div class="mcp-wizard__send">
          <div class="mcp-wizard__send-head">
            <div>
              <strong>{{ t('mcp.pair.sendTitle', { client: clientLabel }) }}</strong>
              <p>{{ t('mcp.pair.sendHint', { client: clientLabel }) }}</p>
            </div>
            <VxButton :disabled="pairingExpired" @click="copy(agentPrompt, 'prompt')">
              <ToolIcon :name="copied === 'prompt' ? 'check' : 'copy'" :size="14" />
              {{ copied === 'prompt' ? t('mcp.wizard.copied') : t('mcp.pair.copy') }}
            </VxButton>
          </div>
          <pre
            class="mcp-wizard__prompt vx-ui-scrollbar"
            :class="{ 'is-expired': pairingExpired }"
          ><code>{{ agentPrompt }}</code></pre>
          <div class="mcp-wizard__code-meta">
            <span>
              <template v-if="pairingExpired">{{ t('mcp.pair.expired') }}</template>
              <template v-else-if="!paired">{{
                t('mcp.pair.expiry', { code: pairing.code, time: formatCountdown(remaining) })
              }}</template>
            </span>
            <button
              v-if="!paired || pairError"
              type="button"
              class="mcp-wizard__link"
              :disabled="busy"
              @click="regenerate"
            >
              {{ t('mcp.pair.regenerate') }}
            </button>
          </div>
          <p v-if="viewMode === 'connect'" class="mcp-wizard__muted">
            {{ t('mcp.pair.rotateNote') }}
          </p>
        </div>

        <ol class="mcp-wizard__progress" role="status" aria-live="polite">
          <li :class="`is-${runState}`">
            <span class="mcp-wizard__progress-icon" aria-hidden="true">
              <ToolIcon v-if="runState === 'done'" name="check" :size="12" />
              <ToolIcon
                v-else-if="runState === 'error' || runState === 'expired'"
                name="close"
                :size="12"
              />
              <span v-else class="tool-inline-spinner"></span>
            </span>
            <span>
              <template v-if="runState === 'error'">{{
                t('mcp.pair.runFailed', { reason: t(`mcp.errors.${pairError}`) })
              }}</template>
              <template v-else-if="runState === 'done'">{{
                live?.pairedFile
                  ? t('mcp.pair.runWritten', { file: live.pairedFile })
                  : t('mcp.pair.runDone', { client: clientLabel })
              }}</template>
              <template v-else-if="runState === 'expired'">{{ t('mcp.pair.expired') }}</template>
              <template v-else>{{ t('mcp.pair.runWaiting', { client: clientLabel }) }}</template>
            </span>
          </li>
          <li
            :class="connectedClient ? 'is-done' : paired && !pairError ? 'is-waiting' : 'is-idle'"
          >
            <span class="mcp-wizard__progress-icon" aria-hidden="true">
              <ToolIcon v-if="connectedClient" name="check" :size="12" />
              <span v-else-if="paired && !pairError" class="tool-inline-spinner"></span>
              <template v-else>2</template>
            </span>
            <span>
              {{
                connectedClient
                  ? t('mcp.wizard.connected', { client: connectedClient })
                  : t('mcp.pair.connectWaiting', { client: clientLabel })
              }}
              <small v-if="connectedClient" class="mcp-wizard__try">{{
                t('mcp.wizard.tryPrompt', { client: clientLabel })
              }}</small>
            </span>
          </li>
        </ol>
      </template>

      <div class="mcp-wizard__manual">
        <button
          type="button"
          class="mcp-wizard__link"
          :aria-expanded="showManual"
          @click="showManual = !showManual"
        >
          <ToolIcon :name="showManual ? 'arrow-down' : 'chevron-right'" :size="12" />
          {{ t('mcp.pair.manual') }}
        </button>
        <template v-if="showManual">
          <p class="mcp-wizard__muted">{{ t('mcp.pair.manualHint') }}</p>
          <ToolNotice v-if="token" tone="warning">{{ t('mcp.wizard.tokenWarning') }}</ToolNotice>
          <ToolNotice v-else tone="info">
            {{ t('mcp.pair.revealHint') }}
            <template #actions>
              <VxButton
                variant="secondary"
                size="sm"
                :disabled="busy"
                @click="revealConfirm = true"
                >{{ t('mcp.pair.reveal') }}</VxButton
              >
            </template>
          </ToolNotice>
          <div
            v-for="(snippet, position) in snippets"
            :key="snippet.kind + position"
            class="mcp-wizard__snippet"
          >
            <div class="mcp-wizard__snippet-head">
              <span>{{ t(snippet.labelKey, snippet.labelParams || {}) }}</span>
              <VxButton
                variant="secondary"
                size="sm"
                :disabled="!token"
                @click="copy(snippet.text, `manual-${position}`)"
              >
                <ToolIcon :name="copied === `manual-${position}` ? 'check' : 'copy'" :size="14" />
                {{
                  copied === `manual-${position}` ? t('mcp.wizard.copied') : t('mcp.wizard.copy')
                }}
              </VxButton>
            </div>
            <pre class="mcp-wizard__code vx-ui-scrollbar"><code>{{ snippet.text }}</code></pre>
            <p v-if="snippet.noteKey" class="mcp-wizard__muted">{{ t(snippet.noteKey) }}</p>
          </div>
        </template>
      </div>
    </section>

    <template #footer>
      <div class="mcp-wizard__footer">
        <VxButton
          v-if="viewMode === 'create' && step === 2"
          variant="ghost"
          :disabled="busy"
          @click="step = 1"
          >{{ t('mcp.wizard.back') }}</VxButton
        >
        <span class="mcp-wizard__spacer"></span>
        <template v-if="viewMode === 'edit'">
          <VxButton variant="secondary" :disabled="busy" @click="close(true)">{{
            t('mcp.wizard.cancel')
          }}</VxButton>
          <VxButton :loading="busy" :disabled="gamesInvalid" @click="save">{{
            t('mcp.wizard.save')
          }}</VxButton>
        </template>
        <template v-else-if="step === 1">
          <VxButton variant="secondary" @click="close(true)">{{ t('mcp.wizard.cancel') }}</VxButton>
          <VxButton @click="next">{{ t('mcp.wizard.next') }}</VxButton>
        </template>
        <template v-else-if="step === 2">
          <VxButton variant="secondary" :disabled="busy" @click="close(true)">{{
            t('mcp.wizard.cancel')
          }}</VxButton>
          <VxButton :loading="busy" :disabled="gamesInvalid" @click="create">{{
            t('mcp.wizard.create')
          }}</VxButton>
        </template>
        <template v-else>
          <VxButton v-if="!connectedClient" variant="secondary" @click="close()">{{
            t('mcp.wizard.later')
          }}</VxButton>
          <VxButton :variant="connectedClient ? 'primary' : 'secondary'" @click="close(true)">{{
            t('mcp.wizard.done')
          }}</VxButton>
        </template>
      </div>
    </template>
  </VxModal>

  <VxConfirmModal
    v-model="closeGuard"
    :title="t('mcp.wizard.later')"
    :description="t('mcp.pair.closeWarning')"
    :confirm-text="t('mcp.wizard.closeAnyway')"
    @confirm="close(true)"
  />
  <VxConfirmModal
    v-model="revealConfirm"
    :title="t('mcp.wizard.rotateTitle')"
    :description="t('mcp.pair.revealHint')"
    :confirm-text="t('mcp.wizard.rotateConfirm')"
    danger
    @confirm="reveal"
  />
</template>

<style scoped lang="scss">
.mcp-wizard__steps {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-5);
  margin: 0 0 var(--space-5);
  padding: 0;
  list-style: none;

  li {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);

    &.is-current {
      color: var(--color-text);
      font-weight: var(--font-weight-semibold);
    }

    &.is-done {
      color: var(--color-text-secondary);
    }
  }
}

.mcp-wizard__step-index {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  font-size: var(--font-size-xs);
  background: var(--color-surface-hover);
  border-radius: 50%;

  .is-current & {
    color: var(--color-white);
    background: var(--color-accent-active);
  }

  .is-done & {
    color: var(--color-success-strong);
    background: var(--color-success-soft);
  }
}

.mcp-wizard__notice {
  margin-bottom: var(--space-4);
}

.mcp-wizard__body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.mcp-wizard__lead {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.mcp-wizard__clients {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: var(--space-3);
}

.mcp-wizard__client {
  display: flex;
  white-space: nowrap;
  align-items: center;
  gap: var(--space-2);
  min-height: 52px;
  padding: var(--space-3) var(--space-4);
  color: var(--color-text);
  font: inherit;
  font-size: var(--font-size-md);
  text-align: left;
  background: var(--color-surface);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  cursor: pointer;

  span:first-of-type {
    flex: 1 1 auto;
  }

  &:hover {
    background: var(--color-surface-soft);
  }

  &.is-selected {
    background: var(--color-accent-soft);
    border-color: var(--color-accent);
    box-shadow: inset 0 0 0 1px var(--color-accent);
  }

  &:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: 2px;
  }
}

.mcp-wizard__group {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  border: 0;

  legend {
    margin-bottom: var(--space-2);
    padding: 0;
    color: var(--color-text-secondary);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
  }
}

.mcp-wizard__capability {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);

  > div {
    flex: 1 1 auto;
    min-width: 0;
  }

  strong {
    color: var(--color-text);
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-medium);
  }

  p {
    margin: 2px 0 0;
    color: var(--color-text-muted);
    font-size: 12.5px;
    line-height: 1.6;
  }
}

// 开关的文字由能力行提供，这里只保留给读屏的名称。
.mcp-wizard__switch :deep(strong) {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.mcp-wizard__games-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.mcp-wizard__games {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: var(--space-2);
  max-height: 200px;
  overflow: auto;
  padding: var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.mcp-wizard__muted,
.mcp-wizard__note {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 12.5px;
  line-height: 1.6;
}

.mcp-wizard__note {
  display: flex;
  align-items: flex-start;
  gap: 6px;

  :deep(svg) {
    flex: 0 0 auto;
    margin-top: 3px;
  }
}

.mcp-wizard__error {
  margin: 0;
  color: var(--color-danger-strong);
  font-size: 12.5px;
}

.mcp-wizard__setup {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  padding-top: var(--space-4);
  border-top: 1px solid var(--color-surface-strong);

  strong {
    color: var(--color-text);
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-medium);
  }
}

.mcp-wizard__setup-actions {
  display: flex;
  gap: var(--space-2);
}

.mcp-wizard__client-pick {
  overflow-x: auto;
}

.mcp-wizard__snippet {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.mcp-wizard__snippet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.mcp-wizard__code {
  margin: 0;
  padding: var(--space-3) var(--space-4);
  overflow-x: auto;
  color: var(--color-text);
  font-family: var(--font-family-mono);
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--color-surface-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.mcp-wizard__send {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.mcp-wizard__send-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);

  strong {
    color: var(--color-text);
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
  }

  p {
    margin: 2px 0 0;
    color: var(--color-text-muted);
    font-size: 12.5px;
    line-height: 1.6;
  }
}

.mcp-wizard__prompt {
  max-height: 220px;
  margin: 0;
  padding: var(--space-3) var(--space-4);
  overflow: auto;
  color: var(--color-text);
  font-family: var(--font-family-mono);
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--color-surface-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);

  &.is-expired {
    color: var(--color-text-muted);
    text-decoration: line-through;
  }
}

.mcp-wizard__code-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  color: var(--color-text-muted);
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}

.mcp-wizard__link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  color: var(--color-accent-strong);
  font: inherit;
  font-size: 12.5px;
  background: transparent;
  border: 0;
  cursor: pointer;

  &:hover:not(:disabled) {
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  &:disabled {
    color: var(--color-text-muted);
    cursor: default;
  }

  &:focus-visible {
    outline: 2px solid var(--color-accent);
    outline-offset: 2px;
  }
}

.mcp-wizard__progress {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: var(--space-3) var(--space-4);
  list-style: none;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);

  li {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    color: var(--color-text-secondary);
    font-size: var(--font-size-sm);
    line-height: 1.55;
    overflow-wrap: anywhere;

    &.is-done {
      color: var(--color-text);
    }

    &.is-error,
    &.is-expired {
      color: var(--color-danger-strong);
    }

    &.is-idle {
      color: var(--color-text-muted);
    }
  }
}

.mcp-wizard__progress-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  background: var(--color-surface-hover);
  border-radius: 50%;

  .is-done & {
    color: var(--color-success-strong);
    background: var(--color-success-soft);
  }

  .is-error &,
  .is-expired & {
    color: var(--color-danger-strong);
    background: var(--color-danger-soft);
  }

  .is-waiting & {
    color: var(--color-accent-strong);
    background: var(--color-accent-soft);
  }

  .tool-inline-spinner {
    width: 10px;
    height: 10px;
  }
}

.mcp-wizard__try {
  display: block;
  color: var(--color-text-muted);
  font-size: 12.5px;
}

.mcp-wizard__manual {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-surface-strong);
}

.mcp-wizard__verify {
  min-height: 180px;
  justify-content: center;
}

.mcp-wizard__connected {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  text-align: center;

  strong {
    color: var(--color-text);
    font-size: 15px;
    font-weight: var(--font-weight-semibold);
  }

  p {
    max-width: 440px;
    margin: 0;
    color: var(--color-text-muted);
    font-size: 12.5px;
    line-height: 1.6;
  }
}

.mcp-wizard__badge {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  color: var(--color-text-secondary);
  background: var(--color-surface-hover);
  border-radius: 50%;

  &.is-ok {
    color: var(--color-success-strong);
    background: var(--color-success-soft);
  }
}

.mcp-wizard__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
}

.mcp-wizard__spacer {
  flex: 1 1 auto;
}
</style>
