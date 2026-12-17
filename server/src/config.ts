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
  cloudflareTurnKeyId?: string;
  cloudflareTurnApiToken?: string;
}

function appendTurnGroup(
  iceServers: IceServerConfig[],
  rawUrls: string | undefined,
  username: string | undefined,
  credential: string | undefined,
): void {
  if (!rawUrls) return;
  const turnUrls = rawUrls
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const url of turnUrls) {
    iceServers.push({
      urls: url,
      username: username || undefined,
      credential: credential || undefined,
    });
  }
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
  const cloudflareTurnKeyId = process.env.CLOUDFLARE_TURN_KEY_ID?.trim() || undefined;
  const cloudflareTurnApiToken = process.env.CLOUDFLARE_TURN_API_TOKEN?.trim() || undefined;

  appendTurnGroup(iceServers, process.env.TURN_URL, process.env.TURN_USERNAME, process.env.TURN_CREDENTIAL);
  appendTurnGroup(iceServers, process.env.TURN_URL_2, process.env.TURN_USERNAME_2, process.env.TURN_CREDENTIAL_2);

  return {
    port,
    corsOrigins,
    iceServers,
    meteredDomain,
    meteredApiKey,
    cloudflareTurnKeyId,
    cloudflareTurnApiToken,
  };
}
