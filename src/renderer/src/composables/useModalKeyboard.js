const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(',')

export function useModalKeyboard({ panelRef, isActive, closeOnEsc = () => true, onClose }) {
  function getFocusableElements() {
    if (!panelRef.value) return []
    return Array.from(panelRef.value.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      (element) => !element.hasAttribute('disabled') && element.offsetParent !== null
    )
  }
  function handleKeydown(event) {
    if (!isActive()) return
    if (event.key === 'Escape' && closeOnEsc()) {
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const panel = panelRef.value
    const focusable = getFocusableElements()
    if (!focusable.length) {
      event.preventDefault()
      panel?.focus()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = panel.ownerDocument.activeElement
    if (!panel.contains(active)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    } else if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }
  return { getFocusableElements, handleKeydown }
}
