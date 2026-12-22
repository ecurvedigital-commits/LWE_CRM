/**
 * Patient time zones for send windows. Patient.timezone wins; otherwise the country's main time zone.
 * Countries with several zones use the most populous one. Unknown countries fall back to UTC.
 */
const COUNTRY_TZ: Record<string, string> = {
  afghanistan: "Asia/Kabul", algeria: "Africa/Algiers", angola: "Africa/Luanda", azerbaijan: "Asia/Baku",
  bahrain: "Asia/Bahrain", bangladesh: "Asia/Dhaka", bhutan: "Asia/Thimphu", botswana: "Africa/Gaborone",
  burundi: "Africa/Bujumbura", cameroon: "Africa/Douala", chad: "Africa/Ndjamena", comoros: "Indian/Comoro",
  congo: "Africa/Brazzaville", "dr congo": "Africa/Kinshasa", "democratic republic of the congo": "Africa/Kinshasa",
  djibouti: "Africa/Djibouti", egypt: "Africa/Cairo", eritrea: "Africa/Asmara", ethiopia: "Africa/Addis_Ababa",
  gabon: "Africa/Libreville", gambia: "Africa/Banjul", ghana: "Africa/Accra", guinea: "Africa/Conakry",
  india: "Asia/Kolkata", indonesia: "Asia/Jakarta", iran: "Asia/Tehran", iraq: "Asia/Baghdad",
  "ivory coast": "Africa/Abidjan", "cote d'ivoire": "Africa/Abidjan", jordan: "Asia/Amman", kazakhstan: "Asia/Almaty",
  kenya: "Africa/Nairobi", kuwait: "Asia/Kuwait", kyrgyzstan: "Asia/Bishkek", lebanon: "Asia/Beirut",
  lesotho: "Africa/Maseru", liberia: "Africa/Monrovia", libya: "Africa/Tripoli", madagascar: "Indian/Antananarivo",
  malawi: "Africa/Blantyre", malaysia: "Asia/Kuala_Lumpur", maldives: "Indian/Maldives", mali: "Africa/Bamako",
  mauritius: "Indian/Mauritius", mongolia: "Asia/Ulaanbaatar", morocco: "Africa/Casablanca", mozambique: "Africa/Maputo",
  myanmar: "Asia/Yangon", namibia: "Africa/Windhoek", nepal: "Asia/Kathmandu", niger: "Africa/Niamey",
  nigeria: "Africa/Lagos", oman: "Asia/Muscat", pakistan: "Asia/Karachi", palestine: "Asia/Gaza",
  philippines: "Asia/Manila", qatar: "Asia/Qatar", russia: "Europe/Moscow", rwanda: "Africa/Kigali",
  "saudi arabia": "Asia/Riyadh", senegal: "Africa/Dakar", seychelles: "Indian/Mahe", "sierra leone": "Africa/Freetown",
  somalia: "Africa/Mogadishu", "south africa": "Africa/Johannesburg", "south sudan": "Africa/Juba",
  "sri lanka": "Asia/Colombo", sudan: "Africa/Khartoum", syria: "Asia/Damascus", tajikistan: "Asia/Dushanbe",
  tanzania: "Africa/Dar_es_Salaam", thailand: "Asia/Bangkok", togo: "Africa/Lome", tunisia: "Africa/Tunis",
  turkey: "Europe/Istanbul", turkmenistan: "Asia/Ashgabat", uganda: "Africa/Kampala", ukraine: "Europe/Kyiv",
  "united arab emirates": "Asia/Dubai", uae: "Asia/Dubai", "united kingdom": "Europe/London", uk: "Europe/London",
  "united states": "America/New_York", usa: "America/New_York", uzbekistan: "Asia/Tashkent", yemen: "Asia/Aden",
  zambia: "Africa/Lusaka", zimbabwe: "Africa/Harare", canada: "America/Toronto", australia: "Australia/Sydney",
};

export function isValidTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function patientTimeZone(p: { timezone?: string | null; country?: string | null }) {
  if (p.timezone && isValidTimeZone(p.timezone)) return p.timezone;
  return COUNTRY_TZ[(p.country ?? "").trim().toLowerCase()] ?? "UTC";
}

/** Hour (0–23) and minute at `date` in `tz`. */
export function localTime(date: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(date);
  return { hour: Number(parts.find((p) => p.type === "hour")?.value ?? 0), minute: Number(parts.find((p) => p.type === "minute")?.value ?? 0) };
}

export const inWindow = (date: Date, tz: string, startHour: number, endHour: number) => {
  const { hour } = localTime(date, tz);
  return hour >= startHour && hour < endHour;
};

/** The first moment at or after `from` that falls inside [startHour, endHour) in the patient's time zone. */
export function nextSendTime(from: Date, tz: string, startHour: number, endHour: number) {
  if (inWindow(from, tz, startHour, endHour)) return from;
  // Step in 15-minute increments to the start of the window (handles DST and half-hour zones).
  let t = new Date(Math.ceil(from.getTime() / 900_000) * 900_000);
  for (let i = 0; i < 4 * 48; i++, t = new Date(t.getTime() + 900_000)) {
    if (inWindow(t, tz, startHour, endHour)) return t;
  }
  return from;
}
