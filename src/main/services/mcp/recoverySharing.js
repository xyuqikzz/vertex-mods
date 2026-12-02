import { randomUUID } from 'node:crypto'
import { fail } from './store.js'

const lifetime = 30 * 60 * 1000

export function createRecoverySharing({
  store,
  backend,
  accountState,
  accountGeneration,
  changed
}) {
  const grants = new Map()
  function valid(grant) {
    const client = grant && store.client(grant.principalId)
    return !!(
      client &&
      !client.revoked &&
      client.revision === grant.revision &&
      (client.allGames || client.gameIds.includes(grant.gameId)) &&
      grant.expiresAt > Date.now() &&
      grant.account === accountState() &&
      grant.generation === accountGeneration()
    )
  }
  function requireGrant(client, workspace, ref) {
    const grant = grants.get(ref)
    if (!valid(grant) || grant.principalId !== client.id || workspace.gameId !== grant.gameId)
      throw fail('reference_not_found')
    return grant
  }
  function revoke(ref) {
    if (!grants.delete(ref)) return
    for (const op of store.operations()) {
      if (op.recoveryRef === ref && op.status === 'awaiting_confirmation')
        store.updateOperation(op.id, { status: 'interrupted', errorCode: 'interrupted' })
    }
    changed()
  }
  return {
    isShared: (ref) => typeof ref === 'string' && ref.startsWith('diag_'),
    requireGrant,
    list(client, workspace) {
      return [...grants.values()]
        .filter((g) => valid(g) && g.principalId === client.id && g.gameId === workspace.gameId)
        .map((g) => ({
          taskRef: g.id,
          phase: 'diagnosis',
          createdAt: g.createdAt,
          title: g.evidence.taskTitle,
          category: g.evidence.category
        }))
    },
    async share(jobId, clientId, expectedStamp) {
      const account = accountState(),
        generation = accountGeneration()
      const before = store.client(clientId)
      if (!before || before.revoked) throw fail('permission_denied')
      const { gameId, target, evidence, stamp } = await backend.taskRecovery(jobId)
      if (stamp !== expectedStamp) throw fail('plan_changed')
      if (!gameId || (!before.allGames && !before.gameIds.includes(gameId)))
        throw fail('permission_denied')
      const grant = {
        id: 'diag_' + randomUUID(),
        jobId,
        principalId: clientId,
        gameId,
        revision: before.revision,
        account,
        generation,
        target,
        evidence,
        stamp,
        createdAt: Date.now(),
        expiresAt: Date.now() + lifetime
      }
      if (!valid(grant)) throw fail('permission_denied')
      for (const old of grants.values()) {
        if (!valid(old)) revoke(old.id)
        else if (old.jobId === jobId && old.principalId === clientId) {
          if (old.stamp === stamp) {
            old.expiresAt = grant.expiresAt
            return { taskRef: old.id, expiresAt: old.expiresAt }
          }
          revoke(old.id)
        }
      }
      if (grants.size >= 200) throw fail('limit_reached')
      grants.set(grant.id, grant)
      changed()
      return { taskRef: grant.id, expiresAt: grant.expiresAt }
    },
    panel(jobId) {
      const account = accountState()
      return {
        shares: [...grants.values()]
          .filter((g) => g.jobId === jobId && valid(g))
          .map((g) => ({
            id: g.id,
            principalId: g.principalId,
            gameId: g.gameId,
            expiresAt: g.expiresAt
          })),
        drafts: store
          .operations()
          .filter((op) => op.recoveryJobId === jobId && op.account === account)
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, 10)
          .map((op) => ({
            id: op.id,
            principalId: op.principalId,
            status: op.status,
            preview: op.preview
          }))
      }
    },
    revoke,
    invalidate(id) {
      for (const g of [...grants.values()]) if (!id || g.principalId === id) revoke(g.id)
    },
    sweep() {
      for (const g of [...grants.values()]) if (!valid(g)) revoke(g.id)
    }
  }
}
