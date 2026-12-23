import test from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import CloudSaveSystem, { authErrorMessage } from '../src/systems/CloudSaveSystem.js';
import { derivePasswordKey } from '../src/utils/passwordKey.js';

const PASSWORD = 'rahasia-banget-123';
/** Implementasi pembanding (node:crypto): password = kunci HMAC pada PBKDF2. */
const keyOf = (password) =>
  `Dh1$${pbkdf2Sync(password.normalize('NFKC'), 'droneharvest:password:v1', 600_000, 32, 'sha256').toString('base64url')}`;

/**
 * Supabase tiruan di memori: `accounts` = { email: passwordTersimpan },
 * `usernames` = { username: email }.
 */
function createCloud({ accounts = {}, usernames = {} } = {}) {
  const calls = [];
  const invalid = { data: { user: null, session: null }, error: { code: 'invalid_credentials', message: 'Invalid login credentials' } };
  const supabase = {
    rpc: async (fn, args) => {
      calls.push([fn, args]);
      if (fn === 'is_username_available') return { data: !(args.p_username in usernames), error: null };
      const email = usernames[args.p_username];
      return { data: email && accounts[email] === args.p_password_key ? email : null, error: null };
    },
    auth: {
      signUp: async (body) => {
        calls.push(['signUp', body]);
        if (body.email in accounts) return { data: { user: { identities: [] }, session: null }, error: null };
        accounts[body.email] = body.password;
        usernames[body.options.data.username] = body.email;
        return { data: { user: { email: body.email, identities: [{}] }, session: {} }, error: null };
      },
      signInWithPassword: async ({ email, password }) => {
        calls.push(['signInWithPassword', { email, password }]);
        if (accounts[email] !== password) return invalid;
        return { data: { user: { email }, session: {} }, error: null };
      },
    },
  };
  const cloud = Object.assign(Object.create(CloudSaveSystem.prototype), { supabase });
  return { cloud, accounts, calls, sent: () => JSON.stringify(calls) };
}

test('kunci password: PBKDF2 dengan password sebagai kunci, hasilnya bukan password asli', async () => {
  const key = await derivePasswordKey(PASSWORD);
  assert.equal(key, keyOf(PASSWORD));
  assert.equal(key, await derivePasswordKey(PASSWORD), 'deterministik');
  assert.notEqual(key, await derivePasswordKey(`${PASSWORD}!`));
  assert.ok(!key.includes(PASSWORD));
  assert.ok(Buffer.byteLength(key) <= 72, 'bcrypt hanya membaca 72 byte pertama');
});

test('daftar: email + username + password, yang dikirim hanya kunci turunan', async () => {
  const { cloud, accounts, calls, sent } = createCloud();
  await cloud.signUp({ email: ' Budi@Example.com ', username: 'Budi_01', password: PASSWORD });

  assert.equal(accounts['budi@example.com'], keyOf(PASSWORD));
  const signUp = calls.find(([name]) => name === 'signUp')[1];
  assert.deepEqual(signUp.options.data, { username: 'budi_01' });
  assert.ok(!sent().includes(PASSWORD), 'password asli tidak boleh terkirim');
});

test('daftar: menolak input tidak valid, username dipakai, dan email terdaftar', async () => {
  const { cloud } = createCloud({ accounts: { 'ani@example.com': 'x' }, usernames: { ani: 'ani@example.com' } });
  const valid = { email: 'baru@example.com', username: 'baru', password: PASSWORD };

  await assert.rejects(cloud.signUp({ ...valid, email: 'bukan-email' }), /email/i);
  await assert.rejects(cloud.signUp({ ...valid, username: 'a b' }), /Username/);
  await assert.rejects(cloud.signUp({ ...valid, password: '1234567' }), /minimal 8/);
  await assert.rejects(cloud.signUp({ ...valid, username: 'ANI' }), /sudah dipakai/);
  await assert.rejects(cloud.signUp({ ...valid, email: 'ani@example.com' }), /sudah terdaftar/);
});

test('login: bisa pakai email atau username', async () => {
  const account = () => ({ accounts: { 'budi@example.com': keyOf(PASSWORD) }, usernames: { budi: 'budi@example.com' } });

  for (const identifier of ['Budi@Example.com', 'BUDI']) {
    const { cloud, sent } = createCloud(account());
    const data = await cloud.signIn(identifier, PASSWORD);
    assert.equal(data.user.email, 'budi@example.com');
    assert.ok(!sent().includes(PASSWORD), `password asli terkirim saat login ${identifier}`);
  }
});

test('login: password salah ditolak, dan password asli tetap tidak terkirim', async () => {
  const { cloud, sent } = createCloud({ accounts: { 'budi@example.com': keyOf(PASSWORD) }, usernames: { budi: 'budi@example.com' } });
  const typo = `${PASSWORD}x`;
  for (const identifier of ['budi@example.com', 'budi', 'tidak_ada']) {
    await assert.rejects(cloud.signIn(identifier, typo), (error) => {
      assert.equal(authErrorMessage(error), 'Email/username atau password salah.');
      return true;
    });
  }
  assert.ok(!sent().includes(PASSWORD));
});
