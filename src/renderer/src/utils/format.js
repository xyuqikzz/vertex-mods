import { clientI18n } from '../i18n/index.js'

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']
const locale = () => clientI18n.i18n.global.locale.value

export function formatBytes(input, options = {}) {
  if (typeof options === 'number') options = { decimals: options }
  const value = Number(input) * (options.inputUnit === 'KB' ? 1024 : 1)
  if (!Number.isFinite(value) || value < 0) return options.invalid ?? options.empty ?? '0 B'
  if (!value) return options.empty ?? '0 B'
  const minUnit = Math.max(0, BYTE_UNITS.indexOf(options.minUnit || 'B'))
  const maxUnit = Math.max(minUnit, BYTE_UNITS.indexOf(options.maxUnit || 'TB'))
  const index = Math.max(minUnit, Math.min(maxUnit, Math.floor(Math.log(value) / Math.log(1024))))
  const decimals = Math.max(0, Math.min(20, Number(options.decimals ?? (index ? 1 : 0)) || 0))
  const text = new Intl.NumberFormat(options.locale || locale(), {
    useGrouping: false,
    maximumFractionDigits: decimals,
    minimumFractionDigits: Math.min(
      decimals,
      Math.max(0, Number(options.minimumFractionDigits) || 0)
    )
  }).format(value / 1024 ** index)
  return `${text} ${BYTE_UNITS[index]}`
}

// 默认到分钟；原来显示秒的地方传 seconds: true。
export function formatDateTime(value, options = {}) {
  const empty = options.empty ?? '--'
  if (value === null || value === undefined || value === '') return empty
  const numeric = Number(value)
  const input =
    options.autoTimestamp && Number.isFinite(numeric)
      ? numeric < 1e12
        ? numeric * 1000
        : numeric
      : value
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime()) || (options.positiveOnly && date.getTime() <= 0)) {
    return options.invalid ?? empty
  }
  const dateOptions =
    options.dateOptions ||
    (options.kind === 'date'
      ? { year: 'numeric', month: '2-digit', day: '2-digit' }
      : options.kind === 'time'
        ? { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
        : {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            ...(options.seconds ? { second: '2-digit' } : {}),
            hour12: false
          })
  return new Intl.DateTimeFormat(options.locale || locale(), dateOptions).format(date)
}
