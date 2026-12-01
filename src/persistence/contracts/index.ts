/** Records and metadata live exclusively inside the encrypted database. */
export interface Entity {
  id: string;
}
export interface EntityRepository {
  get<T extends Entity>(kind: string, id: string): T | undefined;
  list<T extends Entity>(kind: string): T[];
  put<T extends Entity>(kind: string, value: T): void;
  remove(kind: string, id: string): void;
  transaction<T>(work: () => T): T;
}
