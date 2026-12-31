import * as api from '../api';
import { BlobError } from '../helpers';
import { uncontrolledMultipartUpload } from './uncontrolled';
import {
  computeMaxBytesInMemory,
  computePartSizeInBytes,
  DEFAULT_PART_SIZE_IN_BYTES,
  MAX_MULTIPART_UPLOAD_SIZE_IN_BYTES,
  MAX_PART_SIZE_IN_BYTES,
  MAX_PARTS,
  uploadAllParts,
} from './upload';

const MB = 1_000_000;
const GB = 1_000 ** 3;
const TB = 1_000 ** 4;
const GiB = 1024 ** 3;
const TiB = 1024 ** 4;

describe('multipart part sizing', () => {
  describe('computePartSizeInBytes', () => {
    it('returns the 8 MiB default when totalToLoad is unknown or non-positive', () => {
      expect(computePartSizeInBytes(0)).toBe(DEFAULT_PART_SIZE_IN_BYTES);
      expect(computePartSizeInBytes(-1)).toBe(DEFAULT_PART_SIZE_IN_BYTES);
      expect(computePartSizeInBytes(Number.NaN)).toBe(
        DEFAULT_PART_SIZE_IN_BYTES,
      );
    });

    it('keeps the 8 MiB default up to the exact 10,000-part boundary', () => {
      const exactBoundary = DEFAULT_PART_SIZE_IN_BYTES * MAX_PARTS;

      expect(computePartSizeInBytes(1)).toBe(DEFAULT_PART_SIZE_IN_BYTES);
      expect(computePartSizeInBytes(50 * GiB)).toBe(DEFAULT_PART_SIZE_IN_BYTES);
      expect(computePartSizeInBytes(exactBoundary)).toBe(
        DEFAULT_PART_SIZE_IN_BYTES,
      );
      expect(
        Math.ceil(exactBoundary / computePartSizeInBytes(exactBoundary)),
      ).toBe(MAX_PARTS);
    });

    it('scales up by 1 byte right above the 8 MiB * 10,000 boundary', () => {
      const justOverBoundary = DEFAULT_PART_SIZE_IN_BYTES * MAX_PARTS + 1;
      const partSize = computePartSizeInBytes(justOverBoundary);

      expect(partSize).toBe(DEFAULT_PART_SIZE_IN_BYTES + 1);
      expect(Number.isInteger(partSize)).toBe(true);
      expect(Math.ceil(justOverBoundary / partSize)).toBe(MAX_PARTS);
    });

    it('scales cleanly for 135 GB, 135 GiB, 5 TB, 5 TiB, and the max protocol ceiling', () => {
      expect(computePartSizeInBytes(135 * GB)).toBe(13_500_000);
      expect(computePartSizeInBytes(135 * GiB)).toBe(
        Math.ceil((135 * GiB) / MAX_PARTS),
      );
      expect(computePartSizeInBytes(5 * TB)).toBe(500_000_000);
      expect(computePartSizeInBytes(5 * TiB)).toBe(
        Math.ceil((5 * TiB) / MAX_PARTS),
      );
      expect(computePartSizeInBytes(MAX_MULTIPART_UPLOAD_SIZE_IN_BYTES)).toBe(
        MAX_PART_SIZE_IN_BYTES,
      );
    });

    it('keeps total parts <= 10,000 and part size within [8 MiB, 5 GiB] for valid sizes', () => {
      const sizes = [
        1,
        DEFAULT_PART_SIZE_IN_BYTES,
        DEFAULT_PART_SIZE_IN_BYTES * MAX_PARTS - 1,
        DEFAULT_PART_SIZE_IN_BYTES * MAX_PARTS,
        DEFAULT_PART_SIZE_IN_BYTES * MAX_PARTS + 1,
        100 * GB,
        135 * GB,
        135 * GiB,
        500 * GB,
        1 * TB,
        1 * TiB,
        5 * TB,
        5 * TiB,
        MAX_MULTIPART_UPLOAD_SIZE_IN_BYTES - 1,
        MAX_MULTIPART_UPLOAD_SIZE_IN_BYTES,
      ];

      for (const size of sizes) {
        const partSize = computePartSizeInBytes(size);
        expect(Number.isInteger(partSize)).toBe(true);
        expect(partSize).toBeGreaterThanOrEqual(DEFAULT_PART_SIZE_IN_BYTES);
        expect(partSize).toBeLessThanOrEqual(MAX_PART_SIZE_IN_BYTES);
        expect(Math.ceil(size / partSize)).toBeLessThanOrEqual(MAX_PARTS);
      }
    });

    it('throws BlobError when totalToLoad exceeds MAX_PARTS * MAX_PART_SIZE_IN_BYTES', () => {
      expect(() =>
        computePartSizeInBytes(MAX_MULTIPART_UPLOAD_SIZE_IN_BYTES + 1),
      ).toThrow(BlobError);
      expect(() => computePartSizeInBytes(Number.POSITIVE_INFINITY)).toThrow(
        BlobError,
      );
    });
  });

  describe('computeMaxBytesInMemory', () => {
    it('preserves the default Node memory budget for 8 MiB and 135 GB part sizes', () => {
      const defaultNodeBudget = 8 * DEFAULT_PART_SIZE_IN_BYTES * 2;
      expect(computeMaxBytesInMemory(DEFAULT_PART_SIZE_IN_BYTES)).toBe(
        defaultNodeBudget,
      );
      expect(computeMaxBytesInMemory(computePartSizeInBytes(135 * GB))).toBe(
        defaultNodeBudget,
      );
    });

    it('scales memory budget to 2x part size for multi-TB payloads instead of multiplying by concurrency', () => {
      const partSize5TB = computePartSizeInBytes(5 * TB);
      const partSize5TiB = computePartSizeInBytes(5 * TiB);

      expect(computeMaxBytesInMemory(partSize5TB)).toBe(partSize5TB * 2);
      expect(computeMaxBytesInMemory(partSize5TiB)).toBe(partSize5TiB * 2);
    });
  });
});

describe('uploadAllParts', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function createChunkedStream(
    totalBytes: number,
    chunkSize: number,
    onPull?: () => void,
  ): ReadableStream<ArrayBuffer> {
    let remaining = totalBytes;
    const sharedChunk = new ArrayBuffer(chunkSize);

    return new ReadableStream<ArrayBuffer>({
      pull(controller) {
        onPull?.();
        if (remaining <= 0) {
          controller.close();
          return;
        }
        const size = Math.min(chunkSize, remaining);
        remaining -= size;
        controller.enqueue(
          size === chunkSize ? sharedChunk : sharedChunk.slice(0, size),
        );
      },
    });
  }

  it('uses the 8 MiB default part size when totalToLoad is 0 (unknown-size stream)', async () => {
    const uploadedParts: { partNumber: number; size: number }[] = [];

    jest.spyOn(api, 'requestApi').mockImplementation((_pathname, init) => {
      const headers = init.headers as Record<string, string>;
      const partNumber = Number(headers['x-mpu-part-number']);
      const blob = init.body as Blob;
      uploadedParts.push({ partNumber, size: blob.size });
      return Promise.resolve({ etag: `"etag-${partNumber}"` });
    });

    const totalBytes = DEFAULT_PART_SIZE_IN_BYTES * 2 + 1024;
    const stream = createChunkedStream(totalBytes, 1024 * 1024);

    const parts = await uploadAllParts({
      uploadId: 'upload-1',
      key: 'stream.bin',
      pathname: 'stream.bin',
      stream,
      headers: { 'x-vercel-blob-access': 'public' },
      options: { access: 'public', token: 'vercel_blob_rw_test_123' },
      totalToLoad: 0,
    });

    uploadedParts.sort((a, b) => a.partNumber - b.partNumber);
    expect(uploadedParts).toEqual([
      { partNumber: 1, size: DEFAULT_PART_SIZE_IN_BYTES },
      { partNumber: 2, size: DEFAULT_PART_SIZE_IN_BYTES },
      { partNumber: 3, size: 1024 },
    ]);
    expect(parts).toHaveLength(3);
  });

  it('slices non-final parts to the exact dynamic part size for a 135 GB totalToLoad', async () => {
    const uploadedParts: { partNumber: number; size: number }[] = [];

    jest.spyOn(api, 'requestApi').mockImplementation((_pathname, init) => {
      const headers = init.headers as Record<string, string>;
      const partNumber = Number(headers['x-mpu-part-number']);
      const blob = init.body as Blob;
      uploadedParts.push({ partNumber, size: blob.size });
      return Promise.resolve({ etag: `"etag-${partNumber}"` });
    });

    // Synthetic 135 GB totalToLoad -> 13,500,000 bytes per part, fed with a small 28 MB stream
    const expectedPartSize = 13_500_000;
    const syntheticStreamBytes = expectedPartSize * 2 + 1 * MB;
    const stream = createChunkedStream(syntheticStreamBytes, 1 * MB);

    const parts = await uploadAllParts({
      uploadId: 'upload-135gb',
      key: 'big.bin',
      pathname: 'big.bin',
      stream,
      headers: { 'x-vercel-blob-access': 'public' },
      options: { access: 'public', token: 'vercel_blob_rw_test_123' },
      totalToLoad: 135 * GB,
    });

    uploadedParts.sort((a, b) => a.partNumber - b.partNumber);
    expect(uploadedParts).toEqual([
      { partNumber: 1, size: expectedPartSize },
      { partNumber: 2, size: expectedPartSize },
      { partNumber: 3, size: 1 * MB },
    ]);
    expect(parts).toHaveLength(3);
  });

  it('scales maxBytesInMemory above default without stalling and enforces backpressure', async () => {
    // 1.4 TB -> 140 MB part size (> 128 MiB default maxBytesInMemory) and 280 MB memory cap
    const totalToLoad = 1_400 * GB;
    const expectedPartSize = computePartSizeInBytes(totalToLoad);
    expect(expectedPartSize).toBe(140 * MB);

    const pendingUploads: {
      partNumber: number;
      size: number;
      resolve: () => void;
    }[] = [];

    jest.spyOn(api, 'requestApi').mockImplementation((_pathname, init) => {
      const headers = init.headers as Record<string, string>;
      const partNumber = Number(headers['x-mpu-part-number']);
      const blob = init.body as Blob;
      return new Promise((resolve) => {
        pendingUploads.push({
          partNumber,
          size: blob.size,
          resolve: () => resolve({ etag: `"etag-${partNumber}"` }),
        });
      });
    });

    let pullCount = 0;
    // 2 full parts (280 MB) + 1 final part (10 MB) in 10 MB chunks
    const stream = createChunkedStream(
      expectedPartSize * 2 + 10 * MB,
      10 * MB,
      () => {
        pullCount++;
      },
    );

    const uploadPromise = uploadAllParts({
      uploadId: 'upload-1.4tb',
      key: 'huge.bin',
      pathname: 'huge.bin',
      stream,
      headers: { 'x-vercel-blob-access': 'public' },
      options: { access: 'public', token: 'vercel_blob_rw_test_123' },
      totalToLoad,
    });

    // Wait for read() to fill the 280 MB (2-part) memory budget and pause
    await new Promise((resolve) => setTimeout(resolve, 25));

    // Must not deadlock even though partSize (140 MB) > defaultMaxBytesInMemory (128 MiB)
    expect(pendingUploads.map((u) => ({ n: u.partNumber, s: u.size }))).toEqual(
      [
        { n: 1, s: expectedPartSize },
        { n: 2, s: expectedPartSize },
      ],
    );
    const pullsWhilePaused = pullCount;
    // Stream should have paused at 280 MB (28 pulls of 10 MB + at most 1 pre-buffered by ReadableStream HWM)
    expect(pullsWhilePaused).toBeLessThanOrEqual(29);

    // Completing part 1 frees 140 MB, allowing read() to resume and upload part 3
    pendingUploads[0]?.resolve();
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(pendingUploads).toHaveLength(3);
    expect(pendingUploads[2]).toMatchObject({
      partNumber: 3,
      size: 10 * MB,
    });

    pendingUploads[1]?.resolve();
    pendingUploads[2]?.resolve();

    const parts = await uploadPromise;
    expect(parts).toHaveLength(3);
  });

  it('rejects cleanly without locking the stream or calling API when totalToLoad exceeds protocol limit', async () => {
    const requestSpy = jest.spyOn(api, 'requestApi');
    const stream = createChunkedStream(16, 16);

    await expect(
      uploadAllParts({
        uploadId: 'upload-too-big',
        key: 'too-big.bin',
        pathname: 'too-big.bin',
        stream,
        headers: { 'x-vercel-blob-access': 'public' },
        options: { access: 'public', token: 'vercel_blob_rw_test_123' },
        totalToLoad: MAX_MULTIPART_UPLOAD_SIZE_IN_BYTES + 1,
      }),
    ).rejects.toThrow(BlobError);

    expect(stream.locked).toBe(false);
    expect(requestSpy).not.toHaveBeenCalled();
  });

  it('fails fast in uncontrolledMultipartUpload before creating a multipart upload when body exceeds protocol limit', async () => {
    const requestSpy = jest.spyOn(api, 'requestApi');
    const oversizedBlob = new Blob([]);
    Object.defineProperty(oversizedBlob, 'size', {
      value: MAX_MULTIPART_UPLOAD_SIZE_IN_BYTES + 1,
    });

    await expect(
      uncontrolledMultipartUpload(
        'too-big.bin',
        oversizedBlob,
        { 'x-vercel-blob-access': 'public' },
        { access: 'public', token: 'vercel_blob_rw_test_123' },
      ),
    ).rejects.toThrow(BlobError);

    expect(requestSpy).not.toHaveBeenCalled();
  });
});
