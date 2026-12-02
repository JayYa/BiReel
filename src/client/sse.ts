import { isJobSseEvent } from '../shared/payloadGuards.js';
import type { JobSseEvent } from '../shared/types.js';

function parseSseData(raw: string): JobSseEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isJobSseEvent(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function subscribeToJobEvents(
  eventsUrl: string,
  onEvent: (event: JobSseEvent) => void,
): () => void {
  const source = new EventSource(eventsUrl);
  const handleMessage = (ev: Event) => {
    if (!('data' in ev) || typeof ev.data !== 'string') {
      return;
    }
    const parsed = parseSseData(ev.data);
    if (parsed) {
      onEvent(parsed);
    }
  };
  source.addEventListener('snapshot', handleMessage);
  source.addEventListener('job_updated', handleMessage);
  source.addEventListener('job_deleted', handleMessage);

  return () => {
    source.removeEventListener('snapshot', handleMessage);
    source.removeEventListener('job_updated', handleMessage);
    source.removeEventListener('job_deleted', handleMessage);
    source.close();
  };
}
