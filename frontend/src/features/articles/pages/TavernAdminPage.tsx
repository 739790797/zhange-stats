import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Popconfirm, Select, Space, Table, Tabs, Tag, Transfer } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  deleteArticle,
  fetchAdminArticles,
  fetchArticleAuthors,
  putArticleAuthors,
  type ArticleListItem,
} from "@/features/articles/api/articlesApi";
import { fetchUsers } from "@/features/profile/api/usersApi";
import { PageHeader } from "@/shared/ui/PageHeader";
import { TavernCategoryPanel } from "@/features/articles/components/TavernCategoryPanel";
import { apiError } from "@/shared/api/apiError";
import { authorSaveAction } from "@/features/articles/model/authorSelection";
import { articleStatusColor, articleStatusLabel } from "@/features/articles/model/articleStatus";
import { tavernArticlePath, tavernEditPath } from "@/features/articles/model/tavernNav";
import { formatBeijing } from "@/shared/lib/time";

export default function TavernAdminPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const [status, setStatus] = useState<string | undefined>();
  const listQuery = useQuery({
    queryKey: ["articles-admin", status],
    queryFn: () =>
      fetchAdminArticles({
        page: 1,
        page_size: 50,
        status,
      }),
  });
  const delMut = useMutation({
    mutationFn: deleteArticle,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["articles-admin"] });
      queryClient.invalidateQueries({ queryKey: ["articles"] });
      message.success("已删除");
    },
    onError: (e) => message.error(apiError(e, "删除失败")),
  });

  const columns: ColumnsType<ArticleListItem> = [
    { title: "标题", dataIndex: "title", ellipsis: true },
    {
      title: "状态",
      dataIndex: "status",
      width: 100,
      render: (value: string) => (
        <Tag color={articleStatusColor(value)}>{articleStatusLabel(value)}</Tag>
      ),
    },
    {
      title: "作者",
      width: 120,
      render: (_, row) => row.author.display_name,
    },
    {
      title: "更新",
      width: 160,
      render: (_, row) => formatBeijing(row.updated_at || row.created_at, "YYYY-MM-DD HH:mm"),
    },
    {
      title: "操作",
      width: 220,
      render: (_, row) => (
        <Space>
          <Button type="link" size="small" onClick={() => navigate(tavernEditPath(row.id))}>
            编辑
          </Button>
          {row.status === "published" ? (
            <Button type="link" size="small" onClick={() => navigate(tavernArticlePath(row.slug))}>
              查看
            </Button>
          ) : null}
          <Popconfirm
            title="删除这篇文章？删除后无法恢复。"
            onConfirm={() => delMut.mutate(row.id)}
          >
            <Button type="link" size="small" danger>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <div>
      <PageHeader title="酒馆管理" subtitle="分类、作者名单，以及全部文章。" />
      <Tabs
        items={[
          {
            key: "articles",
            label: "全部文章",
            children: (
              <>
                <Select
                  allowClear
                  placeholder="全部状态"
                  style={{ width: 160, marginBottom: 16 }}
                  value={status}
                  onChange={(value) => setStatus(value)}
                  options={[
                    { value: "draft", label: "草稿" },
                    { value: "published", label: "已发布" },
                  ]}
                />
                <Table
                  rowKey="id"
                  loading={listQuery.isLoading}
                  columns={columns}
                  dataSource={listQuery.data?.items || []}
                  pagination={false}
                />
              </>
            ),
          },
          {
            key: "categories",
            label: "分类",
            children: <TavernCategoryPanel />,
          },
          {
            key: "authors",
            label: "作者",
            children: <AuthorPicker />,
          },
        ]}
      />
    </div>
  );
}

function AuthorPicker() {
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const usersQuery = useQuery({
    queryKey: ["users"],
    queryFn: fetchUsers,
  });
  const authorsQuery = useQuery({
    queryKey: ["article-authors"],
    queryFn: fetchArticleAuthors,
  });
  // null 跟随查询结果，[] 表示管理员明确移除了全部作者。刷新不能覆盖正在编辑的名单。
  const [draft, setDraft] = useState<string[] | null>(null);
  const saved = authorsQuery.data?.flatMap((row) =>
    row.user_id == null ? [] : [String(row.user_id)],
  );

  const dataSource = useMemo(
    () =>
      (usersQuery.data || []).map((user) => ({
        key: String(user.id),
        title: user.display_name,
        description: user.email || user.username,
      })),
    [usersQuery.data],
  );

  const saveMut = useMutation({
    mutationFn: putArticleAuthors,
    onSuccess: (authors) => {
      queryClient.setQueryData(["article-authors"], authors);
      setDraft(null);
      queryClient.invalidateQueries({ queryKey: ["article-capabilities"] });
      message.success("已保存作者名单");
    },
    onError: (e) => message.error(apiError(e, "保存失败")),
  });

  const ready =
    usersQuery.isSuccess &&
    authorsQuery.isSuccess &&
    !usersQuery.isFetching &&
    !authorsQuery.isFetching &&
    !saveMut.isPending;
  const action = authorSaveAction(saved, draft, ready);
  const error = usersQuery.error ?? authorsQuery.error;
  function submit(confirmedClear: boolean) {
    if (!action || !draft || (action === "clear" && !confirmedClear)) return;
    saveMut.mutate({ user_ids: draft.map(Number) });
  }

  return (
    <div>
      {error && (
        <Alert
          showIcon
          type="error"
          message={apiError(error, "无法加载用户或作者名单")}
          action={
            <Button
              size="small"
              onClick={() => {
                void usersQuery.refetch();
                void authorsQuery.refetch();
              }}
            >
              重试
            </Button>
          }
        />
      )}
      <Transfer
        disabled={!ready}
        dataSource={dataSource}
        titles={["本站用户", "酒馆作者"]}
        targetKeys={draft ?? saved ?? []}
        onChange={(next) => {
          const keys = next.map(String);
          setDraft(authorSaveAction(saved, keys, ready) ? keys : null);
        }}
        render={(item) => item.title}
        showSearch
        filterOption={(input, item) =>
          `${item.title} ${item.description || ""}`.toLowerCase().includes(input.toLowerCase())
        }
        listStyle={{ width: 280, height: 420 }}
      />
      <Popconfirm
        title="清空酒馆作者名单？"
        description="所有非管理员作者将失去发文权限。"
        disabled={action !== "clear"}
        okText="确认清空"
        okButtonProps={{ danger: true }}
        cancelText="取消"
        onConfirm={() => submit(true)}
      >
        <Button
          type="primary"
          danger={action === "clear"}
          disabled={!action}
          style={{ marginTop: 16 }}
          loading={saveMut.isPending}
          onClick={() => submit(false)}
        >
          保存作者
        </Button>
      </Popconfirm>
    </div>
  );
}
