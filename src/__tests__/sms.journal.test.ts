import { sendSms } from '../lib/sms';

it('en production, un SMS non envoyé ne laisse ni code ni numéro dans les journaux', async () => {
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const ecrits: string[] = [];
  const noter = (...a: unknown[]) => { ecrits.push(a.join(' ')); };
  const log = jest.spyOn(console, 'log').mockImplementation(noter);
  const warn = jest.spyOn(console, 'warn').mockImplementation(noter);
  try {
    expect(await sendSms({ to: '+22670000000', message: 'Code : 123456' })).toBe(false);
  } finally {
    process.env.NODE_ENV = env;
    log.mockRestore();
    warn.mockRestore();
  }
  expect(ecrits).toHaveLength(1);
  expect(ecrits[0]).not.toMatch(/123456|70000000/);
});
