import { FileTextOutlined, InboxOutlined, PictureOutlined } from "@ant-design/icons";
import { Alert, Button, Modal, Radio, Space, Typography, Upload } from "antd";
import { useRef, useState } from "react";
import { apiError } from "@/shared/api/apiError";
import { useArticleUploads } from "../hooks/useArticleUploads";
import {
  ARTICLE_IMPORT_ACCEPT,
  prepareArticleImport,
  type ArticleImportPreview,
} from "../model/articleImport";
import styles from "./TavernEdit.module.css";

export function ArticleImportModal({
  body,
  published,
  onCancel,
  onApply,
}: {
  body: string;
  published: boolean;
  onCancel: () => void;
  onApply: (title: string, body: string) => void;
}) {
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<ArticleImportPreview>();
  const [localFiles, setLocalFiles] = useState<File[]>([]);
  const [mode, setMode] = useState<"append" | "replace">("append");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [stopped, setStopped] = useState(false);
  const uploads = useArticleUploads();
  const picker = useRef<HTMLInputElement>(null);
  const missing =
    preview?.localNames.filter((name) => !localFiles.some((f) => f.name === name)) ?? [];

  const selectDocument = async (file: File) => {
    setFileName(file.name);
    setPreview(undefined);
    setLocalFiles([]);
    setStopped(false);
    setBusy("正在读取文档…");
    setError("");
    try {
      setPreview(await prepareArticleImport(file));
    } catch (e) {
      setError(apiError(e, "无法读取文档，请检查文件格式"));
    } finally {
      setBusy("");
    }
  };

  const apply = async () => {
    if (!preview || busy) return;
    const batch = uploads.begin();
    if (!batch) return;
    setError("");
    setBusy("正在导入…");
    setStopped(false);
    try {
      const html = await preview.complete(
        localFiles,
        async (file, index, total) => (await batch.upload(file, index, total)).url,
        mode === "append" ? body : "",
      );
      if (!batch.signal.aborted) onApply(preview.title, html);
    } catch (e) {
      if (!batch.signal.aborted) setError(apiError(e, "导入失败，请重试"));
    } finally {
      if (batch.signal.aborted) setStopped(true);
      batch.finish();
      setBusy("");
    }
  };

  return (
    <Modal
      open
      title="导入文章"
      okText={busy || (stopped ? "继续导入" : "确认导入")}
      cancelText={uploads.progress ? "停止上传" : "取消"}
      confirmLoading={!!busy}
      okButtonProps={{
        disabled: !preview || missing.length > 0,
        danger: !!body && mode === "replace",
      }}
      cancelButtonProps={{ disabled: !!busy && !uploads.progress }}
      closable={!busy}
      maskClosable={!busy}
      keyboard={!busy}
      onCancel={uploads.progress ? uploads.cancel : onCancel}
      onOk={apply}
    >
      <Space direction="vertical" size="middle" className={styles.importContent}>
        <Upload.Dragger
          accept={ARTICLE_IMPORT_ACCEPT}
          disabled={!!busy}
          showUploadList={false}
          beforeUpload={(file, files) => {
            if (file === files[0]) void selectDocument(file);
            return Upload.LIST_IGNORE;
          }}
        >
          <p className="ant-upload-drag-icon">
            {fileName ? <FileTextOutlined /> : <InboxOutlined />}
          </p>
          <p className="ant-upload-text">{fileName || "点击选择或拖入文章"}</p>
          <p className="ant-upload-hint">
            {fileName ? "点击重新选择" : "DOC、DOCX、TXT、Markdown、HTML · 最大 50MB"}
          </p>
        </Upload.Dragger>
        {preview && (
          <div>
            <Typography.Paragraph ellipsis={{ rows: 2 }}>{preview.excerpt}</Typography.Paragraph>
            <Typography.Text type="secondary">识别到 {preview.imageCount} 处配图</Typography.Text>
          </div>
        )}
        {preview && /\.doc$/i.test(fileName) && (
          <Alert
            type="warning"
            showIcon
            message="请核对配图数量。旧版 DOC 的浮动图片可能无法读取，如有缺失请另存为 DOCX 后导入。"
          />
        )}
        {!!preview?.localNames.length && (
          <Space direction="vertical">
            <Button
              icon={<PictureOutlined />}
              disabled={!!busy}
              onClick={() => picker.current?.click()}
            >
              选择本地配图
            </Button>
            <input
              hidden
              type="file"
              ref={picker}
              multiple
              accept=".png,.jpg,.jpeg,.webp,.gif"
              onChange={(event) => {
                const chosen = Array.from(event.target.files || []);
                event.target.value = "";
                const next = new Map(localFiles.map((f) => [f.name, f]));
                for (const file of chosen) {
                  if (preview.localNames.includes(file.name)) next.set(file.name, file);
                }
                setLocalFiles([...next.values()]);
                setError("");
              }}
            />
            <Typography.Text type={missing.length ? "warning" : "success"}>
              {missing.length ? `请补选同名文件：${missing.join("、")}` : "本地配图已齐全"}
            </Typography.Text>
          </Space>
        )}
        {body && (
          <Radio.Group
            value={mode}
            disabled={!!busy}
            onChange={(event) => setMode(event.target.value)}
          >
            <Radio value="append">追加到文末</Radio>
            <Radio value="replace">替换正文</Radio>
          </Radio.Group>
        )}
        <Typography.Text type="secondary">
          原文档仅在本地解析。确认后上传内嵌和本地配图（每张不超过 20MB），网络图片保留原链接。
          {published && "当前文章已发布，导入后需手动保存才会更新公开页。"}
        </Typography.Text>
        {uploads.progress && <Typography.Text role="status">{uploads.progress}</Typography.Text>}
        {stopped && (
          <Typography.Text type="secondary">
            已停止上传。继续导入时会跳过已上传的图片。
          </Typography.Text>
        )}
        {error && <Alert showIcon type="error" message={error} />}
      </Space>
    </Modal>
  );
}
