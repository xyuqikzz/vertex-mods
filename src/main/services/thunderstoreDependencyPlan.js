import { compareThunderstoreSemver, parseThunderstoreDependency } from '../../shared/sources/thunderstore-identifiers.js'

const packageKey = name => name.trim().toLowerCase()

// 每个节点固定一次版本，每条入边仍需校验。提前登记节点可终止循环依赖。
export async function resolveThunderstorePlan(rootName, rootVersion, {
  getListing, installed, isIntact, aliasesFor, dependencyPolicy, pinnedVersions = {}, translate
}) {
  const declared = dependencyPolicy === 'declared'
  const pins = new Map(Object.entries(pinnedVersions).filter(([, version]) => version)
    .map(([name, version]) => [packageKey(name), String(version)]))
  const nodes = new Map()
  const order = []
  const finished = new Set()

  function fail(code, key, params) {
    throw Object.assign(new Error(translate(key, params)), { code, messageKey: key, params })
  }

  function checkRequirement(node, required, exact) {
    if (!required) return
    const selected = node.versionInfo.version_number
    const cmp = compareThunderstoreSemver(selected, required)
    if (selected !== required && (exact || cmp === null || cmp < 0)) {
      fail('thunderstore_dependency_conflict', 'thunderstoreDependencyConflict', {
        name: node.packageInfo.full_name, selected, required
      })
    }
    if (!node.declaredVersions.includes(required)) node.declaredVersions.push(required)
  }

  async function visit(requested, required = '', root = false) {
    const key = packageKey(requested)
    const pin = pins.get(key)
    const aliases = root || pin ? [] : aliasesFor(requested)
    const known = nodes.get(key) || aliases.map(name => nodes.get(packageKey(name))).find(Boolean)
    if (known) {
      nodes.set(key, known)
      checkRequirement(known, required, declared && !pins.has(packageKey(known.packageInfo.full_name)))
      return finished.has(known) ? known : null
    }

    // 使用已选用的加载器发行包；不同社区可能为同一种加载器提供不同包名。
    const preferredProvider = aliases.find(name => pins.has(packageKey(name))) ||
      (installed.has(key) ? requested : aliases.find(name => installed.has(packageKey(name))))
    const candidates = preferredProvider ? [preferredProvider] : [requested, ...aliases]
    let listing
    let record
    for (const candidate of candidates) {
      const candidateKey = packageKey(candidate)
      record = installed.get(candidateKey)
      const target = pins.get(candidateKey) || (root || declared ? required : '')
      listing = await getListing(candidate, target)
      if (!listing) continue
      if (!root && !target && compareThunderstoreSemver(record?.version, listing.versionInfo.version_number) > 0) {
        // 本地版本更高时按它自己的依赖继续解析。旧清单或缺损文件不能触发静默降级。
        listing = await getListing(candidate, record.version)
        if (!listing) fail('thunderstore_version_unavailable', 'thunderstoreVersionUnavailable', {
          name: candidate + ' @ ' + record.version
        })
      }
      if (!preferredProvider && candidate !== requested && !target && required &&
          compareThunderstoreSemver(listing.versionInfo.version_number, required) < 0) {
        listing = null
        continue
      }
      break
    }
    if (!listing) {
      fail(root ? 'thunderstore_version_unavailable' : 'thunderstore_dependency_unavailable',
        root ? 'thunderstoreVersionUnavailable' : 'thunderstoreDependencyUnavailable',
        { name: required ? requested + ' @ ' + required : requested })
    }

    const node = {
      packageInfo: listing, versionInfo: listing.versionInfo,
      installedVersion: record?.version || '', declaredVersions: [], resolvedDependencies: [],
      reuseInstalled: !root && record?.version === listing.versionInfo.version_number && isIntact(record)
    }
    nodes.set(key, node)
    nodes.set(packageKey(listing.full_name), node)
    if (!root) checkRequirement(node, required, declared && !pins.has(packageKey(listing.full_name)))
    for (const reference of listing.versionInfo.dependencies) {
      const { fullName, requiredVersion } = parseThunderstoreDependency(reference)
      if (!fullName) continue
      const child = await visit(fullName, requiredVersion)
      // 环上的回边仅校验版本，不能让任务中心的两个安装项互相等待。
      if (child && !node.resolvedDependencies.includes(child.packageInfo.full_name)) {
        node.resolvedDependencies.push(child.packageInfo.full_name)
      }
    }
    finished.add(node)
    order.push(node)
    return node
  }

  await visit(rootName, rootVersion, true)
  return order
}
