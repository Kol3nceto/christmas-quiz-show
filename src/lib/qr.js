import QRCode from 'qrcode';
import { buildJoinUrl } from './network.js';
import { config } from '../config.js';

const dataCache = new Map();
const pngCache = new Map();

const QR_OPTIONS = {
  errorCorrectionLevel: 'M',
  margin: 2,
  width: 720,
  color: {
    dark: '#081530',
    light: '#ffffff'
  }
};

function remember(cache, key, value) {
  if (cache.size > 8) cache.clear();
  cache.set(key, value);
  return value;
}

export async function getJoinInfo(req) {
  const joinUrl = buildJoinUrl(req);
  let qrDataUrl = dataCache.get(joinUrl);
  if (!qrDataUrl) {
    qrDataUrl = remember(dataCache, joinUrl, await QRCode.toDataURL(joinUrl, QR_OPTIONS));
  }
  return {
    joinUrl,
    qrDataUrl,
    eventName: config.eventName
  };
}

export async function getQrPng(req) {
  const joinUrl = buildJoinUrl(req);
  let png = pngCache.get(joinUrl);
  if (!png) {
    png = remember(pngCache, joinUrl, await QRCode.toBuffer(joinUrl, QR_OPTIONS));
  }
  return { joinUrl, png };
}
