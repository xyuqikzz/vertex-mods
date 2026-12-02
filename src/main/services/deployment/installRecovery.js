// A failed preflight has no rollback. An explicit failure before writes is also distinct from a failed undo.
export function deploymentOutcome(result = {}) {
  if (result.needRecovery || result.status === 'needs_repair' || result.rollbackFailures?.length)
    return 'needs_repair'
  if (result.status === 'failed') return 'failed'
  if (result.rollbackComplete === false) return 'needs_repair'
  if (result.rollbackComplete === true || result.status === 'rolled_back') return 'rolled_back'
  return result.status || (result.success === true ? 'completed' : 'failed')
}

export function appendRecoveryFailure(error, stage, failure, path = '') {
  error.needRecovery = true
  error.rollbackComplete = false
  const message = String(failure?.message || failure)
  error.rollbackFailures = [
    ...(error.rollbackFailures || []),
    { stage, path, message },
    ...(failure?.rollbackFailures || [])
  ]
  error.recoveryPath ||= failure?.recoveryPath || path
  error.message += ' · ' + message
}
