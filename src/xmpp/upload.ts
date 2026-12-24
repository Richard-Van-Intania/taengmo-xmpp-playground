import type { IQManager } from "./iq";
import { NS } from "./namespaces";

export interface UploadSlot {
  putUrl: string;
  getUrl: string;
  headers: Record<string, string>;
}

export interface UploadService {
  jid: string;
  maxFileSize: number | null;
}

export interface UploadOptions {
  file: File;
  service: UploadService;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

export interface UploadedFile {
  url: string;
  filename: string;
  size: number;
  contentType: string;
}

export function isTrustedUploadUrl(value: string): boolean {
  try {
    const url = new URL(value);

    return url.origin === "https://localhost:5443" && url.pathname.startsWith("/upload/") && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function requestUploadSlot(iq: IQManager, service: UploadService, file: File): Promise<UploadSlot> {
  if (service.maxFileSize !== null && file.size > service.maxFileSize) {
    throw new Error("File exceeds maximum upload size");
  }

  if (file.size === 0) {
    throw new Error("Empty files are not supported");
  }

  const request = document.createElementNS(NS.UPLOAD, "request");

  request.setAttribute("filename", file.name);

  request.setAttribute("size", String(file.size));

  request.setAttribute("content-type", file.type || "application/octet-stream");

  const response = await iq.request({
    type: "get",
    to: service.jid,
    payload: request,
    timeout: 15000,
  });

  const slot = response.getElementsByTagNameNS(NS.UPLOAD, "slot")[0];

  if (!slot) {
    throw new Error("Upload slot not found");
  }

  const put = slot.getElementsByTagNameNS(NS.UPLOAD, "put")[0];

  const get = slot.getElementsByTagNameNS(NS.UPLOAD, "get")[0];

  const putUrl = put?.getAttribute("url");
  const getUrl = get?.getAttribute("url");

  if (!putUrl || !getUrl) {
    throw new Error("Invalid upload slot");
  }

  if (!isTrustedUploadUrl(putUrl) || !isTrustedUploadUrl(getUrl)) {
    throw new Error("Untrusted upload URL");
  }

  const headers: Record<string, string> = {};

  for (const element of Array.from(put.getElementsByTagNameNS(NS.UPLOAD, "header"))) {
    const name = element
      .getAttribute("name")
      ?.replace(/[\r\n]/g, "")
      .toLowerCase();

    const value = element.textContent?.replace(/[\r\n]/g, "");

    if (!name || !value) continue;

    if (name === "cookie") {
      throw new Error("Cookie-based upload slots are unsupported by this browser client");
    }

    if (name === "authorization" || name === "expires") {
      headers[name] = value;
    }
  }

  return {
    putUrl,
    getUrl,
    headers,
  };
}
