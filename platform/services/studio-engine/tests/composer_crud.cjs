// Bundle only the controlled generated fixture; use a fixed session for the route tests.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { build } = require('esbuild');

async function exercise() {
  const root = process.argv[2];
  const output = resolve('handlers.cjs');
  await build({
    stdin: { contents: `export * as items from './src/app/api/items/route.ts';
      export * as item from './src/app/api/items/[id]/route.ts';`, resolveDir: root },
    alias: { '@': join(root, 'src') },
    nodePaths: [resolve(__dirname, '../../../apps/web/node_modules')],
    plugins: [{ name: 'fixture-session', setup(builder) {
      builder.onResolve({ filter: /^@\/lib\/auth$/ }, () => ({ path: 'session', namespace: 'fixture' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: 'export async function getCurrentSession(){return {userId:"fixture-user"}}',
      }));
    } }],
    platform: 'node', format: 'cjs', bundle: true, outfile: output,
  });
  const { items, item } = require(output);
  const disk = () => JSON.parse(readFileSync('.data/app-db.json', 'utf8')).items;
  const request = (method, data) => new Request('http://localhost/api/items', {
    method, headers: { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' },
    body: JSON.stringify(data),
  });
  const invalid = await items.POST(request('POST', { title: ' ' }));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error.code, 'VALIDATION_ERROR');
  const created = await items.POST(request('POST', { title: 'Review' }));
  assert.equal(created.status, 201);
  const { data } = await created.json();
  assert.equal(data.status, 'pending');
  assert.deepEqual(disk(), [data]);
  assert.deepEqual((await (await items.GET()).json()).data, [data]);
  const ctx = { params: Promise.resolve({ id: data.id }) };
  assert.equal((await item.PATCH(request('PATCH', { status: 'todo' }), ctx)).status, 400);
  assert.equal((await item.PATCH(request('PATCH', { status: 'done' }), ctx)).status, 200);
  assert.equal(disk()[0].status, 'done');
  assert.equal((await item.DELETE(request('DELETE'), ctx)).status, 200);
  assert.deepEqual(disk(), []);
  assert.deepEqual((await (await items.GET()).json()).data, []);
  console.log('CRUD: invalid 400, create 201 pending, list 1, obsolete status 400, update 200 done, delete 200, list 0');
}
exercise().catch(error => { console.error(error); process.exitCode = 1; });