/**
 * Share links — `#z=<base64url(deflate(source-mode notebook JSON))>`.
 *
 * Hash (not query) so notebook source never reaches server logs. Outputs are
 * dropped by `source` mode, which keeps links small and never shows stale runs.
 */

import { deflateSync, inflateSync } from 'fflate';
import type { NotebookDoc } from '../types';
import { parseNotebook, serializeNotebook } from './dnb';

/** A compressed payload longer than this does not go in a URL. */
export const SHARE_MAX_LENGTH = 12000;
export const SHARE_PREFIX = '#z=';
export const SHARE_ROUTE = '/share';

export type ShareEncodeResult = { ok: true; hash: string } | { ok: false; reason: string };

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_LOOKUP: Record<string, number> = {};
for (let i = 0; i < B64_ALPHABET.length; i += 1) B64_LOOKUP[B64_ALPHABET[i]] = i;

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64_ALPHABET[(n >> 18) & 63];
    out += B64_ALPHABET[(n >> 12) & 63];
    out += B64_ALPHABET[(n >> 6) & 63];
    out += B64_ALPHABET[n & 63];
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const n = bytes[i] << 16;
    out += B64_ALPHABET[(n >> 18) & 63];
    out += B64_ALPHABET[(n >> 12) & 63];
  } else if (remaining === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += B64_ALPHABET[(n >> 18) & 63];
    out += B64_ALPHABET[(n >> 12) & 63];
    out += B64_ALPHABET[(n >> 6) & 63];
  }
  return out;
}

export function base64UrlToBytes(input: string): Uint8Array | null {
  const clean = input.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (!/^[A-Za-z0-9_-]*$/.test(clean)) return null;
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const value = B64_LOOKUP[clean[i]];
    if (value === undefined) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIndex] = (buffer >> bits) & 0xff;
      outIndex += 1;
    }
  }
  return out.subarray(0, outIndex);
}

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/** Compress the notebook into a `#z=...` hash, or explain why it does not fit. */
export function encodeShareHash(doc: NotebookDoc): ShareEncodeResult {
  let compressed: Uint8Array;
  try {
    const json = serializeNotebook(doc, 'source');
    compressed = deflateSync(encodeUtf8(json), { level: 9 });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `Could not compress this notebook: ${detail}` };
  }

  const hash = `${SHARE_PREFIX}${bytesToBase64Url(compressed)}`;
  if (hash.length > SHARE_MAX_LENGTH) {
    return {
      ok: false,
      reason: `This notebook is too large to share as a link (${hash.length} of ${SHARE_MAX_LENGTH} characters). Download the .dnb.json instead.`,
    };
  }
  return { ok: true, hash };
}

/** Absolute share URL for the current origin, or a reason it does not fit. */
export function buildShareUrl(doc: NotebookDoc, origin: string): ShareEncodeResult {
  const encoded = encodeShareHash(doc);
  if (!encoded.ok) return encoded;
  const base = origin.replace(/\/+$/, '');
  return { ok: true, hash: `${base}${SHARE_ROUTE}${encoded.hash}` };
}

/**
 * Decode a share hash back into a notebook. Accepts `#z=...`, `z=...`, a full
 * URL, or the bare base64url payload. Returns `null` for anything unusable.
 */
export function decodeShareHash(hash: string): NotebookDoc | null {
  if (typeof hash !== 'string' || hash.length === 0) return null;

  let payload = hash.trim();
  const zIndex = payload.indexOf('z=');
  if (zIndex >= 0) payload = payload.slice(zIndex + 2);
  payload = payload.replace(/^#+/, '').split('&')[0];

  if (!payload) return null;

  const bytes = base64UrlToBytes(payload);
  if (!bytes || bytes.length === 0) return null;

  let json: string;
  try {
    json = decodeUtf8(inflateSync(bytes));
  } catch {
    // Tolerate an uncompressed payload (handy while debugging share links).
    try {
      json = decodeUtf8(bytes);
    } catch {
      return null;
    }
  }

  try {
    return parseNotebook(json);
  } catch {
    return null;
  }
}
