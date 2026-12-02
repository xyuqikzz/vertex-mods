import { computed } from 'vue'

// 首次显示后保留宿主，让关闭动画、焦点恢复和仍在进行的操作完成。
export function afterFirstOpen(isOpen) {
  return computed((opened) => opened || Boolean(isOpen()))
}
