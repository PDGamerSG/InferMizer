'use strict';

// A passkey made in software. It signs like a real device, so the checks need no browser.
const { createHash, generateKeyPairSync, randomBytes, sign } = require('node:crypto');

const sha = data => createHash('sha256').update(data).digest();
const text = value => Buffer.from([0x60 + value.length, ...Buffer.from(value)]);
const data = value => Buffer.concat([value.length < 256 ? Buffer.from([0x58, value.length]) : Buffer.from([0x59, value.length >> 8, value.length & 255]), value]);

function device({ origin, verified = true }) {
  const id = randomBytes(16), { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' }), site = sha(new URL(origin).hostname);
  let handle, counter = 0;
  const flags = extra => Buffer.from([1 | (verified ? 4 : 0) | extra]), count = () => { const part = Buffer.alloc(4); part.writeUInt32BE(counter); return part; };
  const client = (type, challenge) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const answer = response => ({ id: id.toString('base64url'), rawId: id.toString('base64url'), type: 'public-key', response, clientExtensionResults: {}, authenticatorAttachment: 'platform' });
  return {
    create(options) {
      handle = options.user.id;
      const key = Buffer.concat([Buffer.from([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21]), data(Buffer.from(x, 'base64url')), Buffer.from([0x22]), data(Buffer.from(y, 'base64url'))]);
      const auth = Buffer.concat([site, flags(0x40), count(), Buffer.alloc(16), Buffer.from([0, id.length]), id, key]);
      return answer({ clientDataJSON: client('webauthn.create', options.challenge).toString('base64url'), transports: ['internal'],
        attestationObject: Buffer.concat([Buffer.from([0xa3]), text('fmt'), text('none'), text('attStmt'), Buffer.from([0xa0]), text('authData'), data(auth)]).toString('base64url') });
    },
    get(options, changes = {}) {
      counter++;
      const auth = Buffer.concat([site, flags(0), count()]), info = client('webauthn.get', options.challenge);
      return answer({ authenticatorData: auth.toString('base64url'), clientDataJSON: info.toString('base64url'), signature: sign('sha256', Buffer.concat([auth, sha(info)]), privateKey).toString('base64url'), userHandle: handle, ...changes });
    },
    get handle() { return handle; },
    rewind() { counter = 0; }
  };
}

module.exports = { device };
