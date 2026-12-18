const { webcrypto } = require('node:crypto');
const JSDOMEnvironment = require('jest-environment-jsdom').default;

class BlobJSDOMEnvironment extends JSDOMEnvironment {
  constructor(config, context) {
    super(config, context);

    // Expose Node's native Fetch, Streams, Blob, Encoding, and Web Crypto globals in jsdom.
    this.global.fetch = fetch;
    this.global.Headers = Headers;
    this.global.Request = Request;
    this.global.Response = Response;
    this.global.Blob = Blob;
    this.global.File = File;
    this.global.DOMException = DOMException;
    this.global.ReadableStream = ReadableStream;
    this.global.TransformStream = TransformStream;
    this.global.TextEncoder = TextEncoder;
    this.global.TextDecoder = TextDecoder;
    Object.defineProperty(this.global, 'crypto', {
      value: webcrypto,
      configurable: true,
      writable: true,
    });
  }
}

module.exports = BlobJSDOMEnvironment;
