export function useDropdownMenuKeyboard({ menuRef, close, getItems, restoreOnTab = true }) {
  return function handleMenuKeydown(event) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault()
      close(event.key === 'Escape' || restoreOnTab)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const entries = getItems
      ? getItems()
      : [...(menuRef.value?.querySelectorAll('button:not(:disabled)') || [])]
    if (!entries.length) return
    const index = entries.indexOf(menuRef.value.ownerDocument.activeElement)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? entries.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length
    entries[next]?.focus()
  }
}
