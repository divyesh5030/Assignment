import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';
import { getConfig } from './config.js';

let s3Internal: S3Client | null = null;
let s3PublicSigner: S3Client | null = null;

export function getS3Client(): S3Client {
  if (!s3Internal) {
    const cfg = getConfig();
    s3Internal = new S3Client({
      endpoint: cfg.S3_ENDPOINT,
      region: cfg.S3_REGION,
      credentials: {
        accessKeyId: cfg.S3_ACCESS_KEY,
        secretAccessKey: cfg.S3_SECRET_KEY,
      },
      forcePathStyle: true,
    });
  }
  return s3Internal;
}

export function getS3PublicClient(): S3Client {
  if (!s3PublicSigner) {
    const cfg = getConfig();
    s3PublicSigner = new S3Client({
      endpoint: cfg.S3_PUBLIC_ENDPOINT ?? cfg.S3_ENDPOINT,
      region: cfg.S3_REGION,
      credentials: {
        accessKeyId: cfg.S3_ACCESS_KEY,
        secretAccessKey: cfg.S3_SECRET_KEY,
      },
      forcePathStyle: true,
    });
  }
  return s3PublicSigner;
}

export async function checkStorageHealth(): Promise<boolean> {
  const cfg = getConfig();
  await getS3Client().send(new HeadBucketCommand({ Bucket: cfg.S3_BUCKET }));
  return true;
}

export async function putObjectBuffer(
  key: string,
  body: Buffer,
  contentType: string
): Promise<void> {
  const cfg = getConfig();
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: cfg.S3_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
    })
  );
}

export async function uploadObjectStream(
  key: string,
  stream: Readable,
  contentType: string
): Promise<void> {
  const cfg = getConfig();
  const upload = new Upload({
    client: getS3Client(),
    params: {
      Bucket: cfg.S3_BUCKET,
      Key: key,
      Body: stream,
      ContentType: contentType,
    },
    queueSize: 2,
    partSize: 5 * 1024 * 1024,
  });
  await upload.done();
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  const cfg = getConfig();
  const res = await getS3Client().send(
    new GetObjectCommand({
      Bucket: cfg.S3_BUCKET,
      Key: key,
    })
  );
  if (!res.Body) {
    throw new Error(`S3 object ${key} has empty body`);
  }
  const bytes = await res.Body.transformToByteArray();
  return Buffer.from(bytes);
}

export async function getPresignedDownloadUrl(
  key: string,
  expiresInSeconds = 900,
  downloadFilename?: string
): Promise<string> {
  const cfg = getConfig();
  const command = new GetObjectCommand({
    Bucket: cfg.S3_BUCKET,
    Key: key,
    ...(downloadFilename
      ? { ResponseContentDisposition: `attachment; filename="${downloadFilename.replace(/"/g, '')}"` }
      : {}),
  });
  return getSignedUrl(getS3PublicClient(), command, { expiresIn: expiresInSeconds });
}

export interface StorageService {
  putObjectBuffer(key: string, body: Buffer, contentType: string): Promise<void>;
  uploadObjectStream(key: string, stream: Readable, contentType: string): Promise<void>;
  getObjectBuffer(key: string): Promise<Buffer>;
  getPresignedDownloadUrl(
    key: string,
    expiresInSeconds?: number,
    downloadFilename?: string
  ): Promise<string>;
}

export const defaultStorageService: StorageService = {
  putObjectBuffer,
  uploadObjectStream,
  getObjectBuffer,
  getPresignedDownloadUrl,
};
