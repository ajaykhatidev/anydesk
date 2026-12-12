import dotenv from 'dotenv';

dotenv.config();

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface ServerConfig {
  port: number;
  corsOrigins: string[] | '*';
  iceServers: IceServerConfig[];
  meteredDomain?: string;
  meteredApiKey?: string;
}

export function loadConfig(): ServerConfig {
  const port = Number.parseInt(process.env.PORT ?? '4000', 10) || 4000;
  const rawOrigin = (process.env.CORS_ORIGIN ?? '*').trim();
  const corsOrigins =
    rawOrigin === '*'
      ? '*'
      : rawOrigin
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);

  const iceServers: IceServerConfig[] = [
    { urls: process.env.STUN_URL || 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun.relay.metered.ca:80' },
  ];

  const meteredDomain = process.env.METERED_DOMAIN?.trim() || undefined;
  const meteredApiKey = process.env.METERED_API_KEY?.trim() || undefined;

  if (process.env.TURN_URL) {
    const turnUrls = process.env.TURN_URL.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    for (const url of turnUrls) {
      iceServers.push({
        urls: url,
        username: process.env.TURN_USERNAME || undefined,
        credential: process.env.TURN_CREDENTIAL || undefined,
      });
    }
  } else if (!meteredDomain || !meteredApiKey) {
    // Temporary testing fallback — move to Render env vars and rotate credential after testing
    const fallbackTurns = [
      'turn:global.relay.metered.ca:80',
      'turn:global.relay.metered.ca:80?transport=tcp',
      'turn:global.relay.metered.ca:443',
      'turns:global.relay.metered.ca:443?transport=tcp',
    ];
    for (const url of fallbackTurns) {
      iceServers.push({
        urls: url,
        username: '978bb80d09626dec9b9f97cb',
        credential: 'ec0kuZn6Md5RHLPs',
      });
    }
  }

  return { port, corsOrigins, iceServers, meteredDomain, meteredApiKey };
}
