/** 游戏内截图文件名里的战局坐标（Print Screen，不是系统截图）。 */

export type TarkovScreenshotPos = {
  x: number;
  y: number;
  z: number;
  yaw: number | null;
};

const HEAD_RE = /^(\d{4}-\d{2}-\d{2})\[(\d{1,2}-\d{2})\]_(.+)$/;
const NUM_RE = /-?\d+(?:\.\d+)?/g;
const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})\[(\d{1,2})-(\d{2})\]/;

/** 文件名里的拍摄时刻 `YYYY-MM-DD HH:MM`（游戏本机墙钟，只到分钟；小时可能是一位数）。 */
export function parseTarkovScreenshotTime(fileName: string): string | null {
  const m = TIME_RE.exec((fileName || "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]!.padStart(2, "0")}:${m[5]}`;
}

function parseNumberList(part: string): number[] {
  const matches = part.match(NUM_RE) || [];
  return matches.map((raw) => Number(raw)).filter((value) => Number.isFinite(value));
}

/**
 * Unity 四元数 → 水平朝向（度）。
 * 与 TarkovMonitor `QuarternionsToYaw` / Unity euler Y 一致：0 约等于 +Z。
 */
export function quaternionToYawDeg(x: number, y: number, z: number, w: number): number {
  const siny = 2 * (w * y + x * z);
  const cosy = 1 - 2 * (y * y + z * z);
  return (Math.atan2(siny, cosy) * 180) / Math.PI;
}

export function normalizeHeadingDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** Unity 水平朝向：0 = +Z，正角转向 +X。 */
export function gameForwardXZ(yawDeg: number): { x: number; z: number } {
  const rad = (yawDeg * Math.PI) / 180;
  return { x: Math.sin(rad), z: Math.cos(rad) };
}

/**
 * 截图朝向经 CRS 投影后的屏幕角。
 * 0 朝上、顺时针为正。scaleY 与 `getCRS` 一样取负。
 */
export function gameYawToCssDeg(yaw: number, coordinateRotation = 0): number {
  const { x: gx, z: gz } = gameForwardXZ(yaw);
  const rot = ((coordinateRotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const newLat = gx * sin + gz * cos;
  const newLng = gx * cos - gz * sin;
  return (Math.atan2(newLng, newLat) * 180) / Math.PI;
}

/** 屏幕两点 → 箭头角（Leaflet 层坐标：+x 右、+y 下）。 */
export function screenDeltaToCssDeg(dx: number, dy: number): number {
  return (Math.atan2(dx, -dy) * 180) / Math.PI;
}

/**
 * 截图朝向 → 地图箭头角度。与 tarkov.dev 一致，不按图再翻。
 */
export function screenshotYawToMapDeg(yaw: number, coordinateRotation = 0): number {
  return gameYawToCssDeg(yaw, coordinateRotation);
}

/**
 * `2025-03-30[21-04]_175.30, 1.37, 150.68_-0.01, 0.98, -0.14, -0.10_9.53 (0).png`
 * 菜单/大厅截图通常只有时间，没有坐标。
 */
export function parseTarkovScreenshotName(fileName: string): TarkovScreenshotPos | null {
  const base = (fileName || "").replace(/\.(png|jpe?g|bmp|webp)$/i, "").trim();
  const head = HEAD_RE.exec(base);
  if (!head) return null;
  const rest = (head[3] || "").replace(/\s*\(\d+\)\s*$/, "");
  let xyz: number[] | null = null;
  let quat: number[] | null = null;
  for (const part of rest.split("_")) {
    const nums = parseNumberList(part);
    if (!xyz && nums.length >= 3) {
      xyz = nums.slice(0, 3);
      continue;
    }
    if (!quat && nums.length >= 4) {
      quat = nums.slice(0, 4);
    }
  }
  if (!xyz) return null;
  const [x, y, z] = xyz;
  return {
    x,
    y,
    z,
    yaw: quat ? quaternionToYawDeg(quat[0]!, quat[1]!, quat[2]!, quat[3]!) : null,
  };
}
