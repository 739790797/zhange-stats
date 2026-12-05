import { Button, Result, Space, Typography } from "antd";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { RouteFallback } from "@/app/router/RouteFallback";
import {
  chunkReloadPending,
  isChunkLoadError,
  reloadOnceForChunkError,
} from "@/app/lib/chunkReload";
import { reportClientError } from "@/app/telemetry/reportClientError";

const REPORT_DEDUPE_WINDOW_MS = 3000;
let lastReportedKey = "";
let lastReportedAt = 0;

function HomeNavigateButton() {
  const navigate = useNavigate();
  return <Button onClick={() => navigate("/")}>返回首页</Button>;
}

type Props = {
  /** pathname 变化时清掉错误，避免卡在旧页的 Result 上。 */
  resetKey: string;
  children: ReactNode;
};

type State = {
  error: Error | null;
  resetKey: string;
  requestId: string | null;
};

export class RouteErrorBoundary extends Component<Props, State> {
  state: State;

  constructor(props: Props) {
    super(props);
    this.state = { error: null, resetKey: props.resetKey, requestId: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State) {
    if (props.resetKey === state.resetKey) return null;
    return { error: null, resetKey: props.resetKey, requestId: null };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (chunkReloadPending() || isChunkLoadError(error)) {
      reloadOnceForChunkError();
      return;
    }
    console.error("route render", error, info.componentStack);
    const requestId = crypto.randomUUID?.() || String(Date.now());
    this.setState({ requestId });
    const dedupeKey = `${this.props.resetKey}::${error.name}:${error.message}`;
    const now = Date.now();
    if (dedupeKey === lastReportedKey && now - lastReportedAt < REPORT_DEDUPE_WINDOW_MS) {
      return;
    }
    lastReportedKey = dedupeKey;
    lastReportedAt = now;
    void reportClientError({
      message: error.message || "render error",
      componentStack: info.componentStack || "",
      pathname: this.props.resetKey,
      requestId,
      appVersion: __APP_VERSION__,
    });
  }

  render() {
    if (this.state.error && chunkReloadPending()) {
      return <RouteFallback />;
    }
    if (this.state.error && isChunkLoadError(this.state.error)) {
      return (
        <Result
          status="info"
          title="站点刚更新过"
          subTitle="这一页的文件已换成新版本，刷新页面后即可继续。"
          extra={
            <Button type="primary" onClick={() => window.location.reload()}>
              刷新页面
            </Button>
          }
        />
      );
    }
    if (this.state.error) {
      return (
        <Result
          status="error"
          title="页面出了点问题"
          subTitle={
            <Space direction="vertical" size={4}>
              <span>可以重试加载，或返回首页。</span>
              {this.state.requestId ? (
                <Typography.Text type="secondary">
                  编号 {this.state.requestId.slice(0, 8)}
                </Typography.Text>
              ) : null}
            </Space>
          }
          extra={
            <Space>
              <Button
                type="primary"
                onClick={() => this.setState({ error: null, requestId: null })}
              >
                重试
              </Button>
              <HomeNavigateButton />
            </Space>
          }
        />
      );
    }
    return this.props.children;
  }
}
