import type { ReactNode } from 'react';
import type { BiReelApiClient } from './api.js';
import { ApiClientContext } from './apiClientContext.js';

export function ApiClientProvider({ client, children }: { client: BiReelApiClient; children: ReactNode }) {
  return <ApiClientContext value={client}>{children}</ApiClientContext>;
}
