import { Button, Result } from "antd";
import { useNavigate } from "react-router-dom";
import { useDocumentTitle } from "@/shared/hooks/documentTitle";

export function NotFoundPage() {
  const navigate = useNavigate();
  useDocumentTitle("页面不存在");
  return (
    <Result
      status="404"
      title="页面不存在"
      subTitle="链接可能已失效，或地址打错了。"
      extra={
        <Button type="primary" onClick={() => navigate("/")}>
          返回首页
        </Button>
      }
    />
  );
}
