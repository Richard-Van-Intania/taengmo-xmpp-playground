"use client";

import Image from "next/image";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import type { UploadService } from "@/xmpp";

interface FileUploadProps {
  service: UploadService | null;
  disabled?: boolean;

  onUpload: (file: File, onProgress: (progress: number) => void, signal: AbortSignal) => Promise<void>;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }

  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

export default function FileUpload({ service, disabled = false, onUpload }: FileUploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  const controllerRef = useRef<AbortController | null>(null);

  const [file, setFile] = useState<File | null>(null);

  const [preview, setPreview] = useState<string | null>(null);

  const [progress, setProgress] = useState(0);

  const [uploading, setUploading] = useState(false);

  const [error, setError] = useState("");

  useEffect(() => {
    if (!file?.type.startsWith("image/")) {
      setPreview(null);
      return;
    }

    const url = URL.createObjectURL(file);

    setPreview(url);

    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
    };
  }, []);

  function handleSelect(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.target.files?.[0];

    event.target.value = "";

    if (!selected || !service) return;

    setError("");
    setFile(null);
    setProgress(0);

    if (selected.size === 0) {
      setError("Empty files are not supported");
      return;
    }

    if (service.maxFileSize !== null && selected.size > service.maxFileSize) {
      setError(`Maximum file size is ${formatFileSize(service.maxFileSize)}`);

      return;
    }

    setFile(selected);
  }

  async function handleUpload() {
    if (!file || !service || disabled || uploading || controllerRef.current) {
      return;
    }

    const controller = new AbortController();

    controllerRef.current = controller;

    setUploading(true);
    setProgress(0);
    setError("");

    try {
      await onUpload(file, setProgress, controller.signal);

      setFile(null);
      setProgress(0);
    } catch (error) {
      if (controller.signal.aborted) {
        setError("Upload cancelled");
      } else {
        setError(error instanceof Error ? error.message : "Upload failed");
      }
    } finally {
      controllerRef.current = null;
      setUploading(false);
    }
  }

  function handleCancel() {
    if (uploading) {
      controllerRef.current?.abort();
      return;
    }

    setFile(null);
    setProgress(0);
    setError("");
  }

  return (
    <div className="flex w-full max-w-5xl flex-col gap-3">
      <input ref={inputRef} type="file" className="hidden" onChange={handleSelect} />

      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={disabled || !service || uploading}
          onClick={() => inputRef.current?.click()}
          className="cursor-pointer rounded-lg border border-gray-300 px-4 py-2 text-sm hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
        >
          📎 Attach file
        </button>

        {service?.maxFileSize != null && <span className="text-xs text-gray-400">Max {formatFileSize(service.maxFileSize)}</span>}
      </div>

      {file && (
        <div className="flex flex-col gap-3 rounded-xl border border-gray-200 p-3 dark:border-neutral-700">
          {preview && <Image src={preview} alt="Attachment" width={400} height={400} unoptimized className="h-auto max-w-full rounded-lg" />}
          <div>
            <p className="truncate text-sm font-medium">{file.name}</p>

            <p className="text-xs text-gray-400">{formatFileSize(file.size)}</p>
          </div>

          {uploading && (
            <div className="flex items-center gap-3">
              <progress value={progress} max={100} className="h-2 flex-1" />

              <span className="text-xs">{progress}%</span>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={handleCancel} className="cursor-pointer rounded-lg border border-gray-300 px-4 py-2 text-sm dark:border-neutral-700">
              Cancel
            </button>

            <button type="button" onClick={handleUpload} disabled={uploading || disabled} className="cursor-pointer rounded-lg bg-blue-600 px-4 py-2 text-sm text-white disabled:opacity-50">
              {uploading ? "Uploading..." : "Send file"}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-red-500">
          {error}
        </p>
      )}
    </div>
  );
}
