"use client";

import Image from "next/image";
import { useState } from "react";
import { isTrustedUploadUrl } from "@/xmpp";

interface MessageAttachmentProps {
  url: string;
  isMine: boolean;
}

function getFilename(url: string): string {
  try {
    const pathname = new URL(url).pathname;

    const filename = pathname.split("/").pop();

    return filename ? decodeURIComponent(filename) : "Attachment";
  } catch {
    return "Attachment";
  }
}

function isImage(filename: string): boolean {
  return /\.(png|jpe?g|gif|webp|avif)$/i.test(filename);
}

export default function MessageAttachment({ url, isMine }: MessageAttachmentProps) {
  const [imageError, setImageError] = useState(false);

  if (!isTrustedUploadUrl(url)) {
    return null;
  }

  const filename = getFilename(url);

  if (isImage(filename) && !imageError) {
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" className="block">
        <Image src={url} alt={filename} loading="lazy" referrerPolicy="no-referrer" onError={() => setImageError(true)} className="h-48 w-64 max-w-full cursor-pointer rounded-lg object-contain" height={192} width={256} />
      </a>
    );
  }

  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={`flex items-center gap-3 rounded-lg p-3 ${isMine ? "bg-blue-800/50" : "bg-black/5 dark:bg-white/10"}`}>
      <span className="text-2xl">📄</span>

      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{filename}</p>

        <span className="text-xs underline">Open file</span>
      </div>
    </a>
  );
}
