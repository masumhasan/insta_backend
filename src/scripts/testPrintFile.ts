// Offline check: a customer's uploaded print file is kept only as a Cloudinary link (npx ts-node src/scripts/testPrintFile.ts).
import assert from 'assert';
import { cleanPrintFile } from '../modules/order/order.customPrint';

const ok = cleanPrintFile({ url: 'https://res.cloudinary.com/x/image/upload/v1/designs/a.pdf', name: 'a.pdf', publicId: 'designs/a' });
assert.equal(ok.name, 'a.pdf');
for (const bad of ['javascript:alert(1)', 'http://evil.com/a.pdf', 'data:application/pdf;base64,AAAA', '', undefined]) {
  assert.throws(() => cleanPrintFile({ url: bad }), `should reject ${bad}`);
}
console.log('cleanPrintFile ok');
