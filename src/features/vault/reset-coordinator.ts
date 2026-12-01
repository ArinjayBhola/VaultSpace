/** Backend boundary for a destructive cloud reset; metadata is erased last. */
export interface ResetOperations {
  listObjects(): Promise<string[]>;
  abortMultipart(): Promise<void>;
  removeObject(key: string): Promise<void>;
  objectExists(key: string): Promise<boolean>;
  eraseAccount(): Promise<void>;
}
export async function resetCloudData(
  trackedKeys: Iterable<string>,
  operations: ResetOperations,
) {
  await operations.abortMultipart();
  const keys = new Set([...trackedKeys, ...(await operations.listObjects())]);
  for (const key of keys) await operations.removeObject(key);
  for (const key of keys)
    if (await operations.objectExists(key))
      throw new Error('Storage cleanup is incomplete. Retry the reset.');
  if ((await operations.listObjects()).length)
    throw new Error(
      'New storage objects appeared during reset. Stop all upload clients and retry cleanup.',
    );
  await operations.eraseAccount();
}
