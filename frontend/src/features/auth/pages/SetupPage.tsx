import { Alert, Button, Form, Input, Radio, Typography, message } from "antd";
import { useEffect, useState } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import {
  completeSetupAdmin,
  completeSetupDatabase,
  fetchSetupStatus,
} from "@/features/auth/api/setupApi";
import { fetchMe } from "@/features/auth/api/authApi";
import { AuthGuestShell } from "@/features/auth/components/AuthGuestShell";
import { apiError, apiStatus, isApiForbidden } from "@/shared/api/apiError";
import { displayNameRules } from "@/features/profile/model/displayName";
import { useAuthStore } from "@/features/auth/model/authStore";

const TOKEN_FILE_HINT =
  "在服务器 data/runtime/setup-token 文件里；run / install 脚本启动时会打印“安装令牌：…”。安装完成后自动作废。";
const TOKEN_REJECTED =
  "安装令牌缺失或不正确：请到服务器上查看 data/runtime/setup-token（或 run / install 输出的“安装令牌：…”），完整粘贴后重试。";

type TokenFormValues = { token: string };

type AdminFormValues = {
  display_name: string;
  email: string;
  password: string;
  confirm: string;
};

type DbFormValues = {
  engine: "sqlite" | "mysql";
  url?: string;
};

export default function SetupPage() {
  const navigate = useNavigate();
  const setUser = useAuthStore((s) => s.setUser);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [minLen, setMinLen] = useState(8);
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [needsDatabase, setNeedsDatabase] = useState(true);
  const [sqlitePath, setSqlitePath] = useState("var/data/zhange.sqlite");
  const [tokenRequired, setTokenRequired] = useState(false);
  const [tokenForm] = Form.useForm<TokenFormValues>();

  const refreshStatus = async () => {
    const status = await fetchSetupStatus();
    setNeedsSetup(status.needs_setup);
    setNeedsDatabase(Boolean(status.needs_database));
    setMinLen(status.min_password_length || 8);
    setTokenRequired(Boolean(status.token_required));
    if (status.sqlite_path) setSqlitePath(status.sqlite_path);
    return status;
  };

  /** null：令牌栏校验未过（错误已标在栏上）。 */
  const readSetupToken = async (): Promise<string | null> => {
    if (!tokenRequired) return "";
    try {
      const { token } = await tokenForm.validateFields();
      return token.trim();
    } catch {
      return null;
    }
  };

  const showSetupError = (e: unknown, fallback: string) => {
    if (isApiForbidden(e)) {
      if (tokenRequired) tokenForm.setFields([{ name: "token", errors: ["令牌不正确"] }]);
      else setTokenRequired(true);
      setError(TOKEN_REJECTED);
      return;
    }
    setError(apiError(e, fallback));
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const status = await refreshStatus();
        if (cancelled) return;
        setNeedsSetup(status.needs_setup);
      } catch {
        if (!cancelled) setNeedsSetup(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (needsSetup === false) {
    return <Navigate to="/login" replace />;
  }

  const onDatabase = async (values: DbFormValues) => {
    const token = await readSetupToken();
    if (token === null) return;
    setLoading(true);
    setError(null);
    try {
      const res = await completeSetupDatabase(
        {
          engine: values.engine,
          url: values.engine === "mysql" ? values.url : undefined,
        },
        token,
      );
      message.success(res.message);
      await refreshStatus();
    } catch (e: unknown) {
      if (apiStatus(e) === 409) {
        const latest = await refreshStatus().catch(() => null);
        if (latest && !latest.needs_database) {
          message.info("数据库已配置，继续创建管理员");
        } else {
          showSetupError(e, "配置数据库失败");
        }
      } else {
        showSetupError(e, "配置数据库失败");
      }
    } finally {
      setLoading(false);
    }
  };

  const onAdmin = async (values: AdminFormValues) => {
    if (values.password !== values.confirm) {
      setError("两次输入的密码不一致");
      return;
    }
    const token = await readSetupToken();
    if (token === null) return;
    setLoading(true);
    setError(null);
    try {
      await completeSetupAdmin(
        {
          email: values.email,
          display_name: values.display_name,
          password: values.password,
        },
        token,
      );
      const user = await fetchMe();
      setUser(user);
      message.success("初始化完成");
      navigate("/", { replace: true });
    } catch (e: unknown) {
      if (apiStatus(e) === 409) {
        message.info("系统已完成初始化，请直接登录");
        navigate("/login", { replace: true });
      } else {
        showSetupError(e, "初始化失败");
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthGuestShell
      width={480}
      brand
      brandTitleSize={32}
      headerMarginBottom={28}
      title="安装"
      subtitle={needsDatabase ? "首次安装 · 选择数据库" : "首次安装 · 创建管理员账号"}
    >
      {error ? <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} /> : null}

      {tokenRequired ? (
        <Form form={tokenForm} layout="vertical" requiredMark={false}>
          <Form.Item
            name="token"
            label="安装令牌"
            rules={[{ required: true, whitespace: true, message: "请填写安装令牌" }]}
            extra={TOKEN_FILE_HINT}
          >
            <Input
              size="large"
              placeholder="粘贴 setup-token 文件内容"
              autoComplete="off"
              spellCheck={false}
            />
          </Form.Item>
        </Form>
      ) : null}

      {needsDatabase ? (
        <Form
          layout="vertical"
          onFinish={onDatabase}
          requiredMark={false}
          initialValues={{ engine: "sqlite" }}
        >
          <Form.Item name="engine" label="存储引擎">
            <Radio.Group>
              <Radio value="sqlite">SQLite（开发和轻量部署）</Radio>
              <Radio value="mysql">外部 MariaDB 11.4+（生产）</Radio>
            </Radio.Group>
          </Form.Item>
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) =>
              getFieldValue("engine") === "sqlite" ? (
                <Typography.Paragraph type="secondary">
                  数据文件：{sqlitePath}。生产请使用 MariaDB 11.4+。
                </Typography.Paragraph>
              ) : (
                <Form.Item
                  name="url"
                  label="连接串"
                  rules={[{ required: true, message: "请填写连接串" }]}
                  extra="CI 验证 MariaDB 11.8，不支持 MySQL 8.0。连接串示例：mysql+pymysql://user:pass@127.0.0.1:3306/zhange_stats"
                >
                  <Input size="large" placeholder="mysql+pymysql://..." />
                </Form.Item>
              )
            }
          </Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={loading || needsSetup === null}
            style={{ marginTop: 8 }}
          >
            下一步
          </Button>
        </Form>
      ) : (
        <Form layout="vertical" onFinish={onAdmin} requiredMark={false}>
          <Form.Item
            name="display_name"
            label="显示名"
            rules={[{ required: true, message: "请输入显示名" }, ...displayNameRules]}
          >
            <Input size="large" placeholder="例如：管理员" autoComplete="nickname" />
          </Form.Item>
          <Form.Item
            name="email"
            label="邮箱"
            rules={[
              { required: true, message: "请输入邮箱" },
              { type: "email", message: "邮箱格式不正确" },
            ]}
          >
            <Input size="large" placeholder="用于登录" autoComplete="email" />
          </Form.Item>
          <Form.Item
            name="password"
            label="密码"
            rules={[
              { required: true, message: "请输入密码" },
              { min: minLen, message: `至少 ${minLen} 位` },
            ]}
            extra={`至少 ${minLen} 位，勿使用常见弱口令`}
          >
            <Input.Password size="large" autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            name="confirm"
            label="确认密码"
            rules={[{ required: true, message: "请再次输入密码" }]}
          >
            <Input.Password size="large" autoComplete="new-password" />
          </Form.Item>
          <Button
            type="primary"
            htmlType="submit"
            size="large"
            block
            loading={loading || needsSetup === null}
            style={{ marginTop: 8 }}
          >
            完成安装并进入
          </Button>
        </Form>
      )}
    </AuthGuestShell>
  );
}
