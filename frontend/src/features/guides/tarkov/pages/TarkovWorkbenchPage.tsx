import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Space, Spin } from "antd";
import { apiError } from "@/shared/api/apiError";
import { TarkovItemsPageShell } from "@/features/guides/tarkov/components/TarkovItemsPageShell";
import { TarkovWorkbenchBuild } from "@/features/guides/tarkov/components/workbench/TarkovWorkbenchBuild";
import { TarkovWorkbenchEmpty } from "@/features/guides/tarkov/components/workbench/TarkovWorkbenchEmpty";
import { TarkovWorkbenchGunPickerModal } from "@/features/guides/tarkov/components/workbench/TarkovWorkbenchGunPickerModal";
import { TarkovWorkbenchGunsmithModal } from "@/features/guides/tarkov/components/workbench/TarkovWorkbenchGunsmithModal";
import styles from "@/features/guides/tarkov/components/workbench/TarkovWorkbenchBuild.module.css";
import { fetchTarkovWorkbenchGunsmithTasks } from "@/features/guides/tarkov/api/guidesApi";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import {
  TARKOV_WORKBENCH_PATH,
  tarkovWorkbenchHref,
} from "@/features/guides/tarkov/model/tarkovHomeNav";
import { findGunsmithSpec } from "@/features/guides/tarkov/model/tarkovWorkbenchGunsmith";

export default function TarkovWorkbenchPage() {
  const { gunId } = useParams<{ gunId?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const gameMode = useTarkovGameMode();
  const [pickOpen, setPickOpen] = useState(false);
  const [gunsmithOpen, setGunsmithOpen] = useState(false);
  const taskId = (searchParams.get("task") || "").trim();
  const objectiveId = (searchParams.get("obj") || "").trim();

  const gunsmithQuery = useQuery({
    queryKey: ["guides-tarkov-workbench-gunsmith-tasks", gameMode],
    queryFn: fetchTarkovWorkbenchGunsmithTasks,
    enabled: Boolean(taskId),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const spec = findGunsmithSpec(gunsmithQuery.data?.items, taskId, objectiveId);

  useEffect(() => {
    if (!taskId || gunId) return;
    if (!spec?.loadable || !spec.weapon_id) return;
    navigate(
      tarkovWorkbenchHref(spec.weapon_id, {
        taskId: spec.task_id,
        objectiveId: spec.objective_id || undefined,
      }),
      { replace: true },
    );
  }, [gunId, navigate, spec, taskId]);

  useEffect(() => {
    if (!gunId || !spec?.loadable || !spec.weapon_id) return;
    if (spec.weapon_id === gunId) return;
    navigate(
      tarkovWorkbenchHref(spec.weapon_id, {
        taskId: spec.task_id,
        objectiveId: spec.objective_id || undefined,
      }),
      { replace: true },
    );
  }, [gunId, navigate, spec]);

  const pickGun = (id: string) => {
    setPickOpen(false);
    navigate(tarkovWorkbenchHref(id));
  };

  const pickGunsmith = (row: {
    weapon_id: string;
    task_id: string;
    objective_id?: string;
    loadable?: boolean;
  }) => {
    setGunsmithOpen(false);
    if (!row.weapon_id) return;
    navigate(
      tarkovWorkbenchHref(row.weapon_id, {
        taskId: row.task_id,
        objectiveId: row.objective_id,
      }),
    );
  };

  return (
    <TarkovItemsPageShell
      title={gunId ? undefined : "枪械工作台"}
      crumbs={gunId ? [{ label: "改枪" }] : []}
      sectionLabel="工作台"
      sectionHref={TARKOV_WORKBENCH_PATH}
      fill
    >
      <div className={styles.stage}>
        {gunId ? (
          <TarkovWorkbenchBuild
            gunId={gunId}
            taskId={taskId}
            objectiveId={objectiveId}
            onChangeGun={() => setPickOpen(true)}
            onPickGunsmith={() => setGunsmithOpen(true)}
            onClearGunsmith={() => navigate(tarkovWorkbenchHref(gunId))}
          />
        ) : taskId && gunsmithQuery.isLoading ? (
          <div className={styles.status}>
            <Spin tip="加载枪匠任务…" />
          </div>
        ) : taskId && gunsmithQuery.isError ? (
          <div className={styles.status}>
            <Alert
              type="error"
              showIcon
              message="无法加载枪匠任务"
              description={apiError(gunsmithQuery.error, "请稍后重试或手动选择枪械")}
              action={
                <Space>
                  <Button size="small" onClick={() => void gunsmithQuery.refetch()}>
                    重试
                  </Button>
                  <Button size="small" onClick={() => navigate(TARKOV_WORKBENCH_PATH)}>
                    返回工作台
                  </Button>
                </Space>
              }
            />
          </div>
        ) : taskId && gunsmithQuery.isSuccess && (!spec?.loadable || !spec.weapon_id) ? (
          <div className={styles.status}>
            <Alert
              type="warning"
              showIcon
              message={
                objectiveId && !spec ? "指定的枪匠目标不存在或已失效" : "未找到对应的可加载枪匠任务"
              }
              description={
                objectiveId && !spec
                  ? `任务 ${taskId} 下的目标 ${objectiveId} 在当前模式不可用，已保留当前入口，请重新选择枪匠任务或枪械。`
                  : "该任务可能未包含工作台支持的改枪目标，你可以手动选择其他枪匠任务或枪械。"
              }
              action={
                <Space>
                  <Button size="small" onClick={() => setGunsmithOpen(true)}>
                    选择枪匠任务
                  </Button>
                  <Button size="small" onClick={() => setPickOpen(true)}>
                    选择枪械
                  </Button>
                </Space>
              }
            />
          </div>
        ) : (
          <TarkovWorkbenchEmpty
            onAdd={() => setPickOpen(true)}
            onGunsmith={() => setGunsmithOpen(true)}
          />
        )}
        <TarkovWorkbenchGunPickerModal
          open={pickOpen}
          onCancel={() => setPickOpen(false)}
          onPick={pickGun}
        />
        <TarkovWorkbenchGunsmithModal
          open={gunsmithOpen}
          onCancel={() => setGunsmithOpen(false)}
          onPick={pickGunsmith}
        />
      </div>
    </TarkovItemsPageShell>
  );
}
