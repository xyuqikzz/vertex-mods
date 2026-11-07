// Ant Design Vue 组件的颜色跟随 vertex-ui token（component/vertex-ui/styles.scss），
// 避免 a-button、a-switch、a-progress、a-tabs 等落回 antd 默认蓝 #1677ff。
// antd 需要具体色值来计算 hover / active 色阶，所以在挂载前读取 CSS 变量的计算值；
// 读不到（或不是 #rrggbb）时使用与 token 相同的兜底值。
const TOKEN_SOURCES = {
  colorPrimary: ['--color-accent', '#0a96ff'],
  colorInfo: ['--color-info', '#0284c7'],
  colorSuccess: ['--color-success', '#16a34a'],
  colorWarning: ['--color-warning', '#d97706'],
  colorError: ['--color-danger', '#dc2626'],
  colorText: ['--color-text', '#151922'],
  colorTextSecondary: ['--color-text-muted', '#667085'],
  colorBorder: ['--color-border', '#d9e0e8'],
  colorBgContainer: ['--color-surface', '#ffffff']
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i

function readCssColor(styles, name, fallback) {
  const value = styles?.getPropertyValue(name)?.trim() || ''
  return HEX_COLOR.test(value) ? value : fallback
}

export function buildAntDesignTheme() {
  const styles =
    typeof window !== 'undefined' && typeof document !== 'undefined'
      ? window.getComputedStyle(document.documentElement)
      : null
  const token = {}
  for (const [key, [name, fallback]] of Object.entries(TOKEN_SOURCES)) {
    token[key] = readCssColor(styles, name, fallback)
  }
  token.colorLink = token.colorPrimary
  return { token }
}
