import { useState } from "react";

export function useImageFallback(sources: readonly (string | null | undefined)[]) {
  const candidates = [...new Set(sources.filter((source): source is string => Boolean(source)))];
  const key = JSON.stringify(candidates);
  const [attempt, setAttempt] = useState({ key, index: 0 });
  const index = attempt.key === key ? attempt.index : 0;

  return {
    src: candidates[index],
    onError: () => setAttempt({ key, index: index + 1 }),
  };
}
