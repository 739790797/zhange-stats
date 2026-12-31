import { GithubOutlined, QqOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  ConfigProvider,
  Divider,
  Form,
  Input,
  Space,
  Tag,
  Typography,
  message,
  theme,
} from "antd";
import { useState, type ReactNode } from "react";
import {
  fetchIntegrationsSettings,
  updateIntegrationsSettings,
} from "@/features/admin/api/integrationsApi";
import type {
  IntegrationsSettings,
  IntegrationsUpdate,
} from "@/features/admin/api/integrationsApi";
import { AdminPageHeader } from "@/features/admin/components/AdminPageHeader";
import { PlatformIcon } from "@/features/platforms/shared/components/PlatformIcon";
import { SecretFormItem } from "@/shared/ui/SecretFormItem";
import { hydrateForm, useHydrateUntouchedForm } from "@/features/admin/hooks/useFormHydration";
import { apiError } from "@/shared/api/apiError";
import styles from "./IntegrationsSettingsPage.module.css";
import { secretPayloadValue } from "@/shared/ui/secretInput";

type FormValues = {
  steam_api_key?: string;
  qq_app_id?: string;
  qq_app_key?: string;
  github_token?: string;
};

type SecretKey = "steam_api_key" | "qq_app_key" | "github_token";
type ClearFlags = Record<SecretKey, boolean>;

const NO_CLEAR: ClearFlags = {
  steam_api_key: false,
  qq_app_key: false,
  github_token: false,
};

function formValuesOf(data: IntegrationsSettings): FormValues {
  return {
    steam_api_key: "",
    qq_app_id: data.qq_app_id || "",
    qq_app_key: "",
    github_token: "",
  };
}

function toPayload(values: FormValues, clearing: ClearFlags): IntegrationsUpdate {
  return {
    steam_api_key: secretPayloadValue(values.steam_api_key, clearing.steam_api_key),
    qq_app_id: values.qq_app_id ?? "",
    qq_app_key: secretPayloadValue(values.qq_app_key, clearing.qq_app_key),
    github_token: secretPayloadValue(values.github_token, clearing.github_token),
    clear_steam_api_key: clearing.steam_api_key,
    clear_qq_app_key: clearing.qq_app_key,
    clear_github_token: clearing.github_token,
  };
}

function IntegrationMark({ children }: { children: ReactNode }) {
  const { token } = theme.useToken();
  return (
    <span
      style={{
        width: 40,
        height: 40,
        borderRadius: 10,
        background: token.colorFillSecondary,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        color: token.colorText,
        fontSize: 20,
      }}
    >
      {children}
    </span>
  );
}

function IntegrationBlock({
  icon,
  title,
  configured,
  status,
  children,
  divider = true,
}: {
  icon: ReactNode;
  title: string;
  configured?: boolean;
  status?: ReactNode;
  children: ReactNode;
  divider?: boolean;
}) {
  return (
    <>
      <div className={styles.blockContainer}>
        <div className={styles.blockGrid}>
          <div className={styles.blockMeta}>
            <Space align="start" size={12} style={{ width: "100%" }}>
              {icon}
              <div style={{ minWidth: 0 }}>
                <Typography.Text strong style={{ fontSize: 15 }}>
                  {title}
                </Typography.Text>
                {status ? (
                  <div style={{ marginTop: 4 }}>{status}</div>
                ) : configured == null ? null : (
                  <div style={{ marginTop: 4 }}>
                    <Tag color={configured ? "success" : "default"}>
                      {configured ? "已配置" : "未配置"}
                    </Tag>
                  </div>
                )}
              </div>
            </Space>
          </div>
          <div className={styles.blockBody}>{children}</div>
        </div>
      </div>
      {divider ? <Divider style={{ margin: "20px 0 28px" }} /> : null}
    </>
  );
}

export default function IntegrationsSettingsPage() {
  const queryClient = useQueryClient();
  const [form] = Form.useForm<FormValues>();
  const [clearing, setClearing] = useState<ClearFlags>(NO_CLEAR);

  const { data, isLoading } = useQuery({
    queryKey: ["integrations-settings"],
    queryFn: fetchIntegrationsSettings,
  });

  useHydrateUntouchedForm(form, data, formValuesOf);

  const clearProps = (key: SecretKey) => ({
    clearing: clearing[key],
    onClearingChange: (next: boolean) => setClearing((prev) => ({ ...prev, [key]: next })),
  });

  const save = useMutation({
    mutationFn: (payload: IntegrationsUpdate) => updateIntegrationsSettings(payload),
    onSuccess: (saved) => {
      message.success("集成密钥已保存");
      queryClient.setQueryData(["integrations-settings"], saved);
      hydrateForm(form, formValuesOf(saved));
      setClearing(NO_CLEAR);
      queryClient.invalidateQueries({ queryKey: ["integrations-status"] });
      queryClient.invalidateQueries({ queryKey: ["scheduled-jobs"] });
      queryClient.invalidateQueries({ queryKey: ["app-update-status"] });
    },
    onError: (e: unknown) => message.error(apiError(e, "保存失败")),
  });

  const saveButton = (
    <Button type="primary" htmlType="submit" loading={save.isPending}>
      保存
    </Button>
  );

  return (
    <ConfigProvider theme={{ components: { Form: { itemMarginBottom: 36 } } }}>
      <Form
        form={form}
        layout="vertical"
        disabled={isLoading}
        onFinish={(values) => {
          save.mutate(toPayload(values, clearing));
        }}
      >
        <AdminPageHeader title="集成密钥" subtitle="第三方密钥与连接配置" extra={saveButton} />
        <IntegrationBlock
          icon={
            <IntegrationMark>
              <PlatformIcon name="steam" size={22} />
            </IntegrationMark>
          }
          title="Steam"
          configured={data?.steam_configured}
        >
          <SecretFormItem
            name="steam_api_key"
            label="Web API Key"
            extra={
              <Typography.Link
                href="https://steamcommunity.com/dev/apikey"
                target="_blank"
                rel="noreferrer"
              >
                前往 Steam 申请 / 查看
              </Typography.Link>
            }
            style={{ marginBottom: 0 }}
            set={Boolean(data?.steam_api_key_set)}
            hint={data?.steam_api_key_hint}
            emptyPlaceholder="请输入 Steam Web API Key"
            {...clearProps("steam_api_key")}
          />
        </IntegrationBlock>

        <IntegrationBlock
          icon={
            <IntegrationMark>
              <QqOutlined />
            </IntegrationMark>
          }
          title="QQ 互联"
          configured={data?.qq_configured}
        >
          <div className={styles.qqGrid}>
            <div className={styles.qqCell}>
              <Form.Item name="qq_app_id" label="App ID" style={{ marginBottom: 0 }}>
                <Input placeholder="应用 ID" />
              </Form.Item>
            </div>
            <div className={styles.qqCell}>
              <SecretFormItem
                name="qq_app_key"
                label="App Key"
                style={{ marginBottom: 0 }}
                set={Boolean(data?.qq_app_key_set)}
                hint={data?.qq_app_key_hint}
                emptyPlaceholder="请输入 QQ App Key"
                {...clearProps("qq_app_key")}
              />
            </div>
          </div>
        </IntegrationBlock>

        <IntegrationBlock
          icon={
            <IntegrationMark>
              <GithubOutlined />
            </IntegrationMark>
          }
          title="GitHub"
          configured={data?.github_configured}
          divider={false}
        >
          <SecretFormItem
            name="github_token"
            label="Personal Access Token"
            style={{ marginBottom: 0 }}
            set={Boolean(data?.github_token_set)}
            hint={data?.github_token_hint}
            emptyPlaceholder="github_pat_… 或 ghp_…"
            {...clearProps("github_token")}
          />
        </IntegrationBlock>
      </Form>
    </ConfigProvider>
  );
}
