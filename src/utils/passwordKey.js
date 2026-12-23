/**
 * Password dipakai sebagai KUNCI untuk meng-hash dirinya sendiri.
 *
 * Browser menjalankan PBKDF2-HMAC-SHA256 dengan password sebagai kunci HMAC dan
 * hanya hasilnya yang dikirim ke Supabase. Supabase Auth meng-hash hasil itu lagi
 * dengan bcrypt (salt acak per user) sebelum disimpan, jadi password asli tidak
 * pernah dikirim ataupun disimpan.
 *
 * JANGAN ubah SALT, ITERATIONS, atau PREFIX setelah ada akun terdaftar:
 * semua password lama jadi tidak cocok.
 */
const SALT = 'droneharvest:password:v1';
const ITERATIONS = 600_000;
// Penanda versi skema; sekaligus memenuhi aturan huruf besar/kecil/angka/simbol di Supabase.
const PREFIX = 'Dh1$';

/**
 * @param {string} password - Password asli yang diketik pemain.
 * @returns {Promise<string>} Kunci turunan yang aman dikirim sebagai "password" ke Supabase.
 */
export async function derivePasswordKey(password) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Login butuh koneksi HTTPS (atau localhost).');

  const encoder = new TextEncoder();
  const key = await subtle.importKey('raw', encoder.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(SALT), iterations: ITERATIONS },
    key,
    256,
  );
  const base64 = btoa(String.fromCharCode(...new Uint8Array(bits)));
  return PREFIX + base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
