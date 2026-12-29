import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const HOME = 'https://voorbeeld.nl/boekje/';
function worker() {
  const on = {};
  const none = () => assert.fail('een gedeeld bestand mag niet worden bewaard of verstuurd');
  vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: { addEventListener: (name, f) => { on[name] = f; } },
    location: new URL(`${HOME}sw.js`), URL, Response, FormData, caches: { open: none }, fetch: none,
  });
  return request => new Promise(done => on.fetch({ request, respondWith: done }));
}
const post = body => new Request(`${HOME}delen`, { method: 'POST', body });

test('geeft gedeelde bestanden één keer aan de app en bewaart ze niet', async () => {
  const send = worker(), form = new FormData();
  form.append('bestanden', new File(['a;b'], 'een.csv', { type: 'text/csv' }));
  form.append('bestanden', new File(['c;d'], 'twee.csv', { type: 'text/csv' }));
  const res = await send(post(form));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), `${HOME}#gedeeld`);
  const files = (await (await send(new Request(`${HOME}delen`))).formData()).getAll('bestanden');
  assert.deepEqual(files.map(f => f.name), ['een.csv', 'twee.csv']);
  assert.equal(await files[1].text(), 'c;d');
  assert.equal((await send(new Request(`${HOME}delen`))).status, 204);
});

test('een onleesbaar gedeeld bestand laat de app gewoon openen', async () => {
  const send = worker();
  assert.equal((await send(post('geen formulier'))).status, 303);
  assert.equal((await send(new Request(`${HOME}delen`))).status, 204);
});
