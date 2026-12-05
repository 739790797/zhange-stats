export const LEGAL_TERMS_PATH = "/legal/terms";
export const LEGAL_PRIVACY_PATH = "/legal/privacy";

/** 工信部备案查询页；号码本身由站点配置下发。 */
export const ICP_BEIAN_HREF = "https://beian.miit.gov.cn/";

export const TARKOV_PUBLIC_DISCLAIMER =
  "本站与 Battlestate Games 无关，不是官方工具，也不提供任何作弊功能。地图与物品数据来自社区 tarkov.dev。联机房间仅供队友协作勾任务与标点。";

export const RAID_ROOM_TITLE_POLICY = "房间名禁止违法、骚扰、歧视或广告内容。";

const TERMS_TAIL_LAW = "请同时遵守《逃离塔科夫》用户协议、B 站等平台规范，以及你所在地的法律。";

export type LegalDocId = "terms" | "privacy";

export type LegalDoc = {
  id: LegalDocId;
  title: string;
  updated: string;
  paragraphs: string[];
};

export const LEGAL_DOCS: Record<LegalDocId, LegalDoc> = {
  terms: {
    id: "terms",
    title: "服务条款",
    updated: "2026-10-15",
    paragraphs: [
      TARKOV_PUBLIC_DISCLAIMER,
      "战鸽数据提供账号、圈子功能，以及逃离塔科夫图鉴与联机房间等第三方工具。使用即表示你同意本条款。",
      "联机房间供队友协作勾选任务、标点与声明钥匙，不提供透视、雷达或任何修改游戏的能力。截图同步只解析你本机游戏截图文件名中的坐标，并仅广播给同一房间的入座成员（含你在其他设备上打开的同一账号）。",
      RAID_ROOM_TITLE_POLICY +
        "运营者可删除违规房间或限制账号。禁止利用本站从事违法活动或干扰他人游戏。",
      "图鉴数据来自 tarkov.dev 等社区来源，可能滞后或不准确。游戏本身及其商标归 Battlestate Games 所有。",
      "服务按现状提供。公开引流时容量为单机部署，高峰可能降级或暂停联机房间。我们可随时调整功能或下线模块。",
      TERMS_TAIL_LAW,
    ],
  },
  privacy: {
    id: "privacy",
    title: "隐私说明",
    updated: "2026-12-04",
    paragraphs: [
      "我们收集账号注册所用的邮箱或 QQ 互联标识、显示名，以及你主动填写的资料。登录态保存在 HttpOnly Cookie 中，浏览器脚本读不到 access token。",
      "联机房间会保存房间标题、成员显示名、任务认领、钥匙声明、地图记号与简要在线状态；房间本身不持久化当前地图，各人正在查看的地图与相位仅在进程内存中实时同步。公开大厅可看到公开房的名称、人数、在座昵称及实时查看地图。私密房可选择设置或不设置密码（凭房间码加入）；未入座者看不到棋盘、钥匙与人员名单。",
      "战局日志在你的浏览器本机解析。服务器只保存地图、战局编号、时间等摘要，不保存游戏日志原文。局内坐标只在房间在线成员之间内存广播，不落库。游戏截图不会上传：本站只在你的浏览器里读截图文件名中的坐标。",
      "若你绑定森空岛等平台签到，相关凭证加密存库，仅用于你发起的签到或盒子查询。宣传塔科夫功能时，不要求绑定这些平台。",
      "日志与访问记录用于排障和防滥用。我们不会把个人数据出售给广告商。",
      "可在个人中心申请注销账号（邮箱验证码确认）。我们会解绑平台凭证、删除头像与酒馆草稿、清理你的全部塔科夫个人数据（任务进度、钥匙、收集、资料、地图筛选、藏身处、战局摘要与准备状态）以及明日方舟抽卡档案与记录；已发布的酒馆文章会保留，作者及联机房间历史记录中的显示名均替换为「已注销用户」。申请通常即时完成，最迟 15 日内处理。继续使用即视为了解本说明。",
    ],
  },
};

export function siteIcpBeianNo(raw: string | null | undefined): string {
  return (raw || "").trim();
}

export function termsTailParagraph(icpBeianNo = ""): string {
  const no = siteIcpBeianNo(icpBeianNo);
  if (!no) return TERMS_TAIL_LAW;
  return `${TERMS_TAIL_LAW}本站已办理 ICP 备案（${no}）。`;
}

export function legalDoc(id: LegalDocId, icpBeianNo = ""): LegalDoc {
  const doc = LEGAL_DOCS[id];
  if (id !== "terms") return doc;
  const paragraphs = [...doc.paragraphs];
  paragraphs[paragraphs.length - 1] = termsTailParagraph(icpBeianNo);
  return { ...doc, paragraphs };
}
