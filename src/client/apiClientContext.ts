import { createContext, useContext } from 'react';
import type { BiReelApiClient } from './api.js';

export const ApiClientContext = createContext<BiReelApiClient | null>(null);

export function useApiClient(): BiReelApiClient {
  const client = useContext(ApiClientContext);
  if (!client) throw new Error('useApiClient must be called inside ApiClientProvider');
  return client;
}
