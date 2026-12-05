import { Button, Result } from "antd";
import { useNavigate } from "react-router-dom";
import { useDocumentTitle } from "@/shared/hooks/documentTitle";

export function ForbiddenPage() {
  const navigate = useNavigate();
  useDocumentTitle("没有权限");
  return (
    <Result
      status="403"
      title="没有权限"
      subTitle="此页面仅管理员可访问。"
      extra={
        <Button type="primary" onClick={() => navigate("/")}>
          返回首页
        </Button>
      }
    />
  );
}
