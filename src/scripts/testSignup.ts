import '../modules/tenant/script';
import http from 'http';
import assert from 'assert';
import app from '../app';
import { connectDatabase, disconnectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { Notification } from '../modules/notification/notification.model';

/** Public sign-up can only ask for an Agent account, which cannot sign in until it is approved. */
async function main() {
  await connectDatabase();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(5097, resolve));
  const email = `signup.check.${Date.now()}@example.com`;
  const password = 'signup-check-password';

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`http://localhost:5097${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any, cookies: res.headers.get('set-cookie') || '' };
  };

  try {
    const signup = await post('/auth/sign-up', { name: 'Signup Check', email, password, role: 'Sign company' });
    assert.strictEqual(signup.status, 201, 'sign-up is accepted');
    assert.strictEqual(signup.body.data.user.role, 'Agent', 'a public sign-up never creates a staff account');
    assert.strictEqual(signup.body.data.user.status, 'pending_approval');
    assert.ok(!signup.body.data.accessToken && !signup.body.data.refreshToken && !signup.cookies, 'no session before approval');

    const early = await post('/auth/login', { email, password });
    assert.strictEqual(early.status, 403, 'cannot sign in before approval');

    const user: any = await User.findOne({ email });
    const token = user.generateAccessToken();
    const me = await fetch('http://localhost:5097/auth/me', { headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(me.status, 403, 'an older session of a pending account is refused too');

    await User.updateOne({ _id: user._id }, { status: 'active' });
    const approved = await post('/auth/login', { email, password });
    assert.strictEqual(approved.status, 200, 'can sign in once approved');
    console.log('sign-up checks passed');
  } finally {
    const made = await User.findOne({ email }).select('_id');
    if (made) await Notification.deleteMany({ referenceId: String(made._id) });
    await User.deleteOne({ email });
    server.close();
    await disconnectDatabase();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
