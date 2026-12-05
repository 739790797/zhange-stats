import { useCallback, useEffect, useRef, useState } from "react";
import {
  readRaidPrepObjectiveDoneWithLegacy,
  toggleRaidPrepObjectiveDone,
  writeRaidPrepObjectiveDone,
  type RaidPrepSkipMap,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";

export function useRaidPrepObjectiveDone(scope: string, legacyScopes: readonly string[] = []) {
  const legacyKey = legacyScopes.filter(Boolean).join("\0");
  const [done, setDone] = useState(() => readRaidPrepObjectiveDoneWithLegacy(scope, legacyScopes));
  const doneRef = useRef(done);
  doneRef.current = done;
  useEffect(() => {
    const next = readRaidPrepObjectiveDoneWithLegacy(scope, legacyKey ? legacyKey.split("\0") : []);
    doneRef.current = next;
    setDone(next);
    if (scope) writeRaidPrepObjectiveDone(scope, next);
  }, [legacyKey, scope]);
  const toggle = useCallback(
    (taskId: string, objectiveId: string) => {
      const next = toggleRaidPrepObjectiveDone(doneRef.current, taskId, objectiveId);
      doneRef.current = next;
      writeRaidPrepObjectiveDone(scope, next);
      setDone(next);
    },
    [scope],
  );
  const replace = useCallback(
    (next: RaidPrepSkipMap) => {
      const copy = new Map<string, Set<string>>();
      for (const [taskId, ids] of next) copy.set(taskId, new Set(ids));
      doneRef.current = copy;
      writeRaidPrepObjectiveDone(scope, copy);
      setDone(copy);
    },
    [scope],
  );
  return [done, toggle, replace] as const;
}
