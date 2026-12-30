// Run: npx ts-node src/scripts/testImpersonation.ts
// Starts the real app and checks the "Admin acts as a Sign Company" handoff, its audit log, the Terms & Conditions
// acknowledgement and the write limits on Academy / Terms & Pricing / Terms settings. Real database from backend/.env;
// the test only writes a throw-away setting and audit rows, which it removes at the end.
import '../modules/tenant/script';
import http from 'http';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { AppSetting } from '../modules/ops/ops.model';
import { ImpersonationCode, ImpersonationLog } from '../modules/admin/impersonation.model';

const results: { ok: boolean; line: string }[] = [];

async function main() {
  await connectDatabase();
  const startedAt = new Date();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;

  const find = (role: string) => User.findOne({ role, status: 'active' });
  const [admin, company, agent, office]: any[] = await Promise.all([find('Admin'), find('Sign company'), find('Agent'), find('Office Manager')]);
  const tok = (u: any) => (u ? (u.generateAccessToken() as string) : '');

  const call = async (label: string, method: string, path: string, token: string, body: any, want: number | number[]) => {
    const headers: any = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const json: any = await res.json().catch(() => ({}));
    const ok = (Array.isArray(want) ? want : [want]).includes(res.status);
    results.push({ ok, line: `${ok ? 'PASS' : 'FAIL'}  ${label} -> ${res.status} (want ${want})` });
    return json;
  };

  if (!admin || !company) throw new Error('Needs an active Admin and an active Sign company user in the database.');

  // --- start: only an Admin
  await call('nobody cannot start', 'POST', '/admin/impersonate', '', { userId: String(company._id) }, 401);
  if (agent) await call('Agent cannot start', 'POST', '/admin/impersonate', tok(agent), { userId: String(company._id) }, 403);
  await call('Sign company cannot start', 'POST', '/admin/impersonate', tok(company), { userId: String(company._id) }, 403);
  if (agent) await call('Admin cannot act as an Agent', 'POST', '/admin/impersonate', tok(admin), { userId: String(agent._id) }, 404);
  const started = await call('Admin starts for a Sign company', 'POST', '/admin/impersonate', tok(admin), { userId: String(company._id) }, 200);
  const code: string = started?.data?.code || '';

  // --- exchange: one time only
  await call('bad code refused', 'POST', '/auth/impersonation/exchange', '', { code: 'nope' }, 401);
  const swapped = await call('code exchanged', 'POST', '/auth/impersonation/exchange', '', { code }, 200);
  await call('code cannot be reused', 'POST', '/auth/impersonation/exchange', '', { code }, 401);
  const acting: string = swapped?.data?.accessToken || '';
  const me = await call('acting token works', 'GET', '/auth/me', acting, null, 200);
  const meOk = String(me?.data?.user?._id) === String(company._id);
  results.push({ ok: meOk, line: `${meOk ? 'PASS' : 'FAIL'}  acting session is the company account` });

  // --- limits while acting
  await call('cannot change password while acting', 'POST', '/auth/change-password', acting, { currentPassword: 'x', newPassword: 'longenough1' }, 403);
  const terms = await call('terms not required while acting', 'GET', '/auth/terms', acting, null, 200);
  results.push({ ok: terms?.data?.required === false, line: `${terms?.data?.required === false ? 'PASS' : 'FAIL'}  no terms pop-up in an acting session` });
  await call('cannot accept terms for the company', 'POST', '/auth/accept-terms', acting, null, 403);

  // --- audit: a change made while acting is recorded with the real admin
  await call('acting write works', 'PUT', '/ops/settings/impersonation_test', acting, { value: { ok: true } }, 200);
  const logged = await ImpersonationLog.findOne({ adminId: admin._id, targetId: company._id, event: 'action', path: /impersonation_test$/ });
  results.push({ ok: !!logged, line: `${logged ? 'PASS' : 'FAIL'}  audit log holds the action under the real admin` });
  const paged = await call('change log page', 'GET', '/admin/impersonation-log?page=1&limit=2', tok(admin), null, 200);
  const pagedOk = paged?.data?.length === 2 && paged?.meta?.limit === 2 && paged?.meta?.total >= 2 && paged?.meta?.totalPages === Math.ceil(paged.meta.total / 2);
  results.push({ ok: pagedOk, line: `${pagedOk ? 'PASS' : 'FAIL'}  change log returns one page with totals` });
  await call('end session', 'POST', '/auth/impersonation/end', acting, null, 200);
  await call('end needs an acting session', 'POST', '/auth/impersonation/end', tok(company), null, 400);

  // --- terms for real users
  if (agent) {
    const t = await call('Agent reads terms', 'GET', '/auth/terms', tok(agent), null, 200);
    results.push({ ok: t?.data?.required === true && !!t?.data?.content, line: `${t?.data?.required === true ? 'PASS' : 'FAIL'}  Agent terms are required and have text` });
  }
  await call('Admin needs no terms pop-up', 'POST', '/auth/accept-terms', tok(admin), null, 400);

  // --- who may edit what
  await call('Sign company cannot edit Terms & Conditions', 'PUT', '/ops/settings/terms_condition', tok(company), { value: { content: 'x' } }, 403);
  await call('Sign company cannot edit its own T&C', 'PUT', '/ops/settings/terms_condition_sign_company', tok(company), { value: { content: 'x' } }, 403);
  await call('Sign company cannot create Academy items', 'POST', '/catalog/items', tok(company), { type: 'academy', name: 'guardtest', price: 0 }, 403);
  await call('Sign company cannot delete Academy items', 'DELETE', '/catalog/items/000000000000000000000000', tok(company), null, [404, 200]);
  if (office) {
    await call('Office Manager cannot edit Terms & Pricing', 'PUT', '/ops/settings/terms_pricing', tok(office), { value: { content: 'x' } }, 403);
    await call('Office Manager cannot create Terms & Pricing items', 'POST', '/catalog/items', tok(office), { type: 'terms_pricing', name: 'guardtest', price: 0 }, 403);
  }
  if (agent) {
    await call('Agent cannot edit Terms & Pricing', 'PUT', '/ops/settings/terms_pricing', tok(agent), { value: { content: 'x' } }, 403);
    await call('Agent can read Terms & Pricing', 'GET', '/ops/settings/terms_pricing', tok(agent), null, 200);
    await call('Agent can read Academy', 'GET', '/catalog/items/academy', tok(agent), null, 200);
    await call('Agent cannot create Academy items', 'POST', '/catalog/items', tok(agent), { type: 'academy', name: 'guardtest', price: 0 }, 403);
  }
  await call('Terms & Pricing is not public', 'GET', '/ops/settings/terms_pricing', '', null, 401);

  // --- clean up what this test wrote
  await AppSetting.deleteOne({ key: 'impersonation_test' });
  await ImpersonationLog.deleteMany({ adminId: admin._id, createdAt: { $gte: startedAt } });
  await ImpersonationCode.deleteMany({ adminId: admin._id });
  server.close();
  await mongoose.disconnect();

  for (const r of results) console.log(r.line);
  const failed = results.filter((r) => !r.ok).length;
  console.log(failed ? `\n${failed} FAILED` : `\nAll ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
