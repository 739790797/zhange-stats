import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  message,
  theme,
} from "antd";
import {
  fetchRuntimeEnv,
  testRuntimeDatabase,
  testRuntimeRedis,
  updateRuntimeEnv,
} from "@/features/admin/api/runtimeEnvApi";
import { fetchRuntimeHealth } from "@/features/admin/api/runtimeHealthApi";
import type { RuntimeHealthService } from "@/features/admin/api/runtimeHealthApi";
import type { RuntimeEnvSettings } from "@/features/admin/api/runtimeEnvApi";
import { AdminPageHeader } from "@/features/admin/components/AdminPageHeader";
import { hydrateForm, useHydrateUntouchedForm } from "@/features/admin/hooks/useFormHydration";
import { apiError } from "@/shared/api/apiError";
import { runtimeEnvRiskNotes } from "@/features/admin/model/runtimeEnvRisks";
import {
  MYSQL_CONN_DEFAULTS,
  REDIS_CONN_DEFAULTS,
  composeMysqlUrl,
  composeRedisUrl,
  parseMysqlUrl,
  parseRedisUrl,
} from "@/features/admin/model/runtimeConn";
import { healthById, healthHint, healthMeta } from "@/features/admin/model/runtimeHealth";

type DbForm = {
  db_engine: "sqlite" | "mysql";
  db_path: string;
  host: string;
  port: number | null;
  user: string;
  password: string;
  database: string;
};

type RedisForm = {
  host: string;
  port: number | null;
  user: string;
  password: string;
  db: number | null;
  tls: boolean;
};

type EnvForm = {
  app_env: string;
  cors_origins: string;
  cors_origin_regex: string;
  csp_enforce: boolean;
  trust_x_forwarded_for: boolean;
  rate_limit_enabled: boolean;
};

type EnvField = keyof EnvForm;

const ENV_FIELDS: EnvField[] = [
  "app_env",
  "cors_origins",
  "cors_origin_regex",
  "csp_enforce",
  "trust_x_forwarded_for",
  "rate_limit_enabled",
];

const ENV_LOCKED_TEXT = "由环境变量锁定";

function dbValuesOf(data: RuntimeEnvSettings): DbForm {
  const mysql = parseMysqlUrl(data.db_url || "");
  return {
    db_engine: data.db_engine === "mysql" ? "mysql" : "sqlite",
    db_path: data.db_path || "",
    host: mysql.host,
    port: mysql.port,
    user: mysql.user,
    password: mysql.password,
    database: mysql.database,
  };
}

function redisValuesOf(data: RuntimeEnvSettings): RedisForm {
  return parseRedisUrl(data.redis_url || "");
}

function envValuesOf(data: RuntimeEnvSettings): EnvForm {
  return {
    app_env: data.app_env || "development",
    cors_origins: data.cors_origins || "",
    cors_origin_regex: data.cors_origin_regex || "",
    csp_enforce: Boolean(data.csp_enforce),
    trust_x_forwarded_for: Boolean(data.trust_x_forwarded_for),
    rate_limit_enabled: data.rate_limit_enabled !== false,
  };
}

function EnvLockedAlert({ name }: { name: string }) {
  return (
    <Alert
      type="info"
      showIcon
      style={{ marginBottom: 12 }}
      message={`${ENV_LOCKED_TEXT}（${name}）`}
      description="此处只读；请在服务器上修改环境变量后重启。"
    />
  );
}

function isFormValidateError(e: unknown): boolean {
  return Boolean(
    e && typeof e === "object" && Array.isArray((e as { errorFields?: unknown }).errorFields),
  );
}

function HealthChip({ item }: { item?: RuntimeHealthService }) {
  if (!item) return null;
  const meta = healthMeta(item.status);
  return (
    <Tag color={meta.color} title={healthHint(item) || undefined} style={{ margin: 0 }}>
      {meta.label}
    </Tag>
  );
}

function CardActions({
  onTest,
  testLoading,
  onClear,
  clearLabel,
  clearLoading,
  saveLoading,
  saveDisabled,
}: {
  onTest?: () => void;
  testLoading?: boolean;
  onClear?: () => void;
  clearLabel?: string;
  clearLoading?: boolean;
  saveLoading: boolean;
  saveDisabled?: boolean;
}) {
  return (
    <div style={{ marginTop: "auto", paddingTop: 8 }}>
      <Space wrap>
        {onTest ? (
          <Button htmlType="button" loading={testLoading} onClick={onTest}>
            测试连接
          </Button>
        ) : null}
        {onClear ? (
          <Button danger htmlType="button" loading={clearLoading} onClick={onClear}>
            {clearLabel || "清空"}
          </Button>
        ) : null}
        <Button type="primary" htmlType="submit" loading={saveLoading} disabled={saveDisabled}>
          保存
        </Button>
      </Space>
    </div>
  );
}

const portItemRules = [
  { required: true, message: "请填写端口" },
  { type: "number" as const, min: 1, max: 65535, message: "端口 1～65535" },
];

function mysqlUrlFromForm(values: DbForm): string {
  return composeMysqlUrl({
    host: values.host,
    port: values.port ?? MYSQL_CONN_DEFAULTS.port,
    user: values.user,
    password: values.password,
    database: values.database,
  });
}

function redisUrlFromForm(values: RedisForm): string {
  return composeRedisUrl({
    host: values.host,
    port: values.port ?? REDIS_CONN_DEFAULTS.port,
    user: values.user || "",
    password: values.password || "",
    db: values.db ?? REDIS_CONN_DEFAULTS.db,
    tls: Boolean(values.tls),
  });
}

export default function RuntimeEnvPage() {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [dbForm] = Form.useForm<DbForm>();
  const [redisForm] = Form.useForm<RedisForm>();
  const [envForm] = Form.useForm<EnvForm>();
  const dbEngine = Form.useWatch("db_engine", dbForm);

  const envQuery = useQuery({
    queryKey: ["runtime-env"],
    queryFn: fetchRuntimeEnv,
  });
  const healthQuery = useQuery({
    queryKey: ["runtime-health"],
    queryFn: fetchRuntimeHealth,
  });

  const data = envQuery.data;
  const dbHealth = healthById(healthQuery.data?.services, "database");
  const redisHealth = healthById(healthQuery.data?.services, "redis");
  const locked = new Set(data?.env_locked ?? []);
  const dbLocked = ["db_engine", "db_path", "db_url"].some((f) => locked.has(f));
  const redisLocked = locked.has("redis_url");
  const envLocked = (field: EnvField) => locked.has(field);
  const envLockedExtra = (field: EnvField) => (envLocked(field) ? ENV_LOCKED_TEXT : undefined);

  useHydrateUntouchedForm(dbForm, data, dbValuesOf);
  useHydrateUntouchedForm(redisForm, data, redisValuesOf);
  useHydrateUntouchedForm(envForm, data, envValuesOf);

  const onSaved = (res: RuntimeEnvSettings) => {
    queryClient.setQueryData(["runtime-env"], res);
    void queryClient.invalidateQueries({ queryKey: ["runtime-health"] });
    if (res.restart_required) {
      message.success("已写入配置，请重启后端使运行环境生效");
    } else {
      message.success("运行环境已保存");
    }
  };

  const onSaveError = (e: unknown) =>
    message.error({ content: apiError(e, "保存失败"), duration: 8 });
  const saveDb = useMutation({
    mutationFn: (payload: Parameters<typeof updateRuntimeEnv>[0]) => updateRuntimeEnv(payload),
    onSuccess: (res) => {
      onSaved(res);
      hydrateForm(dbForm, dbValuesOf(res));
    },
    onError: onSaveError,
  });
  const saveRedis = useMutation({
    mutationFn: (payload: Parameters<typeof updateRuntimeEnv>[0]) => updateRuntimeEnv(payload),
    onSuccess: (res) => {
      onSaved(res);
      hydrateForm(redisForm, redisValuesOf(res));
    },
    onError: onSaveError,
  });
  const saveEnv = useMutation({
    mutationFn: (payload: Parameters<typeof updateRuntimeEnv>[0]) => updateRuntimeEnv(payload),
    onSuccess: (res) => {
      onSaved(res);
      hydrateForm(envForm, envValuesOf(res));
    },
    onError: onSaveError,
  });

  const submitEnv = (values: EnvForm) => {
    const payload: Partial<EnvForm> = {
      app_env: values.app_env,
      cors_origins: values.cors_origins || "",
      cors_origin_regex: values.cors_origin_regex || "",
      csp_enforce: Boolean(values.csp_enforce),
      trust_x_forwarded_for: Boolean(values.trust_x_forwarded_for),
      rate_limit_enabled: Boolean(values.rate_limit_enabled),
    };
    for (const field of ENV_FIELDS) {
      if (envLocked(field)) delete payload[field];
    }
    const notes = data ? runtimeEnvRiskNotes(envValuesOf(data), payload) : [];
    if (!notes.length) {
      saveEnv.mutate(payload);
      return;
    }
    Modal.confirm({
      title: "确认保存这些运行环境改动？",
      content: (
        <ul style={{ paddingLeft: 20, margin: "8px 0 0" }}>
          {notes.map((note) => (
            <li key={note} style={{ marginBottom: 6 }}>
              {note}
            </li>
          ))}
        </ul>
      ),
      okText: "确认保存",
      okButtonProps: { danger: true },
      cancelText: "取消",
      width: 520,
      onOk: () => {
        saveEnv.mutate(payload);
      },
    });
  };
  const envAllLocked = ENV_FIELDS.every(envLocked);

  const confirmClearRedis = () => {
    Modal.confirm({
      title: "确认清空 Redis 配置？",
      content: "清空并重启后，限流、验证码与锁将回退为单进程内存模式。",
      okText: "确认清空",
      okButtonProps: { danger: true },
      cancelText: "取消",
      onOk: () => {
        saveRedis.mutate({ clear_redis_url: true });
      },
    });
  };

  const onTested = (res: Awaited<ReturnType<typeof testRuntimeDatabase>>) => {
    if (res.ok) {
      const ms =
        res.latency_ms != null && Number.isFinite(res.latency_ms)
          ? `（${Math.round(res.latency_ms)}ms）`
          : "";
      message.success(`${res.message}${ms}`);
    } else {
      message.warning(res.message);
    }
  };

  const testDb = useMutation({
    mutationFn: async () => {
      const values = await dbForm.validateFields();
      if (values.db_engine === "mysql") {
        return testRuntimeDatabase({
          db_engine: "mysql",
          db_path: values.db_path || "",
          db_url: mysqlUrlFromForm(values),
        });
      }
      return testRuntimeDatabase({
        db_engine: "sqlite",
        db_path: values.db_path || "",
        db_url: "",
      });
    },
    onSuccess: onTested,
    onError: (e: unknown) => {
      if (isFormValidateError(e)) return;
      message.error(apiError(e, "测试失败"));
    },
  });

  const testRedis = useMutation({
    mutationFn: async () => {
      const redis_url = redisUrlFromForm(redisForm.getFieldsValue());
      if (!redis_url) {
        return { ok: false, message: "请填写主机后再测试", latency_ms: null };
      }
      return testRuntimeRedis({ redis_url });
    },
    onSuccess: onTested,
    onError: (e: unknown) => message.error(apiError(e, "测试失败")),
  });

  const cardStyle = {
    width: "100%",
    display: "flex",
    flexDirection: "column" as const,
    borderColor: token.colorBorderSecondary,
    background: token.colorFillAlter,
  };
  const cardBody = {
    flex: 1,
    display: "flex",
    flexDirection: "column" as const,
  };
  const formStyle = {
    flex: 1,
    display: "flex",
    flexDirection: "column" as const,
    minHeight: 0,
  };
  const loading = envQuery.isLoading;
  const cardLoading = loading && !data;
  const colStyle = { display: "flex" as const, minWidth: 0 };
  const mysqlRequired = dbEngine === "mysql";

  return (
    <div>
      <AdminPageHeader title="运行环境" />
      {data?.restart_required ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="配置已保存，请重启后端进程后再核对。"
        />
      ) : null}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(min(320px, 100%), 1fr))",
          gap: 16,
          alignItems: "stretch",
        }}
      >
        <div style={colStyle}>
          <Card
            title="数据库"
            size="small"
            extra={<HealthChip item={dbHealth} />}
            style={cardStyle}
            styles={{ body: cardBody }}
            loading={cardLoading}
          >
            {dbLocked ? <EnvLockedAlert name="DATABASE_URL" /> : null}
            <Form
              form={dbForm}
              layout="vertical"
              requiredMark={false}
              disabled={loading || dbLocked}
              initialValues={{
                db_engine: "sqlite",
                ...MYSQL_CONN_DEFAULTS,
              }}
              style={formStyle}
              onFinish={(values) => {
                if (values.db_engine === "mysql") {
                  saveDb.mutate({
                    db_engine: "mysql",
                    db_path: values.db_path || "",
                    db_url: mysqlUrlFromForm(values),
                  });
                  return;
                }
                saveDb.mutate({
                  db_engine: "sqlite",
                  db_path: values.db_path || "",
                  db_url: "",
                });
              }}
            >
              <Form.Item
                name="db_engine"
                label="引擎"
                rules={[{ required: true, message: "请选择数据库" }]}
              >
                <Radio.Group
                  optionType="button"
                  block
                  options={[
                    { value: "sqlite", label: "SQLite" },
                    { value: "mysql", label: "MariaDB 11.4+" },
                  ]}
                />
              </Form.Item>
              {mysqlRequired ? (
                <>
                  <Row gutter={8}>
                    <Col span={16}>
                      <Form.Item
                        name="host"
                        label="主机"
                        rules={[{ required: true, message: "请填写主机" }]}
                      >
                        <Input placeholder="127.0.0.1" autoComplete="off" />
                      </Form.Item>
                    </Col>
                    <Col span={8}>
                      <Form.Item name="port" label="端口" rules={portItemRules}>
                        <InputNumber min={1} max={65535} precision={0} style={{ width: "100%" }} />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Row gutter={8}>
                    <Col span={12}>
                      <Form.Item
                        name="user"
                        label="用户名"
                        rules={[{ required: true, message: "请填写用户名" }]}
                      >
                        <Input placeholder="root" autoComplete="off" />
                      </Form.Item>
                    </Col>
                    <Col span={12}>
                      <Form.Item
                        name="password"
                        label="密码"
                        extra={
                          data?.db_password_set
                            ? "已保存密码，留空保持不变；变更主机、端口或用户名须重新填写"
                            : undefined
                        }
                      >
                        <Input.Password
                          placeholder={data?.db_password_set ? "已设置（留空保持不变）" : undefined}
                          autoComplete="new-password"
                        />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item
                    name="database"
                    label="数据库"
                    rules={[{ required: true, message: "请填写数据库名" }]}
                  >
                    <Input placeholder="zhange" autoComplete="off" />
                  </Form.Item>
                </>
              ) : (
                <Form.Item name="db_path" label="数据文件">
                  <Input placeholder="data/runtime/zhange.sqlite" />
                </Form.Item>
              )}
              {dbLocked ? null : (
                <CardActions
                  onTest={() => testDb.mutate()}
                  testLoading={testDb.isPending}
                  saveLoading={saveDb.isPending}
                />
              )}
            </Form>
          </Card>
        </div>

        <div style={colStyle}>
          <Card
            title="Redis"
            size="small"
            extra={<HealthChip item={redisHealth} />}
            style={cardStyle}
            styles={{ body: cardBody }}
            loading={cardLoading}
          >
            {redisLocked ? <EnvLockedAlert name="REDIS_URL" /> : null}
            <Form
              form={redisForm}
              layout="vertical"
              requiredMark={false}
              disabled={loading || redisLocked}
              initialValues={REDIS_CONN_DEFAULTS}
              style={formStyle}
              onFinish={(values) => {
                const redisUrl = redisUrlFromForm(values);
                if (!redisUrl) {
                  if (data?.redis_url_set) {
                    confirmClearRedis();
                  } else {
                    message.info("未配置 Redis");
                  }
                  return;
                }
                saveRedis.mutate({
                  redis_url: redisUrl,
                });
              }}
            >
              <Form.Item name="user" hidden>
                <Input />
              </Form.Item>
              <Row gutter={8}>
                <Col span={16}>
                  <Form.Item name="host" label="主机">
                    <Input placeholder="127.0.0.1" autoComplete="off" />
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item name="port" label="端口">
                    <InputNumber
                      min={1}
                      max={65535}
                      precision={0}
                      placeholder="6379"
                      style={{ width: "100%" }}
                    />
                  </Form.Item>
                </Col>
              </Row>
              <Form.Item
                name="password"
                label="密码"
                extra={
                  data?.redis_password_set
                    ? "已保存密码，留空保持不变；变更主机、端口或 TLS 须重新填写"
                    : undefined
                }
              >
                <Input.Password
                  placeholder={data?.redis_password_set ? "已设置（留空保持不变）" : undefined}
                  autoComplete="new-password"
                />
              </Form.Item>
              <Row gutter={8}>
                <Col span={12}>
                  <Form.Item name="db" label="库号">
                    <InputNumber min={0} precision={0} style={{ width: "100%" }} />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item name="tls" label="TLS" valuePropName="checked">
                    <Switch checkedChildren="rediss" unCheckedChildren="redis" />
                  </Form.Item>
                </Col>
              </Row>
              {redisLocked ? null : (
                <CardActions
                  onTest={() => testRedis.mutate()}
                  testLoading={testRedis.isPending}
                  onClear={data?.redis_url_set ? confirmClearRedis : undefined}
                  clearLabel="清空 Redis"
                  clearLoading={saveRedis.isPending}
                  saveLoading={saveRedis.isPending}
                />
              )}
            </Form>
          </Card>
        </div>

        <div style={colStyle}>
          <Card
            title="环境"
            size="small"
            style={cardStyle}
            styles={{ body: cardBody }}
            loading={cardLoading}
          >
            <Form
              form={envForm}
              layout="vertical"
              requiredMark={false}
              disabled={loading}
              style={formStyle}
              onFinish={submitEnv}
            >
              <Form.Item
                name="app_env"
                label="APP_ENV"
                rules={[{ required: true, message: "请选择环境" }]}
                extra={envLockedExtra("app_env")}
              >
                <Select
                  disabled={envLocked("app_env")}
                  options={[
                    { value: "development", label: "development" },
                    { value: "production", label: "production" },
                  ]}
                />
              </Form.Item>
              <Form.Item
                name="cors_origins"
                label="CORS_ORIGINS"
                extra={envLockedExtra("cors_origins")}
              >
                <Input
                  placeholder="https://stats.example.com"
                  disabled={envLocked("cors_origins")}
                />
              </Form.Item>
              <Form.Item
                name="cors_origin_regex"
                label="CORS_ORIGIN_REGEX"
                extra={envLockedExtra("cors_origin_regex")}
              >
                <Input disabled={envLocked("cors_origin_regex")} />
              </Form.Item>
              <Row gutter={16}>
                <Col span={12}>
                  <Form.Item
                    name="csp_enforce"
                    label="强制 CSP"
                    valuePropName="checked"
                    extra={envLockedExtra("csp_enforce")}
                  >
                    <Switch
                      checkedChildren="enforce"
                      unCheckedChildren="Report-Only"
                      disabled={envLocked("csp_enforce")}
                    />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    name="trust_x_forwarded_for"
                    label="信任 X-Forwarded-For"
                    valuePropName="checked"
                    extra={envLockedExtra("trust_x_forwarded_for")}
                  >
                    <Switch disabled={envLocked("trust_x_forwarded_for")} />
                  </Form.Item>
                </Col>
                <Col span={12}>
                  <Form.Item
                    name="rate_limit_enabled"
                    label="接口限流"
                    valuePropName="checked"
                    extra={envLockedExtra("rate_limit_enabled")}
                  >
                    <Switch
                      checkedChildren="开"
                      unCheckedChildren="关"
                      disabled={envLocked("rate_limit_enabled")}
                    />
                  </Form.Item>
                </Col>
              </Row>
              <CardActions saveLoading={saveEnv.isPending} saveDisabled={envAllLocked} />
            </Form>
          </Card>
        </div>
      </div>
    </div>
  );
}
