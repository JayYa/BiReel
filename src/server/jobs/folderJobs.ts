import type { Job } from '../../shared/types.js';
import { isSameVideoFolderPath } from '../videoFolder/index.js';
export function otherJobsInFolders(jobs: readonly Job[], id: string, folders: readonly Job['output'][]) {
  return jobs.filter(
    (job) =>
      job.id !== id &&
      job.output.videoFolder.trim() &&
      folders.some(
        (folder) => folder.videoFolder.trim() && isSameVideoFolderPath(folder.videoFolder, job.output.videoFolder),
      ),
  );
}
