import http from 'node:http';
import type { Express } from 'express';
import { PassThrough } from 'node:stream';

export interface InjectedResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  body: any;
}

export async function invokeApp(
  app: Express,
  opts: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: Buffer;
  }
): Promise<InjectedResponse> {
  return new Promise((resolve, reject) => {
    const reqStream = new PassThrough();
    const resSocket = new PassThrough();
    const chunks: Buffer[] = [];

    const origWrite = resSocket.write.bind(resSocket);
    resSocket.write = ((chunk: any, encodingOrCb?: any, cb?: any) => {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(String(chunk), typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8');
      chunks.push(buf);
      return origWrite(chunk, encodingOrCb, cb);
    }) as any;

    Object.assign(resSocket, {
      remoteAddress: '127.0.0.1',
      encrypted: false,
      cork: () => {},
      uncork: () => {},
      setTimeout: () => resSocket,
      setNoDelay: () => resSocket,
      setKeepAlive: () => resSocket,
    });

    Object.assign(reqStream, {
      remoteAddress: '127.0.0.1',
      encrypted: false,
    });

    const req = new http.IncomingMessage(reqStream as any);
    req.method = opts.method.toUpperCase();
    req.url = opts.url;
    req.headers = Object.fromEntries(
      Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])
    );

    let payload: Buffer | undefined;
    if (opts.rawBody) {
      payload = opts.rawBody;
    } else if (opts.body !== undefined) {
      payload = Buffer.from(JSON.stringify(opts.body), 'utf8');
      if (!req.headers['content-type']) {
        req.headers['content-type'] = 'application/json';
      }
    }
    if (payload && !req.headers['content-length']) {
      req.headers['content-length'] = String(payload.length);
    }

    const res = new http.ServerResponse(req);
    res.assignSocket(resSocket as any);

    res.on('finish', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const headerEndIdx = raw.indexOf('\r\n\r\n');
      const bodyStr = headerEndIdx >= 0 ? raw.slice(headerEndIdx + 4) : raw;
      const headersOut: Record<string, string | string[] | undefined> = {};
      for (const [k, v] of Object.entries(res.getHeaders())) {
        headersOut[k.toLowerCase()] = Array.isArray(v)
          ? v.map(String)
          : v !== undefined
          ? String(v)
          : undefined;
      }

      let parsedBody: any = bodyStr;
      try {
        if (bodyStr && String(headersOut['content-type'] ?? '').includes('application/json')) {
          parsedBody = JSON.parse(bodyStr);
        }
      } catch {
        // leave as string
      }

      resolve({
        status: res.statusCode,
        headers: headersOut,
        text: bodyStr,
        body: parsedBody,
      });
    });

    res.on('error', reject);

    if (payload) {
      req.push(payload);
    }
    req.push(null);

    app(req as any, res as any, (err?: unknown) => {
      if (err) reject(err);
    });
  });
}
