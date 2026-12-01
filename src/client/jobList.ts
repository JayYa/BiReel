import type { Job } from '../shared/types.js';

export interface JobListState {
  readonly jobs: Job[];
}

export type JobListInput =
  | { type: 'snapshot'; jobs: Job[]; revision: number }
  | { type: 'job'; job: Job }
  | { type: 'deleted'; jobId: string };

export const initialJobListState: JobListState = { jobs: [] };

export function reduceJobList(state: JobListState, input: JobListInput): JobListState {
  switch (input.type) {
    case 'snapshot':
      return { jobs: input.jobs };
    case 'deleted':
      return { jobs: state.jobs.filter((job) => job.id !== input.jobId) };
    case 'job':
      return applyJob(state, input.job);
  }
}

function applyJob(state: JobListState, incoming: Job): JobListState {
  const local = state.jobs.find((job) => job.id === incoming.id);
  if (!local) {
    return { jobs: [incoming, ...state.jobs] };
  }
  if (local.revision >= incoming.revision) {
    return state;
  }
  return { jobs: state.jobs.map((job) => (job === local ? incoming : job)) };
}

export function selectJobs(state: JobListState): Job[] {
  return state.jobs;
}
