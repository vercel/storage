const JSDOMEnvironment = require('jest-environment-jsdom').default;

class BlobJSDOMEnvironment extends JSDOMEnvironment {
  constructor(config, context) {
    super(config, context);

    // Expose Node's native Fetch, Streams, and Encoding globals in jsdom.
    this.global.fetch = fetch;
    this.global.Headers = Headers;
    this.global.Request = Request;
    this.global.Response = Response;
    this.global.ReadableStream = ReadableStream;
    this.global.TransformStream = TransformStream;
    this.global.TextEncoder = TextEncoder;
    this.global.TextDecoder = TextDecoder;
  }
}

module.exports = BlobJSDOMEnvironment;
