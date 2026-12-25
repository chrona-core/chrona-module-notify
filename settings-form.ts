import { validSettings, parseDailyCap, type Settings } from "./budget";

export function settingsForm(settings: Settings) {
  return { "daily-cap": String(settings.dailyCap), timezone: settings.timezone, "digest-at": settings.digestAt,
    "quiet-start": settings.quietHours?.start ?? "", "quiet-end": settings.quietHours?.end ?? "" };
}
/** Form controls send strings; the existing settings path validates the complete resulting policy. */
export function parseSettingsForm(raw: unknown): Settings | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const form = raw as Record<string, unknown>;
  if (Object.keys(form).sort().join(",") !== "daily-cap,digest-at,quiet-end,quiet-start,timezone" || Object.values(form).some(value => typeof value !== "string")) return null;
  const values = form as Record<string, string>;
  const dailyCap = parseDailyCap(values["daily-cap"]);
  const start = values["quiet-start"].trim(), end = values["quiet-end"].trim();
  if (dailyCap === null || Boolean(start) !== Boolean(end)) return null;
  return { dailyCap, timezone: values.timezone.trim(), digestAt: values["digest-at"].trim(), quietHours: start && end ? { start, end } : null };
}

export function preferences(values: Record<string, unknown>) {
  const parsed = parseSettingsForm({ ...values, 'daily-cap': String(values['daily-cap']) });
  return parsed && validSettings(parsed) ? parsed : null;
}
