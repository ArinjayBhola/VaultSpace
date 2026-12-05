import type { InfiniteData } from '@tanstack/react-query';
import type { FileResponse, VaultFile } from '@/types';

export type FileQueryData = FileResponse | InfiniteData<FileResponse>;
export function mapFileQuery(
  data: FileQueryData | undefined,
  map: (file: VaultFile) => VaultFile,
): FileQueryData | undefined {
  if (!data) return data;
  if ('pages' in data)
    return {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        files: page.files.map(map),
      })),
    };
  return { ...data, files: data.files.map(map) };
}
export function mergeFilePages(
  pages: FileResponse[],
): FileResponse | undefined {
  if (!pages.length) return undefined;
  const files = new Map<string, VaultFile>();
  const folders = new Map<string, FileResponse['folders'][number]>();
  for (const page of pages) {
    for (const file of page.files)
      if (!files.has(file.id)) files.set(file.id, file);
    for (const folder of page.folders)
      if (!folders.has(folder.id)) folders.set(folder.id, folder);
  }
  return {
    ...pages[0],
    files: [...files.values()],
    folders: [...folders.values()],
  };
}
