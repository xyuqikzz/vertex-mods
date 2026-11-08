// 启动参数：数组逐项去空白并丢掉空项；单个字符串当作一项；其他空值返回空数组。
export function normalizeLaunchArgumentList(value = []) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item ?? '').trim()).filter(Boolean)
  }
  const text = String(value ?? '').trim()
  return text ? [text] : []
}
