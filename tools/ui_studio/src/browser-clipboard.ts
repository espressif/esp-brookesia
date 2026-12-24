function copyTextUsingSelection(text: string): boolean {
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false;
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    previousFocus?.focus({ preventScroll: true });
  }
}

export async function copyTextToClipboard(
  text: string,
  canCopy: () => boolean = () => true,
): Promise<boolean> {
  if (!canCopy()) return false;
  let timer: number | undefined;
  let copied = false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      copied = await Promise.race([
        navigator.clipboard.writeText(text).then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          timer = window.setTimeout(() => resolve(false), 1000);
        }),
      ]);
    } catch {
      // Clipboard access can be denied before a promise is returned.
    } finally {
      window.clearTimeout(timer);
    }
  }
  if (!canCopy()) return false;
  return copied || copyTextUsingSelection(text);
}
