import { debug } from './debug';
import type { BlobRequest } from './helpers';
import {
  createChunkTransformStream,
  isStream,
  supportsRequestDuplex,
  supportsRequestStreams,
} from './helpers';
import { toReadableStream } from './multipart/helpers';
import type { PutBody } from './put-helpers';

export function hasFetch(): boolean {
  return typeof fetch === 'function';
}

export function hasFetchWithUploadProgress(): boolean {
  return hasFetch() && supportsRequestStreams();
}

const CHUNK_SIZE = 64 * 1024;

export const blobFetch: BlobRequest = async ({
  input,
  init,
  onUploadProgress,
}) => {
  debug('using fetch');
  let body: BodyInit | undefined;

  if (init.body) {
    if (onUploadProgress) {
      // We transform the body to a stream here instead of at the call site
      // So that on retries we can reuse the original body, otherwise we would not be able to reuse it
      const stream = await toReadableStream(init.body);

      let loaded = 0;

      const chunkTransformStream = createChunkTransformStream(
        CHUNK_SIZE,
        (newLoaded: number) => {
          loaded += newLoaded;
          onUploadProgress(loaded);
        },
      );

      body = stream.pipeThrough(chunkTransformStream);
    } else {
      body = init.body as BodyInit;
    }
  }

  // Only set duplex option when supported and dealing with a stream body
  const duplex =
    supportsRequestDuplex() && body && isStream(body as PutBody)
      ? 'half'
      : undefined;

  return fetch(input, {
    ...init,
    ...(init.body ? { body } : {}),
    // @ts-expect-error -- RequestInit in DOM lib does not yet include duplex
    duplex,
  });
};
