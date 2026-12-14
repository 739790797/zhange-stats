import { useEffect, useRef, useState } from "react";
import { createArticleUploadQueue } from "../model/articleUploadQueue";

export function useArticleUploads() {
  const [enqueue] = useState(createArticleUploadQueue);
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState("");

  useEffect(() => () => active.current?.abort(), []);

  function begin() {
    if (active.current) return null;
    const controller = new AbortController();
    active.current = controller;
    setProgress("正在准备上传…");
    const { signal } = controller;
    return {
      signal,
      upload(file: File, index: number, total: number) {
        return enqueue(file, signal, (waiting) => {
          setProgress(
            waiting
              ? `已上传 ${index - 1}/${total}，排队等待，稍后自动继续`
              : `正在上传 ${index}/${total}`,
          );
        });
      },
      finish() {
        active.current = null;
        setProgress("");
      },
    };
  }

  return { begin, progress, cancel: () => active.current?.abort() };
}
