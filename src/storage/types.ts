export type ObjectMetadata = { size: number; etag: string; mime: string };
export type ObjectRead = ObjectMetadata & {
  stream: ReadableStream<Uint8Array>;
  contentRange?: string;
};
export interface ObjectStorage {
  head(key: string): Promise<ObjectMetadata>;
  read(key: string, range?: string): Promise<ObjectRead>;
  write(
    key: string,
    body: AsyncIterable<Uint8Array>,
    mime: string,
    size: number,
  ): Promise<void>;
  remove(key: string): Promise<void>;
}
