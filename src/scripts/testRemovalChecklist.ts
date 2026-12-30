/** Offline check: a technician can tick a removal's checklist (it has no pull list); other types still need Ready for Transit. */
import assert from 'assert';
import { Order } from '../modules/order/order.model';
import { OrderLifecycleService } from '../modules/order/order.lifecycle.service';

const tick = async (type: string) => {
  const order: any = {
    _id: 'x', orderNumber: 'T-1', type, installerEmail: 't@t.co',
    pullList: [{ id: 'a', product: 'Post', checked: false }],
    save: async () => {}, toObject: () => ({ pullList: [] }),
  };
  (Order as any).findOne = async () => order;
  await OrderLifecycleService.updatePullList('T-1', { pullList: [{ id: 'a', product: 'Post', checked: true }] }, { role: 'Installer', email: 't@t.co' });
};

(async () => {
  await tick('Removal');
  await assert.rejects(tick('Installation'), /Ready for Transit/);
  console.log('removal checklist: ok');
})().catch((e) => { console.error(e.message); process.exit(1); });
