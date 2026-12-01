import type { ReactNode } from "react";
import { Segmented } from "antd";
import { useSearchParams } from "react-router-dom";
import { SklandGameEventsPanel } from "@/features/platforms/skland/components/skland/SklandGameEventsPanel";
import { PageHeader } from "@/shared/ui/PageHeader";
import { EndfieldOperatorInfoPage } from "./EndfieldOperatorInfoPage";

type Pane = "calendar" | "operators";
type Props = { bound: boolean; bindFallback: ReactNode };

export function EndfieldBoxPanel({ bound, bindFallback }: Props) {
  const [searchParams, setSearchParams] = useSearchParams();
  const pane: Pane = searchParams.get("pane") === "operators" ? "operators" : "calendar";

  function selectPane(value: Pane) {
    if (value === pane) return;
    const next = new URLSearchParams(searchParams);
    if (value === "operators") next.set("pane", value);
    else next.delete("pane");
    setSearchParams(next);
  }

  return (
    <div>
      <PageHeader title="明日方舟：终末地" />
      <Segmented<Pane>
        aria-label="终末地页面"
        style={{ marginBottom: 16 }}
        value={pane}
        options={[
          { label: "活动日历", value: "calendar" },
          { label: "干员信息", value: "operators" },
        ]}
        onChange={selectPane}
      />
      {pane === "operators" ? (
        <EndfieldOperatorInfoPage />
      ) : bound ? (
        <SklandGameEventsPanel game="endfield" />
      ) : (
        bindFallback
      )}
    </div>
  );
}
