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
  if (typeof EventSource !== 'undefined') {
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

  let closed = false;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = async () => {
    if (closed) return;
    try {
      const response = await fetch(eventsUrl, {
        headers: { Accept: 'text/event-stream' },
      });
      if (closed) {
        await response.body?.cancel().catch(() => {});
        return;
      }
      if (!response.ok || !response.body) {
        throw new Error(`SSE HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      activeReader = reader;
      const decoder = new TextDecoder();
      let buffer = '';

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const dataLines = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trim());
          if (dataLines.length === 0) continue;
          const parsed = parseSseData(dataLines.join('\n'));
          if (parsed && !closed) {
            onEvent(parsed);
          }
        }
      }
    } catch {
    } finally {
      activeReader = null;
    }

    if (!closed) {
      reconnectTimer = setTimeout(() => {
        void connect();
      }, 300);
    }
  };

  void connect();

  return () => {
    closed = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    void activeReader?.cancel().catch(() => {});
    activeReader = null;
  };
}
