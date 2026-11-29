// A stand-in for the hosts that serve the images and videos of creatives, and
// for the two other things the media code asks the machine: what a host name
// resolves to, and how much disk space is free. It runs inside the test
// process and makes no network request.
//
// Unless a test says otherwise, every https address answers a small file: an
// MP4 video for a path that ends in `.mp4`, and a JPEG image for any other.
// The content follows from the host and the path alone, so one file under two
// signed addresses is the same file, and two paths are two files.

import type { MediaAccess } from '../src/server/tracker/media';

const encoder = new TextEncoder();

// The size of the pieces a file goes out in.
const PIECE_BYTES = 1024;

function bytes(head: number[], rest: string, size: number): Uint8Array {
  const body = new Uint8Array(Math.max(size, head.length + rest.length));
  body.set(head);
  body.set(encoder.encode(rest), head.length);
  return body;
}

/** A file that starts like a JPEG image. `seed` makes its content its own. */
export function jpegBytes(seed: string, size = 0): Uint8Array {
  return bytes([0xff, 0xd8, 0xff, 0xe0], seed, size);
}

/** A file that starts like a PNG image. */
export function pngBytes(seed: string, size = 0): Uint8Array {
  return bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], seed, size);
}

/** A file that starts like an MP4 video. */
export function mp4Bytes(seed: string, size = 0): Uint8Array {
  return bytes([0x00, 0x00, 0x00, 0x18, ...encoder.encode('ftypisom')], seed, size);
}

/** A page of HTML, as a host sends in place of a file it no longer has. */
export function htmlBytes(): Uint8Array {
  return encoder.encode('<!doctype html><html><body><script>alert(1)</script></body></html>');
}

/** What an address answers in place of its default file. */
export type FakeMediaAnswer =
  | {
      /** 200 when left out. */
      status?: number;
      body?: Uint8Array;
      headers?: Record<string, string>;
      /** False leaves the `Content-Length` header out, as a host that streams does. */
      sendLength?: boolean;
    }
  /** No answer comes: the connection fails. */
  | 'unreachable'
  /** No answer comes until the caller gives up. */
  | 'hang';

export interface FakeMediaHost {
  /** Pass as the `media` of the server's dependencies. */
  readonly access: MediaAccess;
  /** Every address fetched, oldest first, as it was asked for. */
  readonly requests: string[];
  /**
   * The bytes of file content the server took so far. A file goes out in
   * small pieces, and a piece counts once the server reads it, so this shows
   * whether a transfer was ended early.
   */
  readonly bytesTaken: number;
  /** The free disk space the server is told about. A test may set it. */
  freeBytes: number;
  /**
   * Sets what an address answers, whatever its query. `null` gives the address
   * its default file again.
   */
  answer(address: string, answer: FakeMediaAnswer | null): void;
  /** Sets the addresses a host name resolves to. Any other host resolves to one public address. */
  resolve(hostname: string, addresses: string[]): void;
  /** The content an address answers by default. */
  defaultFile(address: string): Uint8Array;
}

/** The part of an address that names the file: all of it but the query and the fragment. */
function fileOf(address: string): string {
  const url = new URL(address);
  return `${url.origin}${url.pathname}`;
}

export function createFakeMediaHost(): FakeMediaHost {
  const answers = new Map<string, FakeMediaAnswer>();
  const resolved = new Map<string, string[]>();
  const requests: string[] = [];
  let bytesTaken = 0;

  function defaultFile(address: string): Uint8Array {
    const file = fileOf(address);
    return file.endsWith('.mp4') ? mp4Bytes(file) : jpegBytes(file);
  }

  async function respond(address: string, init: RequestInit | undefined): Promise<Response> {
    requests.push(address);
    const answer = answers.get(fileOf(address)) ?? {};
    if (answer === 'unreachable') throw new TypeError('fetch failed');
    if (answer === 'hang') {
      const signal = init?.signal;
      return new Promise<Response>((_, reject) => {
        const giveUp = () => reject(new DOMException('This operation was aborted', 'AbortError'));
        if (signal?.aborted) giveUp();
        else signal?.addEventListener('abort', giveUp, { once: true });
      });
    }

    const status = answer.status ?? 200;
    const location = answer.headers?.location;
    if (status >= 300 && status < 400 && location !== undefined && init?.redirect !== 'manual') {
      // Like `fetch`, which follows a redirect unless it is told not to.
      return respond(new URL(location, address).toString(), init);
    }

    const body = answer.body ?? defaultFile(address);
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream', ...answer.headers };
    if (answer.sendLength !== false) headers['content-length'] = String(body.byteLength);
    return new Response(status === 200 ? inPieces(body) : null, { status, headers });
  }

  /** The content as a stream that hands out one piece each time the reader asks for more. */
  function inPieces(body: Uint8Array): ReadableStream<Uint8Array> {
    let sent = 0;
    return new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const piece = body.subarray(sent, sent + PIECE_BYTES);
          sent += piece.byteLength;
          bytesTaken += piece.byteLength;
          if (piece.byteLength > 0) controller.enqueue(piece);
          if (sent >= body.byteLength) controller.close();
        },
      },
      // Nothing is prepared ahead, so a piece leaves only when it is read.
      { highWaterMark: 0 },
    );
  }

  const host: FakeMediaHost = {
    access: {
      fetch: (input, init) => respond(input instanceof Request ? input.url : String(input), init),
      lookup: async (hostname) => resolved.get(hostname) ?? ['203.0.113.10'],
      freeBytes: async () => host.freeBytes,
    },
    requests,
    get bytesTaken() {
      return bytesTaken;
    },
    // More than any floor a test sets, unless the test lowers it.
    freeBytes: Number.MAX_SAFE_INTEGER,
    answer(address, answer) {
      if (answer === null) answers.delete(fileOf(address));
      else answers.set(fileOf(address), answer);
    },
    resolve(hostname, addresses) {
      resolved.set(hostname, addresses);
    },
    defaultFile,
  };
  return host;
}
