import express from 'express';
import pino from 'pino';
import pinoHttp from 'pino-http';
import request from 'supertest';
import { redact } from '../lib/logger';

it('le journal des requêtes ne contient ni jeton ni cookie', async () => {
  let journal = '';
  const logger = pino({ redact }, { write: (ligne: string) => { journal += ligne; } });
  const app = express();
  app.use(pinoHttp({ logger }));
  app.get('/', (_req, res) => { res.cookie('session', 'cookie-sortant').json({}); });

  await request(app).get('/').set('Authorization', 'Bearer jeton-secret').set('Cookie', 'session=cookie-entrant');

  expect(journal).toContain('request completed');
  expect(journal).toContain('[masqué]');
  expect(journal).not.toMatch(/jeton-secret|cookie-entrant|cookie-sortant/);
});
