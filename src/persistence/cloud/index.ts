// Cloud queries and migrations retain their existing implementation during the
// introduction of the local repository. HTTP dispatch never initializes them in local mode.
export { db as cloudDatabase } from '@/db';
