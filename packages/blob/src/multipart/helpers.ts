import type { Readable } from 'node:stream';
import type { PutBody } from '../put-helpers';

/**
 * Input format for a multipart upload part.
 * Used internally for processing multipart uploads.
 */
export interface PartInput {
  /**
   * The part number (1-based index).
   */
  partNumber: number;

  /**
   * The content of the part.
   */
  blob: PutBody;
}

/**
 * Represents a single part of a multipart upload.
 * This structure is used when completing a multipart upload to specify the
 * uploaded parts and their order.
 */
export interface Part {
  /**
   * The ETag value returned when the part was uploaded.
   * This value is used to verify the integrity of the uploaded part.
   */
  etag: string;

  /**
   * The part number of this part (1-based).
   * This number is used to order the parts when completing the multipart upload.
   */
  partNumber: number;
}

const supportsNewBlobFromArrayBuffer = new Promise<boolean>((resolve) => {
  // React Native doesn't support creating a Blob from an ArrayBuffer, so we feature detect it
  try {
    const helloAsArrayBuffer = new Uint8Array([104, 101, 108, 108, 111]);
    const blob = new Blob([helloAsArrayBuffer]);
    blob
      .text()
      .then((text) => {
        resolve(text === 'hello');
      })
      .catch(() => {
        resolve(false);
      });
  } catch {
    resolve(false);
  }
});

function isWebReadableStream(
  value: unknown,
): value is ReadableStream<ArrayBuffer | Uint8Array> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as ReadableStream).getReader === 'function' &&
    typeof (value as ReadableStream).cancel === 'function'
  );
}

function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return (
    value instanceof ArrayBuffer ||
    Object.prototype.toString.call(value) === '[object ArrayBuffer]'
  );
}

function isBlobWithStream(value: unknown): value is Blob {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Blob).stream === 'function' &&
    typeof (value as Blob).arrayBuffer === 'function' &&
    typeof (value as Blob).size === 'number'
  );
}

export async function toReadableStream(
  value: PutBody,
): Promise<ReadableStream<ArrayBuffer | Uint8Array>> {
  // Already a ReadableStream, nothing to do
  if (isWebReadableStream(value)) {
    return value;
  }

  // In the case of a Blob or File (which inherits from Blob), we could use .slice() to create pointers
  // to the original data instead of loading data in memory gradually.
  // Here's an explanation on this subject: https://stackoverflow.com/a/24834417
  if (isBlobWithStream(value)) {
    return value.stream();
  }

  if (isNodeJsReadableStream(value)) {
    return nodeReadableToWeb(value);
  }

  let streamValue: Uint8Array;

  // While ArrayBuffer is valid as a fetch body, when used in a ReadableStream it will fail in Node.js with
  // The "chunk" argument must be of type string or an instance of Buffer or Uint8Array. Received an instance of ArrayBuffer
  if (isArrayBuffer(value)) {
    streamValue = new Uint8Array(value);
  } else if (value instanceof Uint8Array) {
    streamValue = value;
  } else if (ArrayBuffer.isView(value)) {
    streamValue = new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength,
    );
  } else {
    // value is a string, we need to convert it to a Uint8Array to get create a stream from it
    streamValue = stringToUint8Array(value as string);
  }

  // This line ensures that even when we get a buffer of 70MB, we'll create a stream out of it so we can have
  // better progress indication during uploads
  if (await supportsNewBlobFromArrayBuffer) {
    // Blob rejects SharedArrayBuffer-backed views, so copy those into a regular ArrayBuffer first.
    const blobPart = isArrayBuffer(streamValue.buffer)
      ? streamValue
      : new Uint8Array(streamValue);
    // @ts-expect-error Uint8Array is compatible with BlobPart at runtime
    return new Blob([blobPart]).stream();
  }

  // from https://github.com/sindresorhus/to-readable-stream/blob/main/index.js
  return new ReadableStream<ArrayBuffer | Uint8Array>({
    start(controller) {
      controller.enqueue(streamValue);
      controller.close();
    },
  });
}

// From https://github.com/sindresorhus/is-stream/
export function isNodeJsReadableStream(value: PutBody): value is Readable {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Readable).pipe === 'function' &&
    (value as Readable).readable &&
    typeof (value as Readable)._read === 'function' &&
    // @ts-expect-error _readableState does exists on Readable
    typeof value._readableState === 'object'
  );
}

function findReadableToWeb(
  stream: Readable,
): ((readable: Readable) => unknown) | undefined {
  let proto: unknown = Object.getPrototypeOf(stream);
  let toWeb: ((readable: Readable) => unknown) | undefined;

  // Walk the instance prototype chain up to the base Readable prototype so both
  // ES6 subclasses and ES5 util.inherits subclasses resolve Readable.toWeb
  // (which returns ReadableStream) rather than Duplex.toWeb ({ readable, writable }).
  while (proto && proto !== Object.prototype) {
    const candidate = (proto as { constructor?: { toWeb?: unknown } })
      .constructor?.toWeb;
    if (typeof candidate === 'function') {
      toWeb = candidate as (readable: Readable) => unknown;
    }
    proto = Object.getPrototypeOf(proto);
  }

  return toWeb;
}

function toUint8ArrayChunk(value: unknown): Uint8Array {
  if (typeof value === 'string') {
    return stringToUint8Array(value);
  }
  if (value instanceof Uint8Array) {
    return value;
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (isArrayBuffer(value)) {
    return new Uint8Array(value);
  }
  return stringToUint8Array(String(value));
}

function nodeReadableToWeb(
  stream: Readable,
): ReadableStream<ArrayBuffer | Uint8Array> {
  const toWeb = findReadableToWeb(stream);
  if (toWeb) {
    const webStream = toWeb(stream);
    if (isWebReadableStream(webStream)) {
      return webStream;
    }
    if (
      typeof webStream === 'object' &&
      webStream !== null &&
      isWebReadableStream((webStream as { readable?: unknown }).readable)
    ) {
      return (
        webStream as { readable: ReadableStream<ArrayBuffer | Uint8Array> }
      ).readable;
    }
  }

  if (typeof stream[Symbol.asyncIterator] === 'function') {
    const iterator = stream[Symbol.asyncIterator]();
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { value, done } = await iterator.next();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(toUint8ArrayChunk(value));
      },
      async cancel(reason) {
        await iterator.return?.(reason);
      },
    });
  }

  let closed = false;
  let onData: ((chunk: unknown) => void) | undefined;
  let onEnd: (() => void) | undefined;
  let onError: ((error: unknown) => void) | undefined;

  const cleanup = (): void => {
    closed = true;
    const remove =
      typeof stream.off === 'function'
        ? stream.off.bind(stream)
        : typeof stream.removeListener === 'function'
          ? stream.removeListener.bind(stream)
          : undefined;
    if (remove) {
      if (onData) remove('data', onData);
      if (onEnd) remove('end', onEnd);
      if (onError) remove('error', onError);
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      onData = (chunk: unknown) => {
        if (!closed) {
          controller.enqueue(toUint8ArrayChunk(chunk));
        }
      };
      onEnd = () => {
        if (!closed) {
          cleanup();
          controller.close();
        }
      };
      onError = (error: unknown) => {
        if (!closed) {
          cleanup();
          controller.error(error);
        }
      };
      stream.on('data', onData);
      stream.on('end', onEnd);
      stream.on('error', onError);
    },
    cancel() {
      cleanup();
      if (typeof stream.destroy === 'function') {
        stream.destroy();
      }
    },
  });
}

function stringToUint8Array(s: string): Uint8Array {
  const enc = new TextEncoder();
  return enc.encode(s);
}
