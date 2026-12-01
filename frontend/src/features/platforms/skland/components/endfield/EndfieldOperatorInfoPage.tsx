import { UserOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Skeleton, theme } from "antd";
import { useState, type CSSProperties } from "react";
import { fetchEndfieldCatalog } from "@/features/platforms/skland/api/sklandApi";
import { apiError } from "@/shared/api/apiError";
import type { components } from "@/shared/api/generated/schema";
import { LOCAL_QUERY_STALE_MS } from "@/shared/lib/queryCache";
import { formatBeijing } from "@/shared/lib/time";
import styles from "./EndfieldOperatorInfoPage.module.css";

type Operator = components["schemas"]["EndfieldCatalogOperatorOut"];

function OperatorCard({ operator, releasedOn }: { operator: Operator; releasedOn: string }) {
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  const { avatar_url: avatar, available_at: availableAt } = operator;

  return (
    <li className={styles.operator}>
      <div className={styles.avatar}>
        {avatar && avatar !== failedAvatar ? (
          <img
            src={avatar}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailedAvatar(avatar)}
          />
        ) : (
          <UserOutlined aria-hidden="true" />
        )}
      </div>
      <span className={styles.operatorName}>{operator.name}</span>
      {operator.status === "upcoming" && (
        <div className={styles.availability}>
          <span>未开放</span>
          <time dateTime={availableAt ?? releasedOn}>
            {availableAt ? formatBeijing(availableAt, "YYYY-MM-DD") : releasedOn}
          </time>
        </div>
      )}
    </li>
  );
}

export function EndfieldOperatorInfoPage() {
  const { token } = theme.useToken();
  const catalog = useQuery({
    queryKey: ["skland", "endfield", "catalog"],
    queryFn: ({ signal }) => fetchEndfieldCatalog(signal),
    staleTime: LOCAL_QUERY_STALE_MS,
    retry: false,
  });

  if (catalog.isPending) {
    return (
      <Card aria-busy="true" aria-label="正在加载终末地干员资料">
        <Skeleton active title paragraph={{ rows: 3 }} />
      </Card>
    );
  }
  if (!catalog.data && catalog.isError) {
    return (
      <Alert
        showIcon
        type="error"
        message="加载终末地干员资料失败"
        description={apiError(catalog.error, "请稍后重试")}
        action={
          <Button size="small" loading={catalog.isFetching} onClick={() => void catalog.refetch()}>
            重新加载
          </Button>
        }
      />
    );
  }
  if (!catalog.data?.length) {
    return (
      <Card>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无干员资料" />
      </Card>
    );
  }

  const colors = {
    "--catalog-text": token.colorText,
    "--catalog-muted": token.colorTextSecondary,
    "--catalog-line": token.colorBorderSecondary,
    "--catalog-fill": token.colorFillQuaternary,
    "--catalog-avatar-placeholder": token.colorTextTertiary,
    "--catalog-upcoming": token.colorWarningText,
    "--catalog-upcoming-bg": token.colorWarningBg,
  } as CSSProperties;

  return (
    <Card style={colors} styles={{ body: { padding: "clamp(14px, 3vw, 28px)" } }}>
      <div className={styles.catalog}>
        {catalog.data.map((release) => (
          <section className={styles.release} key={release.version}>
            <header className={styles.releaseHeader}>
              <h2 className={styles.releaseName}>{release.name}</h2>
              <span className={styles.version}>v{release.version}</span>
              <time className={styles.releaseDate} dateTime={release.released_on}>
                {release.released_on}
              </time>
            </header>
            <ul className={styles.operators}>
              {release.operators.map((operator) => (
                <OperatorCard
                  key={operator.char_id}
                  operator={operator}
                  releasedOn={release.released_on}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Card>
  );
}
