import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DESKTOP_ROOT = path.resolve(__dirname, '..');

function resolveRepoRoot() {
  const candidates = [
    path.resolve(DESKTOP_ROOT, '..'),
    // When packaged inside desktop/dist/win-unpacked/resources/app.asar/src
    path.resolve(process.execPath, '..', '..', '..', '..'),
    path.join(os.homedir(), 'Desktop', 'kevin-os'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'web', '.env.local')) || fs.existsSync(path.join(dir, 'desktop', 'package.json'))) {
      return dir;
    }
  }
  return path.resolve(DESKTOP_ROOT, '..');
}

export const REPO_ROOT = resolveRepoRoot();

function loadEnvFile(filePath) {
  const env = {};
  try {
    if (!fs.existsSync(filePath)) return env;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      env[key] = val;
    }
  } catch {
    // ignore missing/unreadable env
  }
  return env;
}

const webEnv = loadEnvFile(path.join(REPO_ROOT, 'web', '.env.local'));
const desktopEnv = loadEnvFile(path.join(REPO_ROOT, 'desktop', '.env'));
const bridgeEnv = loadEnvFile(path.join(REPO_ROOT, 'anki-bridge', '.env'));

export function getConfig(key, fallback = '') {
  return process.env[key] || desktopEnv[key] || bridgeEnv[key] || webEnv[key] || fallback;
}

export const USE_DEV_LOCAL = process.argv.includes('--dev');
export const KEVIN_OS_URL = (
  USE_DEV_LOCAL
    ? 'http://127.0.0.1:3000'
    : getConfig('KEVIN_OS_URL', 'https://kevin-os-xr4m.vercel.app')
).replace(/\/$/, '');

function resolveDefaultOneDriveSchulichRoot() {
  const candidates = [
    path.join(os.homedir(), 'OneDrive - The University of Western Ontario', 'Schulich Medicine'),
    // Modern macOS OneDrive File Provider path
    path.join(os.homedir(), 'Library', 'CloudStorage', 'OneDrive-TheUniversityofWesternOntario', 'Schulich Medicine'),
    path.join(os.homedir(), 'Library', 'CloudStorage', 'OneDrive - The University of Western Ontario', 'Schulich Medicine'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

export const ONEDRIVE_SCHULICH_ROOT = getConfig(
  'ONEDRIVE_SCHULICH_ROOT',
  resolveDefaultOneDriveSchulichRoot()
);

export const ELENTRA_BASE_URL = getConfig('ELENTRA_BASE_URL', 'https://elentra.schulich.uwo.ca');
export const PANOPTO_HOST_HINT = getConfig('PANOPTO_HOST_HINT', 'uwo.ca.panopto.com');
export const ANKICONNECT_URL = getConfig('ANKICONNECT_URL', 'http://127.0.0.1:8765');
export const DEVICE_ID = `${os.hostname()}-${process.platform}-desktop`;
export const BRIDGE_VERSION = '2.1.0-desktop-direct';
export const TIMEZONE = 'America/New_York';
export const SUPABASE_URL = (getConfig('NEXT_PUBLIC_SUPABASE_URL') || getConfig('SUPABASE_URL')).replace(/\/+$/, '');
export const SUPABASE_SERVICE_ROLE_KEY = getConfig('SUPABASE_SERVICE_ROLE_KEY');

export function computeBridgeToken() {
  const explicit = getConfig('ANKI_BRIDGE_SECRET').trim();
  if (explicit) return explicit;
  const seed =
    getConfig('SUPABASE_SERVICE_ROLE_KEY').trim() ||
    getConfig('GOOGLE_PRIVATE_KEY').trim() ||
    'kevin-os-local-anki-bridge';
  return crypto.createHash('sha256').update(`kevin-os-anki-bridge-v1:${seed}`).digest('hex');
}

export const BRIDGE_TOKEN = computeBridgeToken();
