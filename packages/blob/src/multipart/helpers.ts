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

export async function toReadableStream(
  value: PutBody,
): Promise<ReadableStream<ArrayBuffer | Uint8Array>> {
  // Already a ReadableStream, nothing to do
  if (value instanceof ReadableStream) {
    return value as ReadableStream<ArrayBuffer>;
  }

  // In the case of a Blob or File (which inherits from Blob), we could use .slice() to create pointers
  // to the original data instead of loading data in memory gradually.
  // Here's an explanation on this subject: https://stackoverflow.com/a/24834417
  if (value instanceof Blob) {
    return value.stream();
  }

  if (isNodeJsReadableStream(value)) {
    return nodeReadableToWeb(value);
  }

  let streamValue: Uint8Array;

  // While ArrayBuffer is valid as a fetch body, when used in a ReadableStream it will fail in Node.js with
  // The "chunk" argument must be of type string or an instance of Buffer or Uint8Array. Received an instance of ArrayBuffer
  if (value instanceof ArrayBuffer) {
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
    // @ts-expect-error Uint8Array is compatible with BlobPart at runtime
    return new Blob([streamValue]).stream();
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
  let ctor: unknown = stream.constructor;
  let toWeb: ((readable: Readable) => unknown) | undefined;

  // Walk up to the base Readable constructor so Duplex/Transform/PassThrough
  // subclasses resolve Readable.toWeb (returns ReadableStream) rather than
  // Duplex.toWeb (returns { readable, writable }).
  while (ctor && ctor !== Function.prototype) {
    const candidate = (ctor as { toWeb?: unknown }).toWeb;
    if (typeof candidate === 'function') {
      toWeb = candidate as (readable: Readable) => unknown;
    }
    ctor = Object.getPrototypeOf(ctor);
  }

  return toWeb;
}

function nodeReadableToWeb(
  stream: Readable,
): ReadableStream<ArrayBuffer | Uint8Array> {
  const toWeb = findReadableToWeb(stream);
  if (toWeb) {
    const webStream = toWeb(stream);
    if (webStream instanceof ReadableStream) {
      return webStream as ReadableStream<ArrayBuffer | Uint8Array>;
    }
  }

  const iterator = stream[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) {
        controller.close();
        return;
      }

      if (typeof value === 'string') {
        controller.enqueue(stringToUint8Array(value));
      } else if (value instanceof Uint8Array) {
        controller.enqueue(value);
      } else if (ArrayBuffer.isView(value)) {
        controller.enqueue(
          new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
        );
      } else if (value instanceof ArrayBuffer) {
        controller.enqueue(new Uint8Array(value));
      } else {
        controller.enqueue(stringToUint8Array(String(value)));
      }
    },
    async cancel(reason) {
      await iterator.return?.(reason);
    },
  });
}

function stringToUint8Array(s: string): Uint8Array {
  const enc = new TextEncoder();
  return enc.encode(s);
}
