export async function copyText(text: string): Promise<void> {
  if (window.electronAPI?.clipboard) await window.electronAPI.clipboard.writeText(text);
  else await navigator.clipboard.writeText(text);
}
