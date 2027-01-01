const { test } = require('node:test');
const assert = require('node:assert/strict');
const { roomWrite } = require('../room-write');
const busy = () => new Error('busy');

test('room persistence admits other rooms and releases the next writer on failure', async () => {
  const order = [];
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  const one = roomWrite('a', busy, async () => {
    order.push(1);
    await hold;
    throw new Error('database unavailable');
  });
  const two = roomWrite('a', busy, () => order.push(2));
  await roomWrite('b', busy, () => order.push(3));
  assert.deepEqual(order, [1, 3]);
  release();
  await assert.rejects(one, /database unavailable/);
  await two;
  assert.deepEqual(order, [1, 3, 2]);
});

test('room admission rejects overflow without dropping earlier writes', async () => {
  const queue = Array.from({length: 320}, (_, i) => roomWrite('os', busy, () => i));
  await assert.rejects(roomWrite('os', busy, () => assert.fail()), /busy/);
  const results = await Promise.all(queue);
  assert.equal(results.length, 320);
  assert.equal(results.at(-1), 319);
  await roomWrite('os', busy, () => true);
});
