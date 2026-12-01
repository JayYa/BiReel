import type { Job } from '../shared/types.js';

export interface JobListState {
  readonly jobs: Job[];
  readonly tombstones: ReadonlySet<string>;
}

export type JobListInput =
  | { type: 'snapshot'; jobs: Job[]; revision: number }
  | { type: 'job'; job: Job }
  | { type: 'deleted'; jobId: string };

export const initialJobListState: JobListState = { jobs: [], tombstones: new Set() };

export function reduceJobList(state: JobListState, input: JobListInput): JobListState {
  switch (input.type) {
    case 'snapshot':
      return { ...state, jobs: input.jobs };
    case 'deleted':
      return {
        jobs: state.jobs.filter((job) => job.id !== input.jobId),
        tombstones: new Set(state.tombstones).add(input.jobId),
      };
    case 'job':
      return applyJob(state, input.job);
  }
}

function applyJob(state: JobListState, incoming: Job): JobListState {
  if (state.tombstones.has(incoming.id)) {
    return state;
  }
  const local = state.jobs.find((job) => job.id === incoming.id);
  if (!local) {
    return { ...state, jobs: [incoming, ...state.jobs] };
  }
  if (local.revision >= incoming.revision) {
    return state;
  }
  return { ...state, jobs: state.jobs.map((job) => (job === local ? incoming : job)) };
}

export function selectJobs(state: JobListState): Job[] {
  return state.jobs;
}
