import type { Express, Request, Response } from 'express';
import type { CustomTermsResponse } from '../shared/types.js';
import { customTermInputOf, customTermsVersionOf, type CustomTermsStore } from './customTermsStore.js';
import { readRecord } from './record.js';

function termIdOf(req: Request): string {
  return typeof req.params.id === 'string' ? req.params.id : '';
}

export function registerCustomTermsRoutes(expressApp: Express, store: CustomTermsStore): void {
  expressApp.get('/api/custom-terms', async (_req: Request, res: Response<CustomTermsResponse>) => {
    res.json(await store.list());
  });

  expressApp.post('/api/custom-terms', async (req: Request, res: Response<CustomTermsResponse>) => {
    const body = readRecord(req.body);
    res.json(await store.add(customTermsVersionOf(body.version), customTermInputOf(body.term)));
  });

  expressApp.put('/api/custom-terms/:id', async (req: Request, res: Response<CustomTermsResponse>) => {
    const body = readRecord(req.body);
    res.json(await store.update(customTermsVersionOf(body.version), termIdOf(req), customTermInputOf(body.term)));
  });

  expressApp.delete('/api/custom-terms/:id', async (req: Request, res: Response<CustomTermsResponse>) => {
    const body = readRecord(req.body);
    res.json(await store.remove(customTermsVersionOf(body.version), termIdOf(req)));
  });
}
