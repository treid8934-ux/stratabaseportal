// Fill these in from Supabase: Project Settings → API.
// Both values are safe to be public — the database rules (Row Level
// Security) are what protect the data, not these keys.
export const SUPABASE_URL = 'https://vjrmexyspdmbkqlagviz.supabase.co';
export const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZqcm1leHlzcGRtYmtxbGFndml6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMjExODMsImV4cCI6MjExMTY5NzE4M30.ckWDIFUz6tP5Is0-Ip3KCYUNnfjpodc-f0sgSf0afLo';

export const BUSINESS_NAME = 'Strata Base';
export const APP_NAME = 'Trades Hub';

// Warn about trade insurance this many days before it expires.
export const INSURANCE_WARNING_DAYS = 30;
// Warn about time-limited access this many days before it ends.
export const ACCESS_WARNING_DAYS = 7;
