import os from 'node:os';
import { config } from '../config.js';

export function getLanIpv4() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      candidates.push({ name, address: address.address });
    }
  }
  const preferred = candidates.find(
    (item) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address) && !/virtual|vmware|vbox|loopback/i.test(item.name)
  );
  return (preferred ?? candidates[0])?.address ?? '127.0.0.1';
}

function isLoopbackHost(hostname) {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname);
}

/** Връща стабилен базов URL, подходящ за QR код от локалната мрежа. */
export function buildBaseUrl(req) {
  if (config.publicUrl) return config.publicUrl;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const protocol = forwardedProto === 'https' ? 'https' : req.protocol || 'http';
  const hostHeader = String(req.headers.host || '');
  let hostname = '';
  let port = String(config.port);
  try {
    const parsed = new URL(`${protocol}://${hostHeader || `localhost:${port}`}`);
    hostname = parsed.hostname;
    if (parsed.port) port = parsed.port;
  } catch {
    hostname = 'localhost';
  }
  if (!hostname || isLoopbackHost(hostname)) {
    hostname = getLanIpv4();
  }
  return `${protocol}://${hostname}:${port}`;
}

export function buildJoinUrl(req) {
  return `${buildBaseUrl(req)}/play`;
}
