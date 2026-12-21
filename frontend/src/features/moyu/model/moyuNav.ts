export const MOYU_PATH = "/moyu";
export const MOYU_TITLE = "摸鱼合集";
export const MOYU_FEATURE_ID = "guides.moyu";

export function moyuPlayPath(gameId: string): string {
  return `${MOYU_PATH}/${encodeURIComponent(gameId)}`;
}

export function isMoyuPath(pathname: string): boolean {
  return pathname === MOYU_PATH || pathname.startsWith(`${MOYU_PATH}/`);
}

export function isMoyuPlayPath(pathname: string): boolean {
  return pathname.startsWith(`${MOYU_PATH}/`) && pathname.length > MOYU_PATH.length + 1;
}
