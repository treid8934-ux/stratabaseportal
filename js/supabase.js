import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { compressImage } from './ui.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

/** Await a Supabase call and throw its error, so callers can use try/catch. */
export async function q(promise) {
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}

/** Short-lived viewing links for private photos: { path: url }. */
export async function signedUrls(bucket, paths) {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return {};
  const { data, error } = await sb.storage.from(bucket).createSignedUrls(list, 60 * 60);
  if (error) return {};
  const out = {};
  for (const row of data || []) if (row.signedUrl) out[row.path] = row.signedUrl;
  return out;
}

/** Shrink a photo on the phone, then upload it to a private bucket. */
export async function uploadPhoto(bucket, folder, file) {
  const blob = await compressImage(file);
  const path = `${folder}/${crypto.randomUUID()}.jpg`;
  await q(sb.storage.from(bucket).upload(path, blob, { contentType: 'image/jpeg', upsert: false }));
  return path;
}

export function removePhotos(bucket, paths) {
  if (!paths.length) return Promise.resolve();
  return q(sb.storage.from(bucket).remove(paths));
}

/** Call one of our Supabase server functions as the logged-in user. */
export async function callFunction(name, body) {
  const { data: { session } } = await sb.auth.getSession();
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: key } = await import('./config.js');
  let res;
  try {
    res = await fetch(`${url}/functions/v1/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: key, Authorization: `Bearer ${session?.access_token || key}` },
      body: JSON.stringify(body),
    });
  } catch { throw new Error('No connection. Check your signal and try again.'); }
  let out = {};
  try { out = await res.json(); } catch {}
  if (!res.ok) throw new Error(out.error || `Something went wrong (${res.status}).`);
  return out;
}

let emailStatusCache = null;
/** { configured, from } — is hub email connected? (cached per page load) */
export async function emailStatus() {
  if (!emailStatusCache) {
    emailStatusCache = callFunction('send-email', { type: 'status' }).catch(() => ({ configured: false, from: null }));
  }
  return emailStatusCache;
}
