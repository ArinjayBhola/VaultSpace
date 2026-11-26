// The extension is displayed separately by editors and never sent as editable text.
export function splitFileName(value: string, preserveExtension = true) {
  if (!preserveExtension) return { baseName: value, extension: '' };
  const index = value.lastIndexOf('.');
  return index > 0 && index < value.length - 1
    ? { baseName: value.slice(0, index), extension: value.slice(index) }
    : { baseName: value, extension: '' };
}
export function withFileExtension(
  currentName: string,
  baseName: string,
  preserveExtension = true,
) {
  return (
    baseName.trim() + splitFileName(currentName, preserveExtension).extension
  );
}
