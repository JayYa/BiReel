import type { JobSseEvent } from '../shared/types.js';

function parseSseData(raw: string): JobSseEvent | null {
  try {
    const parsed = JSON.parse(raw) as Partial<JobSseEvent>;
    if (
      parsed &&
      (parsed.type === 'snapshot' || parsed.type === 'job_updated' || parsed.type === 'job_deleted')
    ) {
      return parsed as JobSseEvent;
    }
    return null;
  } catch {
    return null;
  }
}

export function subscribeToJobEvents(
  eventsUrl: string,
  onEvent: (event: JobSseEvent) => void,
): () => void {
  const source = new EventSource(eventsUrl);
  const handleMessage = (ev: MessageEvent<string>) => {
    const parsed = parseSseData(ev.data);
    if (parsed) {
      onEvent(parsed);
    }
  };
  source.addEventListener('snapshot', handleMessage as EventListener);
  source.addEventListener('job_updated', handleMessage as EventListener);
  source.addEventListener('job_deleted', handleMessage as EventListener);

  return () => {
    source.removeEventListener('snapshot', handleMessage as EventListener);
    source.removeEventListener('job_updated', handleMessage as EventListener);
    source.removeEventListener('job_deleted', handleMessage as EventListener);
    source.close();
  };
}
