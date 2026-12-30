// Run: npx ts-node src/scripts/testPagingUsers.ts
// Read-only: starts the real app and GETs /admin/users pages, searches and CRM grid filters. Writes nothing.
import '../modules/tenant/script';
import http from 'http';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';

let failed = 0;
const check = (label: string, ok: boolean, extra = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ` (${extra})` : ''}`);
};

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const admin: any = await User.findOne({ role: 'Admin', status: 'active' });
  if (!admin) throw new Error('Needs an active Admin in the database.');
  const headers = { Authorization: `Bearer ${admin.generateAccessToken()}` };

  const get = async (params: Record<string, string>) => {
    const res = await fetch(`${base}/admin/users?${new URLSearchParams(params)}`, { headers });
    const json: any = await res.json().catch(() => ({}));
    return { status: res.status, rows: (json.data || []) as any[], meta: json.meta || {} };
  };
  const ids = (rows: any[]) => rows.map((u) => u.id);
  const crm = (pre: string, all: any[] = [], any: any[] = []) => JSON.stringify({ pre, all, any });

  const lists: [string, Record<string, string>][] = [
    ['all users', {}],
    ['agents', { role: 'Agent' }],
    ['offices', { role: 'Team Lead' }],
    ['assistants', { role: 'Assistant' }],
    ['technicians', { role: 'Installer,Photographer' }],
    ['warehouse managers', { role: 'Warehouse Manager' }],
    ['approvals', { status: 'pending' }],
  ];
  for (const [label, params] of lists) {
    const whole = await get({ ...params, limit: '5000' });
    const first = await get({ ...params, page: '1', limit: '10' });
    const second = await get({ ...params, page: '2', limit: '10' });
    check(`${label}: page 1`, first.status === 200 && first.rows.length === Math.min(10, whole.meta.total) && first.meta.total === whole.meta.total, `${first.rows.length} of ${first.meta.total}`);
    check(`${label}: page 2 continues`, ids(second.rows).join() === ids(whole.rows).slice(10, 20).join());
  }

  const agents = (await get({ role: 'Agent', limit: '5000' })).rows;
  const sample = agents[0];
  if (sample) {
    const term = String(sample.email).toUpperCase();
    const found = await get({ role: 'Agent', searchQuery: term, searchFields: 'name,email,phone', page: '1' });
    check('search by email', ids(found.rows).includes(sample.id));
    const narrowed = await get({ role: 'Agent', searchQuery: term, searchFields: 'name', page: '1' });
    check('searchFields narrows the search', !ids(narrowed.rows).includes(sample.id) || String(sample.name).toUpperCase().includes(term));
  }

  const expectCrm = async (label: string, filter: string, want: (u: any) => boolean) => {
    const got = await get({ role: 'Agent', crmFilter: filter, page: '1', limit: '10' });
    const expected = agents.filter(want);
    check(label, got.status === 200 && got.meta.total === expected.length && ids(got.rows).join() === ids(expected.slice(0, 10)).join(), `${got.meta.total} of ${agents.length}`);
  };
  await expectCrm('filter: name contains a', crm('all', [{ field: 'name', condition: 'contains', value: 'A' }]), (u) => u.name.toLowerCase().includes('a'));
  await expectCrm('filter: any of two names', crm('all', [], [{ field: 'name', condition: 'starts_with', value: 'a' }, { field: 'name', condition: 'starts_with', value: 'b' }]), (u) => /^[ab]/i.test(u.name));
  await expectCrm('filter: brokerage is empty', crm('all', [{ field: 'brokerage', condition: 'is', value: '' }]), (u) => !u.brokerage);
  await expectCrm('quick filter: at risk VIP', crm('at_risk_vip'), (u) => !!u.brokerage);
  await expectCrm('quick filter without a rule lists nobody', crm('lost'), () => false);
  const off = await get({ role: 'Agent', crmFilter: crm('all'), page: '1' });
  check('empty filter changes nothing', off.meta.total === agents.length);
  check('bad filter is refused', (await get({ crmFilter: '{' })).status === 400);

  server.close();
  await mongoose.disconnect();
  console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
