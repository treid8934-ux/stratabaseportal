import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { compressImage } from './ui.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    // "implicit" lets a login link sent by an admin open on any phone.
    flowType: 'implicit',
  },
});

/** Await a Supabase call and throw its error, so callers can use try/catch. */
export async function q(promise) {
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}

/** Send someone a login email (a link plus a 6-digit code). */
export function sendLoginEmail(email) {
  return q(sb.auth.signInWithOtp({
    email: email.trim().toLowerCase(),
    options: { shouldCreateUser: true, emailRedirectTo: location.origin + '/' },
  }));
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
