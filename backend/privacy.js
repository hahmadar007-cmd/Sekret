// This validates only the wire format. Only a recipient can verify a box.
exports.envelope = (text) =>
  typeof text === 'string' &&
  /^s4:[a-zA-Z0-9+/]{54,}={0,2}$/.test(text) &&
  text.length <= 512;
