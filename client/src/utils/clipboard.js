export async function copyToClipboard(text) {
  if (!text) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand below for insecure contexts or restricted browsers
    }
  }

  const prevFocused = typeof document !== 'undefined' ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  try {
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '0';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    textarea.style.fontSize = '16px';
    textarea.style.userSelect = 'text';
    textarea.style.webkitUserSelect = 'text';
    document.body.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (prevFocused && typeof prevFocused.focus === 'function') {
      try {
        prevFocused.focus({ preventScroll: true });
      } catch {
        // Ignore focus restoration failure
      }
    }
  }
}
