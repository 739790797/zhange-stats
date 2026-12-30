/** 价格文案：轻模块，钥匙包等外壳常驻代码用，不拖 tarkovItemFormat 与格子 JSON。 */

export function formatMoney(
  value: number | null | undefined,
  currency: string | null | undefined = "RUB",
): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const rounded = Math.round(value).toLocaleString("zh-CN");
  if (currency == null || currency.trim() === "") {
    return `${rounded}（币种未知）`;
  }
  const code = currency.trim().toUpperCase();
  if (code === "USD") return `${rounded} $`;
  if (code === "EUR") return `${rounded} €`;
  if (code === "RUB") return `${rounded} ₽`;
  return `${rounded} ${code}`;
}
