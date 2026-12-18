import { EventEmitter } from 'node:events';
import { PassThrough, Readable, Transform } from 'node:stream';
import { inherits } from 'node:util';
import { runInNewContext } from 'node:vm';
import { toReadableStream } from './helpers';

async function readStreamToString(
  stream: ReadableStream<ArrayBuffer | Uint8Array>,
): Promise<string> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value instanceof Uint8Array ? value : new Uint8Array(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

describe('toReadableStream', () => {
  it('handles strings, Buffers, Uint8Arrays, ArrayBuffers, DataViews, and Blobs', async () => {
    expect(await readStreamToString(await toReadableStream('hello'))).toBe(
      'hello',
    );
    expect(
      await readStreamToString(await toReadableStream(Buffer.from('buf'))),
    ).toBe('buf');
    expect(
      await readStreamToString(
        await toReadableStream(
          new TextEncoder().encode('u8') as unknown as Buffer,
        ),
      ),
    ).toBe('u8');
    expect(
      await readStreamToString(
        await toReadableStream(new TextEncoder().encode('ab').buffer),
      ),
    ).toBe('ab');
    const dvBytes = new TextEncoder().encode('xxdvyy');
    const dv = new DataView(dvBytes.buffer, 2, 2);
    expect(
      await readStreamToString(await toReadableStream(dv as unknown as Buffer)),
    ).toBe('dv');
    expect(
      await readStreamToString(await toReadableStream(new Blob(['blob']))),
    ).toBe('blob');
  });

  it('handles cross-realm ArrayBuffers and SharedArrayBuffer views', async () => {
    const crossRealmBuffer = runInNewContext(
      'new Uint8Array([104, 105]).buffer',
    ) as ArrayBuffer;
    expect(crossRealmBuffer instanceof ArrayBuffer).toBe(false);
    expect(
      await readStreamToString(await toReadableStream(crossRealmBuffer)),
    ).toBe('hi');

    const sab = new SharedArrayBuffer(3);
    const sabView = new Uint8Array(sab);
    sabView.set([115, 97, 98]);
    expect(
      await readStreamToString(
        await toReadableStream(sabView as unknown as Buffer),
      ),
    ).toBe('sab');
  });

  it('converts Node.js Readable, PassThrough, Transform, and ES5 util.inherits streams', async () => {
    const readable = Readable.from(['hello ', 'readable'], {
      objectMode: false,
    });
    expect(await readStreamToString(await toReadableStream(readable))).toBe(
      'hello readable',
    );

    const passThrough = new PassThrough();
    passThrough.end('hello passthrough');
    expect(await readStreamToString(await toReadableStream(passThrough))).toBe(
      'hello passthrough',
    );

    const transform = new Transform({
      transform(chunk, _encoding, callback) {
        callback(null, chunk.toString().toUpperCase());
      },
    });
    transform.end('hello transform');
    expect(await readStreamToString(await toReadableStream(transform))).toBe(
      'HELLO TRANSFORM',
    );

    function LegacyReadable(this: Readable) {
      Readable.call(this);
      this.push('hello legacy');
      this.push(null);
    }
    inherits(LegacyReadable, Readable);
    LegacyReadable.prototype._read = () => {};
    const legacy = new (LegacyReadable as unknown as new () => Readable)();
    expect(await readStreamToString(await toReadableStream(legacy))).toBe(
      'hello legacy',
    );
  });

  it('falls back to async iteration for duck-typed Node.js streams without toWeb', async () => {
    const duckTypedStream = {
      readable: true,
      pipe: () => duckTypedStream,
      _read: () => {},
      _readableState: {},
      async *[Symbol.asyncIterator]() {
        yield 'chunk-1-';
        yield Buffer.from('chunk-2');
      },
    };

    expect(
      await readStreamToString(
        await toReadableStream(duckTypedStream as unknown as Readable),
      ),
    ).toBe('chunk-1-chunk-2');
  });

  it('falls back to event listeners for legacy streams without Symbol.asyncIterator', async () => {
    const emitter = new EventEmitter();
    const legacyDuck = Object.assign(emitter, {
      readable: true,
      pipe: () => emitter,
      _read: () => {},
      _readableState: {},
    });

    const webStream = await toReadableStream(legacyDuck as unknown as Readable);
    emitter.emit('data', Buffer.from('event-'));
    emitter.emit('data', 'stream');
    emitter.emit('end');

    expect(await readStreamToString(webStream)).toBe('event-stream');
  });
});
