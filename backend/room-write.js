// One local gateway. Keep a second write to the same room from racing
// the first one's C echo and database insert. C alone assigns sequences
// and broadcasts. Other rooms can progress while this one is waiting.
const pending = new Map();
let total = 0;
async function roomWrite(room, busy, operation) {
  const state = pending.get(room) ?? { tail: Promise.resolve(), size: 0 };
  if (state.size >= 320 || total >= 640) throw busy();
  pending.set(room, state);
  state.size++;
  total++;
  const previous = state.tail;
  let release;
  state.tail = new Promise((resolve) => { release = resolve; });
  const deadline = performance.now() + 5000;
  try {
    await previous;
    if (performance.now() > deadline) throw busy();
    return await operation();
  } finally {
    release();
    total--;
    if (--state.size === 0) pending.delete(room);
  }
}
module.exports = { roomWrite };
