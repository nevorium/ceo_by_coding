/**
 * @fileoverview CloudSaveSystem — Handles Supabase Auth/Database saves and Upstash Redis backups.
 * If credentials are missing, falls back gracefully to offline local storage.
 */
import { createClient } from '@supabase/supabase-js';
import { Redis } from '@upstash/redis';
import { derivePasswordKey } from '../utils/passwordKey.js';

/** Harus sama dengan constraint di supabase/migrations. */
const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;

const AUTH_ERROR_MESSAGES = {
  invalid_credentials: 'Email/username atau password salah.',
  email_not_confirmed: 'Email belum dikonfirmasi. Cek inbox kamu dulu.',
  user_already_exists: 'Email sudah terdaftar. Silakan login.',
  email_exists: 'Email sudah terdaftar. Silakan login.',
  over_request_rate_limit: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.',
  over_email_send_rate_limit: 'Terlalu banyak email terkirim. Tunggu sebentar lalu coba lagi.',
  // SMTP bawaan Supabase hanya mengirim ke anggota tim project.
  email_address_not_authorized: 'Supabase tidak bisa kirim email ke alamat ini. Matikan "Confirm email" atau pasang SMTP sendiri.',
  unexpected_failure: 'Server gagal memproses. Kalau sedang daftar, username mungkin sudah dipakai.',
  PGRST202: 'Database belum disiapkan: jalankan SQL di folder supabase/migrations.',
};

/** Pesan error auth yang bisa dibaca pemain. */
export function authErrorMessage(error) {
  return AUTH_ERROR_MESSAGES[error?.code] || error?.message || 'Terjadi kesalahan.';
}

export default class CloudSaveSystem {
  constructor() {
    this.supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
    this.supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
    this.redisUrl = import.meta.env.VITE_UPSTASH_REDIS_REST_URL || '';
    this.redisToken = import.meta.env.VITE_UPSTASH_REDIS_REST_TOKEN || '';

    this.supabase = null;
    this.redis = null;

    this.initClients();
  }

  /** Check environment variables and initialize clients */
  initClients() {
    if (this.supabaseUrl && this.supabaseAnonKey) {
      try {
        this.supabase = createClient(this.supabaseUrl, this.supabaseAnonKey);
        console.log('☁️ Supabase client initialized.');
      } catch (err) {
        console.error('Supabase initialization failed:', err);
      }
    } else {
      console.warn('⚠️ Supabase URL or Anon Key missing. Cloud Save/Auth will be disabled.');
    }

    if (this.redisUrl && this.redisToken) {
      try {
        this.redis = new Redis({
          url: this.redisUrl,
          token: this.redisToken,
        });
        console.log('🚀 Upstash Redis client initialized.');
      } catch (err) {
        console.error('Redis initialization failed:', err);
      }
    } else {
      console.warn('⚠️ Upstash Redis REST URL or Token missing. Redis caching will be disabled.');
    }
  }

  /** Whether cloud backup features are configured */
  isConfigured() {
    return this.supabase !== null;
  }

  /* ================================================================
   *  AUTHENTICATION
   * ================================================================ */

  /** Listen for authorization state changes */
  onAuthStateChange(callback) {
    if (!this.supabase) return;
    this.supabase.auth.onAuthStateChange((event, session) => {
      callback(event, session);
    });
  }

  /** Get the current logged-in user */
  async getCurrentUser() {
    if (!this.supabase) return null;
    const { data: { user }, error } = await this.supabase.auth.getUser();
    if (error) return null;
    return user;
  }

  /**
   * Daftar akun baru dengan email, username, dan password.
   * `data.session` kosong berarti Supabase masih menunggu konfirmasi email.
   */
  async signUp({ email, username, password }) {
    if (!this.supabase) throw new Error('Cloud Save is not configured.');

    const cleanEmail = email.trim().toLowerCase();
    const cleanUsername = username.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(cleanEmail)) {
      throw new Error('Masukkan alamat email yang valid.');
    }
    if (!USERNAME_PATTERN.test(cleanUsername)) {
      throw new Error('Username 3–20 karakter: huruf, angka, atau garis bawah (_).');
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password minimal ${MIN_PASSWORD_LENGTH} karakter.`);
    }

    const { data: available, error: lookupError } = await this.supabase
      .rpc('is_username_available', { p_username: cleanUsername });
    if (lookupError) throw lookupError;
    if (!available) throw new Error('Username sudah dipakai, pilih yang lain.');

    const { data, error } = await this.supabase.auth.signUp({
      email: cleanEmail,
      password: await derivePasswordKey(password),
      options: { data: { username: cleanUsername } },
    });
    if (error) throw error;
    // Kalau "Confirm email" aktif, email yang sudah terdaftar dibalas user tanpa identities.
    if (data.user?.identities?.length === 0) throw new Error('Email sudah terdaftar. Silakan login.');
    return data;
  }

  /** Login dengan email ATAU username, plus password. */
  async signIn(identifier, password) {
    if (!this.supabase) throw new Error('Cloud Save is not configured.');

    let email = identifier.trim().toLowerCase();
    const passwordKey = await derivePasswordKey(password);

    if (!email.includes('@')) {
      // Server hanya membalas email kalau password cocok.
      const { data, error } = await this.supabase
        .rpc('email_for_username_login', { p_username: email, p_password_key: passwordKey });
      if (error) throw error;
      if (!data) throw Object.assign(new Error('Invalid login credentials'), { code: 'invalid_credentials' });
      email = data;
    }

    const { data, error } = await this.supabase.auth.signInWithPassword({ email, password: passwordKey });
    if (error) throw error;
    return data;
  }

  /** Trigger Supabase Google OAuth sign in */
  async signInWithGoogle() {
    if (!this.supabase) throw new Error('Cloud Save is not configured.');

    const { data, error } = await this.supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + '/',
      }
    });

    if (error) throw error;
    return data;
  }

  /** Sign out */
  async signOut() {
    if (!this.supabase) return;
    const { error } = await this.supabase.auth.signOut();
    if (error) throw error;
  }

  /* ================================================================
   *  SAVE & LOAD SYNC
   * ================================================================ */

  /** Backup profile and scripts to Supabase and cache in Redis */
  async backupSave(profileData, scriptsData) {
    if (!this.supabase) throw new Error('Supabase is not configured.');

    const user = await this.getCurrentUser();
    if (!user) throw new Error('User is not logged in.');

    const payload = {
      user_id: user.id,
      profile_data: profileData,
      scripts_data: scriptsData,
      updated_at: new Date().toISOString(),
    };

    // 1. Save to Supabase public.user_saves (Primary SQL DB)
    const { error } = await this.supabase
      .from('user_saves')
      .upsert(payload);

    if (error) throw error;

    // 2. Cache to Upstash Redis (High-speed Key-Value Cache backup)
    if (this.redis) {
      try {
        await this.redis.set(`user:saves:${user.id}`, payload);
      } catch (redisErr) {
        console.warn('Upstash Redis sync failed (caching fallback to Supabase only):', redisErr);
      }
    }

    return true;
  }

  /** Restore profile and scripts from Upstash Redis or Supabase */
  async restoreSave() {
    if (!this.supabase) throw new Error('Supabase is not configured.');

    const user = await this.getCurrentUser();
    if (!user) throw new Error('User is not logged in.');

    let save = null;

    // 1. Attempt Upstash Redis lookup first for faster retrieval
    if (this.redis) {
      try {
        save = await this.redis.get(`user:saves:${user.id}`);
      } catch (redisErr) {
        console.warn('Upstash Redis load failed, falling back to Supabase:', redisErr);
      }
    }

    // 2. Fallback to Supabase Database query
    if (!save) {
      const { data, error } = await this.supabase
        .from('user_saves')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (error) throw error;
      if (data) save = data;
    }

    return save;
  }
}
