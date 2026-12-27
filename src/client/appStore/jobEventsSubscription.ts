import { isAppSseEvent } from '../../shared/payloadGuards.js';
import type { AppSseEvent } from '../../shared/types.js';

function parseSseData(raw: string): AppSseEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isAppSseEvent(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function subscribeToJobEvents(eventsUrl: string, onEvent: (event: AppSseEvent) => void): () => void {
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
  source.addEventListener('tool_update', handleMessage);

  return () => {
    source.removeEventListener('snapshot', handleMessage);
    source.removeEventListener('job_updated', handleMessage);
    source.removeEventListener('job_deleted', handleMessage);
    source.removeEventListener('tool_update', handleMessage);
    source.close();
  };
}
