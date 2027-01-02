import pino from 'pino';

const isProduction = process.env.NODE_ENV === 'production';

// En-têtes qui donnent accès à un compte : jamais dans les journaux.
export const redact = {
  paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
  censor: '[masqué]',
};

export const logger = pino({
  redact,
  level: process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug'),
  ...(isProduction
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
        },
      }),
});
