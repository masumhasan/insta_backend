// Run: npx ts-node src/scripts/testPagingNotifications.ts
// Read-only check of GET /notifications paging against the database in backend/.env. It writes nothing: the HTTP
// calls are made as non-staff users only (a staff GET creates due CRM reminders), staff are checked at service level.
import '../modules/tenant/script';
import http from 'http';
import mongoose from 'mongoose';
import app from '../app';
import { connectDatabase } from '../config/database';
import { User } from '../modules/auth/user.model';
import { NotificationService } from '../modules/notification/notification.service';

let failed = 0;
const check = (ok: boolean, label: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
};

const categoryOf = (n: any) => {
  const t = String(n.title || '').toLowerCase();
  if (/payment|charged|refund/.test(t)) return 'Payments';
  if (/invoice/.test(t)) return 'Invoices';
  if (/return|inventory|stock|item/.test(t)) return 'Inventory';
  if (n.type === 'mention') return 'Mentions';
  if (n.type === 'approval' || n.type === 'team_lead') return 'Approvals';
  if (n.type === 'order' || n.type === 'due_date') return 'Orders';
  return 'Other';
};

/** Walks every page of one recipient and checks the pages and counts against each other. */
async function walk(label: string, get: (opts: { page: number; unread?: boolean; category?: string }) => Promise<{ items: any[]; meta: any }>) {
  const first = await get({ page: 1 });
  const { meta } = first;
  const all = [...first.items];
  for (let page = 2; page <= meta.totalPages; page++) all.push(...(await get({ page })).items);

  check(first.items.length === Math.min(10, meta.total) && meta.total === meta.allCount, `${label}: first page holds 10 of ${meta.total}`);
  check(all.length === meta.total && new Set(all.map((n) => n.id)).size === meta.total, `${label}: ${meta.totalPages} page(s) cover every row once`);
  check(meta.unreadCount === all.filter((n) => !n.read).length, `${label}: unread count ${meta.unreadCount} is over the whole set`);

  const counts: Record<string, number> = {};
  all.forEach((n) => (counts[categoryOf(n)] = (counts[categoryOf(n)] || 0) + 1));
  const same = Object.keys({ ...counts, ...meta.categories }).every((c) => counts[c] === meta.categories[c]);
  check(same, `${label}: type counts match the portals' grouping ${JSON.stringify(meta.categories)}`);

  for (const category of Object.keys(meta.categories)) {
    const res = await get({ page: 1, category });
    check(res.meta.total === counts[category] && res.items.every((n) => categoryOf(n) === category), `${label}: ${category} filter`);
  }
  const unread = await get({ page: 1, unread: true });
  check(unread.meta.total === meta.unreadCount && unread.items.every((n) => !n.read), `${label}: unread filter`);
  const bogus = await get({ page: 1, category: '$title' });
  check(bogus.meta.total === meta.allCount, `${label}: unknown type falls back to all`);
}

async function main() {
  await connectDatabase();
  const server = http.createServer(app).listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const call = async (path: string, token?: string) => {
    const res = await fetch(base + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };

  check((await call('/notifications?page=1')).status === 401, 'signed out is refused');

  const roles = ['Agent', 'Assistant', 'Team Lead', 'Warehouse manager', 'Installer'];
  for (const role of roles) {
    const user: any = await User.findOne({ role, status: 'active' });
    if (!user) continue;
    const token = user.generateAccessToken() as string;
    const plain = await call('/notifications', token);
    check(plain.status === 200 && plain.body.data.length <= 50 && !plain.body.meta, `${role}: without page, same list as before`);
    await walk(role, async ({ page, unread, category }) => {
      const query = new URLSearchParams({ page: String(page), limit: '10', unread: String(!!unread), category: category || 'All' });
      const { body } = await call(`/notifications?${query}`, token);
      return { items: body.data, meta: body.meta };
    });
  }

  const admin: any = await User.findOne({ role: 'Admin', status: 'active' });
  if (admin) {
    const who = { userId: String(admin._id), email: admin.email, role: admin.role };
    await walk('Admin', ({ page, unread, category }) =>
      NotificationService.getNotificationPage(who, { page, limit: 10, skip: (page - 1) * 10 }, { unread: !!unread, category: category || '' })
    );
  }

  server.close();
  await mongoose.disconnect();
  console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
