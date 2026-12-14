import { ImportOutlined, SettingOutlined } from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Form, Input, Modal, Result, Select, Spin, Tooltip, message } from "antd";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  createArticle,
  fetchAdminArticle,
  fetchArticleCapabilities,
  fetchArticleCategories,
  patchArticle,
  type ArticleDetail,
} from "@/features/articles/api/articlesApi";
import { useArticleUploads } from "@/features/articles/hooks/useArticleUploads";
import { ArticleComposer } from "@/features/articles/components/ArticleComposer";
import { ArticleImportModal } from "@/features/articles/components/ArticleImportModal";
import "@/features/articles/components/articleRichtext.css";
import styles from "@/features/articles/components/TavernEdit.module.css";
import { apiError } from "@/shared/api/apiError";
import {
  articleCategoryOptionLabel,
  selectableArticleCategories,
} from "@/features/articles/model/articleCategory";
import {
  ARTICLE_AUTOSAVE_MS,
  EMPTY_ARTICLE_FORM,
  type ArticleDraftSnapshot,
  articleDraftIsDirty,
  articleDraftSnapshot,
  articleEditorFormValues,
  autosaveTitle,
  autosaveWriteStatus,
  canAutosaveDraft,
  manualSaveWriteStatus,
} from "@/features/articles/model/articleDraft";
import {
  articleAttachmentLabel,
  classifyArticleUpload,
  rejectArticleUploadFile,
  type ArticleUploadedAsset,
} from "@/features/articles/model/articleImages";
import { nowBeijing } from "@/shared/lib/time";
import { TAVERN_PATH, tavernEditPath } from "@/features/articles/model/tavernNav";
import { useDocumentTitle } from "@/shared/hooks/documentTitle";

type FormValues = {
  title: string;
  slug?: string;
  summary?: string;
  body: string;
  body_format: "markdown" | "html";
  status: "draft" | "published";
  category_ids: number[];
  tag_ids: number[];
  cover_url?: string;
};

type SavePayload = FormValues & {
  silent?: boolean;
  publishAction?: boolean;
  snap: ArticleDraftSnapshot;
};

export default function TavernEditPage() {
  const { articleId } = useParams();
  const isNew = !articleId || articleId === "new";
  const id = isNew ? null : Number(articleId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<FormValues>();
  const title = Form.useWatch("title", form) || "";
  useDocumentTitle(isNew ? "写文章" : title.trim() || "编辑文章");
  const body = Form.useWatch("body", form) || "";
  const bodyFormat = Form.useWatch("body_format", form) || "html";
  const coverUrl = Form.useWatch("cover_url", form) || "";
  const slug = Form.useWatch("slug", form) || "";
  const summary = Form.useWatch("summary", form) || "";
  const categoryIds = Form.useWatch("category_ids", form);
  const tagIds = Form.useWatch("tag_ids", form);
  const uploads = useArticleUploads();
  const uploading = !!uploads.progress;
  const [importOpen, setImportOpen] = useState(false);
  const [reviewImport, setReviewImport] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [saveHint, setSaveHint] = useState("");
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const persistRef = useRef<(action: "save" | "publish") => Promise<void>>(async () => undefined);
  const persistedId = useRef<number | null>(id);
  const hydratedId = useRef<number | null>(null);
  const persistedStatus = useRef<"draft" | "published">("draft");
  const savedSnap = useRef(articleDraftSnapshot({}));
  const createLock = useRef<Promise<ArticleDetail> | null>(null);
  const autosaveCtx = useRef({
    canWrite: false,
    isNew: true,
    articleStatus: undefined as string | undefined,
    articleId: null as number | null,
    savePending: false,
    paused: false,
    mutate: ((_payload: SavePayload) => undefined) as (payload: SavePayload) => void,
  });

  const uploadImages = async (files: File[]): Promise<ArticleUploadedAsset[]> => {
    const accepted: File[] = [];
    for (const file of files) {
      const reason = rejectArticleUploadFile(file);
      if (reason) {
        message.error(`${file.name || "文件"}：${reason}`);
        continue;
      }
      accepted.push(file);
    }
    if (!accepted.length) return [];
    const batch = uploads.begin();
    if (!batch) return [];
    const rows: ArticleUploadedAsset[] = [];
    try {
      for (const file of accepted) {
        const kind = classifyArticleUpload(file) || "file";
        const res = await batch.upload(file, rows.length + 1, accepted.length);
        rows.push({
          url: res.url,
          name: articleAttachmentLabel(file.name),
          kind,
        });
      }
      return rows;
    } catch (e) {
      if (!batch.signal.aborted) message.error(apiError(e, "上传失败"));
      return rows;
    } finally {
      batch.finish();
    }
  };

  const capQuery = useQuery({
    queryKey: ["article-capabilities"],
    queryFn: fetchArticleCapabilities,
  });
  const detailQuery = useQuery({
    queryKey: ["article-editor", id],
    queryFn: () => fetchAdminArticle(id as number),
    enabled: id != null && !Number.isNaN(id),
  });
  const catsQuery = useQuery({
    queryKey: ["article-categories"],
    queryFn: fetchArticleCategories,
  });

  const saveMut = useMutation({
    mutationFn: async (values: SavePayload) => {
      const payload = {
        title: values.title,
        slug: values.slug || null,
        summary: values.summary || "",
        body: values.body || "",
        body_format: "html",
        status: values.status,
        category_ids: values.category_ids || [],
        tag_ids: values.tag_ids || [],
        cover_url: values.cover_url || null,
      };
      const target = persistedId.current;
      if (target == null) {
        if (!createLock.current) {
          createLock.current = createArticle(payload)
            .then((saved) => {
              persistedId.current = saved.id;
              return saved;
            })
            .finally(() => {
              createLock.current = null;
            });
          return createLock.current;
        }
        const inFlight = createLock.current;
        return inFlight.then((saved) => {
          persistedId.current = saved.id;
          return patchArticle(saved.id, payload);
        });
      }
      return patchArticle(target, payload);
    },
    onSuccess: (saved, values) => {
      persistedId.current = saved.id;
      persistedStatus.current = saved.status === "published" ? "published" : "draft";
      savedSnap.current = values.snap;
      setSaveHint(
        values.silent
          ? `已自动保存 ${nowBeijing().format("HH:mm")}`
          : `已保存 ${nowBeijing().format("HH:mm")}`,
      );
      if (!values.silent) {
        setReviewImport(false);
        message.success(values.publishAction && saved.status === "published" ? "已发布" : "已保存");
      }
      queryClient.setQueryData(["article-editor", saved.id], saved);
      queryClient.invalidateQueries({ queryKey: ["articles"] });
      queryClient.invalidateQueries({ queryKey: ["articles-mine"] });
      queryClient.invalidateQueries({ queryKey: ["articles-admin"] });
      queryClient.invalidateQueries({ queryKey: ["article-versions", saved.id] });
      if (!values.silent) {
        queryClient.invalidateQueries({ queryKey: ["article-editor", saved.id] });
      }
      if (id == null) {
        navigate(tavernEditPath(saved.id), { replace: true });
      }
    },
    onError: (e) => message.error(apiError(e, "保存失败")),
  });

  const initial = detailQuery.data;
  const canAdmin = Boolean(capQuery.data?.can_admin);
  const canWrite = Boolean(capQuery.data?.can_write);

  const bypassLeaveGuard = useRef(false);

  useEffect(() => {
    bypassLeaveGuard.current = false;
    setReviewImport(false);
    setImportOpen(false);
    if (id != null) {
      persistedId.current = id;
      return;
    }
    persistedId.current = null;
    hydratedId.current = null;
    persistedStatus.current = "draft";
    setSaveHint("");
    form.setFieldsValue(EMPTY_ARTICLE_FORM);
    savedSnap.current = articleDraftSnapshot(EMPTY_ARTICLE_FORM);
  }, [id, form]);

  useEffect(() => {
    if (!initial) return;
    if (hydratedId.current === initial.id) return;
    const values = articleEditorFormValues(initial);
    form.setFieldsValue(values);
    persistedStatus.current = values.status;
    savedSnap.current = articleDraftSnapshot(values);
    hydratedId.current = initial.id;
  }, [form, initial]);

  useEffect(() => {
    const isDirty = () =>
      articleDraftIsDirty(articleDraftSnapshot(form.getFieldsValue(true)), savedSnap.current);

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (bypassLeaveGuard.current || !isDirty()) {
        return;
      }
      event.preventDefault();
      event.returnValue = "";
    };

    const onDocumentClick = (event: MouseEvent) => {
      if (
        bypassLeaveGuard.current ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      let dest: URL;
      try {
        dest = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (dest.origin !== window.location.origin) return;
      const currentPath = `${window.location.pathname}${window.location.search}`;
      const nextPath = `${dest.pathname}${dest.search}`;
      if (currentPath === nextPath) return;
      if (!isDirty()) return;

      event.preventDefault();
      event.stopPropagation();
      Modal.confirm({
        title: "有未保存的更改",
        content: "当前文章仍有未保存的内容，离开页面后修改将丢失。",
        okText: "离开页面",
        cancelText: "继续编辑",
        okButtonProps: { danger: true },
        onOk: () => {
          bypassLeaveGuard.current = true;
          navigate(`${dest.pathname}${dest.search}${dest.hash}`);
        },
      });
    };

    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onDocumentClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onDocumentClick, true);
    };
  }, [form, navigate]);

  const savePending = saveMut.isPending;
  const silentSaving = savePending && Boolean(saveMut.variables?.silent);
  const paused = uploading || importOpen || reviewImport;
  autosaveCtx.current = {
    canWrite,
    isNew,
    articleStatus: initial?.status ?? persistedStatus.current,
    articleId: initial?.id ?? null,
    savePending,
    paused,
    mutate: saveMut.mutate,
  };

  useEffect(() => {
    const ctx = autosaveCtx.current;
    if (!ctx.canWrite || !capQuery.isSuccess) return;
    if (!ctx.isNew && (ctx.articleId == null || hydratedId.current !== ctx.articleId)) {
      return;
    }
    if (ctx.savePending || ctx.paused) return;
    const snap = articleDraftSnapshot({
      title,
      slug,
      summary,
      body,
      body_format: bodyFormat,
      category_ids: categoryIds,
      tag_ids: tagIds,
      cover_url: coverUrl,
    });
    if (!articleDraftIsDirty(snap, savedSnap.current)) return;
    const timer = window.setTimeout(() => {
      const latest = autosaveCtx.current;
      if (latest.savePending || latest.paused || !latest.canWrite) {
        return;
      }
      const values = form.getFieldsValue(true);
      const next = articleDraftSnapshot(values);
      if (!articleDraftIsDirty(next, savedSnap.current)) return;
      const nextTitle = autosaveTitle(values.title || "");
      if (!values.title?.trim()) {
        form.setFieldValue("title", nextTitle);
      }
      const nextPayload = { ...values, title: nextTitle };
      setSaveHint("正在保存…");
      latest.mutate({
        ...nextPayload,
        status: autosaveWriteStatus(latest.articleStatus),
        silent: true,
        snap: articleDraftSnapshot(nextPayload),
      });
    }, ARTICLE_AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [
    title,
    body,
    bodyFormat,
    coverUrl,
    slug,
    summary,
    categoryIds,
    tagIds,
    capQuery.isSuccess,
    canWrite,
    isNew,
    savePending,
    paused,
    form,
  ]);

  const persist = async (action: "save" | "publish") => {
    if (savePending || importOpen) return;
    const targetStatus = manualSaveWriteStatus(action, initial?.status ?? persistedStatus.current);
    if (targetStatus === "published") {
      try {
        const validated = await form.validateFields();
        const merged = { ...form.getFieldsValue(true), ...validated };
        saveMut.mutate({
          ...merged,
          status: targetStatus,
          publishAction: action === "publish",
          snap: articleDraftSnapshot(merged),
        });
      } catch {
        const cats = form.getFieldValue("category_ids") || [];
        if (!cats.length) {
          setSettingsOpen(true);
          message.warning("请选择分类");
        }
      }
      return;
    }
    const values = form.getFieldsValue(true);
    const snap = articleDraftSnapshot(values);
    if (!canAutosaveDraft(snap)) {
      message.warning("请先写标题或正文");
      return;
    }
    if (!articleDraftIsDirty(snap, savedSnap.current)) {
      message.success("已保存");
      return;
    }
    const nextTitle = autosaveTitle(values.title || "");
    if (!values.title?.trim()) {
      form.setFieldValue("title", nextTitle);
    }
    const nextPayload = { ...values, title: nextTitle };
    saveMut.mutate({
      ...nextPayload,
      status: targetStatus,
      publishAction: false,
      snap: articleDraftSnapshot(nextPayload),
    });
  };
  persistRef.current = persist;

  if (!isNew && detailQuery.isLoading) {
    return (
      <div className={styles.loading}>
        <Spin />
      </div>
    );
  }

  const invalidArticleId = !isNew && (!Number.isInteger(id) || (id ?? 0) <= 0);
  if (!isNew && (invalidArticleId || detailQuery.isError)) {
    return (
      <div className={styles.guard}>
        <Result
          status="error"
          title="加载文章失败"
          subTitle={invalidArticleId ? "无效的文章编号" : apiError(detailQuery.error, "请稍后重试")}
          extra={<Button onClick={() => navigate(TAVERN_PATH)}>返回酒馆</Button>}
        />
      </div>
    );
  }

  if (capQuery.isSuccess && !canWrite) {
    return (
      <div className={styles.guard}>
        <Result
          status="403"
          title="没有发文权限"
          extra={<Button onClick={() => navigate(TAVERN_PATH)}>返回酒馆</Button>}
        />
      </div>
    );
  }

  return (
    <Form<FormValues>
      form={form}
      layout="vertical"
      className={styles.page}
      onFinish={() => undefined}
      initialValues={isNew || !initial ? EMPTY_ARTICLE_FORM : articleEditorFormValues(initial)}
    >
      <Form.Item name="slug" hidden>
        <Input />
      </Form.Item>
      <Form.Item name="tag_ids" hidden>
        <Select mode="multiple" />
      </Form.Item>
      <Form.Item name="cover_url" hidden>
        <Input />
      </Form.Item>
      <div className={styles.stickyStack}>
        <header className={styles.topbar}>
          <Link className={styles.crumb} to={TAVERN_PATH}>
            战鸽酒馆
          </Link>
          <span className={styles.crumbNow}>{isNew ? "写文章" : "编辑"}</span>
          <div className={styles.topbarActions}>
            <Button
              icon={<ImportOutlined />}
              disabled={!canWrite || savePending || uploading}
              onClick={() => setImportOpen(true)}
            >
              导入
            </Button>
            <Button icon={<SettingOutlined />} onClick={() => setSettingsOpen(true)}>
              设置
            </Button>
            <Tooltip title="保存（Ctrl+S）">
              <Button
                loading={saveMut.isPending && !silentSaving}
                onClick={() => {
                  void persist("save").catch(() => undefined);
                }}
              >
                保存
              </Button>
            </Tooltip>
            <Button
              type="primary"
              loading={saveMut.isPending && !silentSaving}
              onClick={() => {
                void persist("publish").catch(() => undefined);
              }}
            >
              发布
            </Button>
          </div>
        </header>
        <div className={styles.belowBar}>
          {uploading ? (
            <div role="status" className={styles.uploadProgress}>
              {uploads.progress}
              <Button type="link" size="small" onClick={uploads.cancel}>
                停止上传
              </Button>
            </div>
          ) : saveHint ? (
            <p className={styles.saveHint}>{saveHint}</p>
          ) : null}
          <div className={styles.formatbar} ref={setToolbarHost} />
        </div>
      </div>

      <div className={`${styles.sheet} ${styles.sheetAttached}`}>
        <Form.Item
          name="title"
          className={styles.titleItem}
          rules={[{ required: true, message: "请填写标题" }]}
        >
          <Input
            className={styles.titleInput}
            bordered={false}
            maxLength={200}
            placeholder="请输入标题"
          />
        </Form.Item>
        <Form.Item name="body_format" hidden>
          <Input />
        </Form.Item>
        <Form.Item name="body" className={styles.bodyItem}>
          <ArticleComposer
            key={isNew ? "new" : String(id)}
            format={bodyFormat === "markdown" ? "markdown" : "html"}
            disabled={uploading || importOpen}
            uploadFiles={uploadImages}
            toolbarHost={toolbarHost}
            onSave={() => {
              void persistRef.current("save").catch(() => undefined);
            }}
          />
        </Form.Item>
      </div>

      {importOpen && (
        <ArticleImportModal
          body={body}
          published={persistedStatus.current === "published"}
          onCancel={() => setImportOpen(false)}
          onApply={(suggestedTitle, html) => {
            form.setFieldsValue({
              title: title.trim() ? title : suggestedTitle,
              body: html,
              body_format: "html",
            });
            // 已发布文章的常规自动保存会直接更新公开页，先留给作者核对。
            const published = persistedStatus.current === "published";
            setReviewImport(published);
            setSaveHint(published ? "已导入，手动保存后更新公开页" : "已导入，等待自动保存");
            setImportOpen(false);
          }}
        />
      )}

      <Modal
        title="设置"
        open={settingsOpen}
        onCancel={() => setSettingsOpen(false)}
        onOk={() =>
          form.validateFields(["category_ids"]).then(() => {
            setSettingsOpen(false);
          })
        }
        okText="完成"
        cancelText="关闭"
        width="min(560px, calc(100vw - 24px))"
        destroyOnClose={false}
      >
        <div className={styles.settingsForm}>
          <Form.Item
            name="category_ids"
            label="分类"
            layout="vertical"
            colon={false}
            rules={[
              { required: true, message: "请选择分类" },
              { type: "array", min: 1, message: "请选择分类" },
            ]}
          >
            <Select
              mode="multiple"
              placeholder="选择分类"
              options={selectableArticleCategories(catsQuery.data || [], canAdmin).map((c) => ({
                value: c.id,
                label: articleCategoryOptionLabel(c),
              }))}
            />
          </Form.Item>
          <Form.Item name="summary" label="摘要" layout="vertical" colon={false}>
            <Input.TextArea rows={3} maxLength={512} />
          </Form.Item>
        </div>
      </Modal>
    </Form>
  );
}
