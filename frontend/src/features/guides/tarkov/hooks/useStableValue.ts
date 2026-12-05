import { useRef } from "react";

/** 结构相等时返回上一次的引用；给 memo 后仍会因上游新对象而抖动的派生值用。 */
export function useStableValue<T>(next: T, equal: (a: T, b: T) => boolean): T {
  const ref = useRef(next);
  if (ref.current !== next && !equal(ref.current, next)) ref.current = next;
  return ref.current;
}
